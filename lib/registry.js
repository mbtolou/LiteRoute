import crypto from 'node:crypto';
import { discoverModelHosts, providerSupportsHostRouting } from './providers.js';
import { looksLikeWebAddress } from './model-resolver.js';
import { normalizeStrategyInput } from './strategies.js';

const ALLOWED_SOURCE_TYPES = ['model', 'host', 'provider', 'custom'];
const WEEK_DAYS = 7;
const MAX_FALLBACK_DEPTH = 5;

function clampHm(val, fallbackMinutes) {
  const m = String(val || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMinutes;
  const h = Math.min(23, Math.max(0, Number(m[1])));
  const min = Math.min(59, Math.max(0, Number(m[2])));
  return h * 60 + min;
}

export function normalizeSchedule(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let daysOfWeek = Array.isArray(src.daysOfWeek)
    ? [...new Set(src.daysOfWeek.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d < WEEK_DAYS))]
    : [];
  if (daysOfWeek.length === 0) {
    daysOfWeek = [0, 1, 2, 3, 4, 5, 6];
  }
  return {
    enabled: Boolean(src.enabled),
    dailyStart: String(src.dailyStart || '00:00').trim(),
    dailyEnd: String(src.dailyEnd || '23:59').trim(),
    startAt: String(src.startAt || '').trim(),
    endAt: String(src.endAt || '').trim(),
    daysOfWeek,
    tzOffsetMinutes: Number.isFinite(Number(src.tzOffsetMinutes)) ? Number(src.tzOffsetMinutes) : 0,
  };
}

function localClock(now, tzOffsetMinutes) {
  if (tzOffsetMinutes) {
    const shifted = new Date(now.getTime() + tzOffsetMinutes * 60_000);
    return { hours: shifted.getUTCHours(), minutes: shifted.getUTCMinutes(), day: shifted.getUTCDay() };
  }
  return { hours: now.getHours(), minutes: now.getMinutes(), day: now.getDay() };
}

export function isScheduleActive(schedule, now = new Date()) {
  if (!schedule || schedule.enabled !== true) return true;
  const sch = normalizeSchedule(schedule);
  const { hours, minutes, day } = localClock(now, sch.tzOffsetMinutes);

  if (sch.daysOfWeek.length < WEEK_DAYS && !sch.daysOfWeek.includes(day)) return false;

  const curMin = hours * 60 + minutes;
  const startMin = clampHm(sch.dailyStart, 0);
  const endMin = clampHm(sch.dailyEnd, 24 * 60 - 1);
  if (startMin !== endMin) {
    if (startMin < endMin) {
      if (curMin < startMin || curMin >= endMin) return false;
    } else {
      // Overnight window (e.g. 22:00 -> 06:00)
      if (curMin < startMin && curMin >= endMin) return false;
    }
  }

  const ts = now.getTime();
  if (sch.startAt) {
    const startTs = Date.parse(sch.startAt);
    if (Number.isFinite(startTs) && ts < startTs) return false;
  }
  if (sch.endAt) {
    const endTs = Date.parse(sch.endAt);
    if (Number.isFinite(endTs) && ts > endTs) return false;
  }
  return true;
}

const OVERRIDE_FIELDS = ['rpm', 'max_cost', 'max_tokens_daily', 'budget_alert_pct'];

export function normalizeStrategyRecord(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const name = String(src.name || '').trim().replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').slice(0, 80) || 'strategy';
  return {
    id: `strat_${crypto.randomBytes(6).toString('hex')}`,
    name,
    sourceType: ALLOWED_SOURCE_TYPES.includes(src.sourceType) ? src.sourceType : 'custom',
    enabled: src.enabled !== false,
    strategy: normalizeStrategyInput(src.strategy || {}, undefined),
    schedule: normalizeSchedule(src.schedule || {}),
    fallbackStrategyId: String(src.fallbackStrategyId || '').trim() || null,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Resolve the first ACTIVE strategy entity for a virtual key:
 * follows the fallbackStrategyId chain when the primary strategy is
 * disabled or outside its schedule. Returns the effective normalized
 * strategy input to embed into key.strategy at request time.
 */
export function resolveEffectiveStrategy(config, key, now = new Date()) {
  const strategies = Array.isArray(config.strategies) ? config.strategies : [];
  const byId = new Map(strategies.map((s) => [s.id, s]));

  const keyStrategyId = String(key.strategyId || '').trim();
  if (!keyStrategyId || !byId.has(keyStrategyId)) {
    return {
      strategyId: keyStrategyId || null,
      strategyName: null,
      effectiveStrategy: key.strategy || {},
      fallbackFrom: null,
      resolved: false,
    };
  }

  let fallbackFrom = null;
  let current = byId.get(keyStrategyId);
  const visited = new Set();

  while (current && !visited.has(current.id) && visited.size < MAX_FALLBACK_DEPTH) {
    visited.add(current.id);
    const active = current.enabled !== false && isScheduleActive(current.schedule, now);
    if (active) {
      // Per-key overrides (rpm / cost limits) beat strategy-level defaults
      const overrides = {};
      const snap = key.strategySnapshot || null;
      const embedded = key.strategy || {};
      for (const f of OVERRIDE_FIELDS) {
        if (snap && embedded[f] !== undefined && embedded[f] !== snap[f]) {
          overrides[f] = embedded[f];
        } else if (!snap && embedded[f] !== undefined) {
          overrides[f] = embedded[f];
        }
      }
      const effective = normalizeStrategyInput({ ...current.strategy, ...overrides });
      return {
        strategyId: current.id,
        strategyName: current.name,
        effectiveStrategy: effective,
        fallbackFrom,
        resolved: true,
      };
    }
    if (!fallbackFrom) fallbackFrom = current.id;
    current = current.fallbackStrategyId ? byId.get(current.fallbackStrategyId) : null;
  }

  // No active entity in the chain -> keep the embedded snapshot so the key still works
  return {
    strategyId: keyStrategyId,
    strategyName: byId.get(keyStrategyId)?.name || null,
    effectiveStrategy: key.strategy || {},
    fallbackFrom,
    resolved: false,
  };
}

export function upsertStaticHost(config, { name, preset = '', latencyMs = null, uptimePct = null, modelId = '', source = 'discovered' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return null;
  if (!Array.isArray(config.staticHosts)) config.staticHosts = [];
  let host = config.staticHosts.find((h) => String(h.name || '').toLowerCase() === cleanName.toLowerCase());
  if (!host) {
    host = {
      id: `host_${crypto.randomBytes(5).toString('hex')}`,
      name: cleanName,
      preset: String(preset || '').trim(),
      baseLatencyMs: Number(latencyMs) || 150,
      uptimePct: Number(uptimePct) || 99.5,
      preferred: false,
      blocked: false,
      supportedModels: [],
      source,
      createdAt: new Date().toISOString(),
    };
    config.staticHosts.push(host);
  } else {
    if (preset && !host.preset) host.preset = String(preset).trim();
    if (Number(latencyMs)) host.baseLatencyMs = Number(latencyMs);
    if (Number(uptimePct)) host.uptimePct = Number(uptimePct);
    host.source = host.source || source;
  }
  const cleanModel = String(modelId || '').trim();
  if (cleanModel && Array.isArray(host.supportedModels) && !host.supportedModels.includes(cleanModel)) {
    host.supportedModels.push(cleanModel);
  }
  return host;
}

function mapDiscoveredHost(ep) {
  return {
    name: String(ep.name || '').trim(),
    tag: ep.tag || '',
    contextLength: ep.contextLength ?? null,
    promptCostPerToken: ep.promptCostPerToken ?? null,
    completionCostPerToken: ep.completionCostPerToken ?? null,
    latencyMs: ep.latencyMs ?? null,
    throughput: ep.throughput ?? null,
    status: ep.status ?? 'online',
    isFree: Boolean(ep.isFree),
    freeVariant: Boolean(ep.freeVariant),
    paidVariant: Boolean(ep.paidVariant),
  };
}

/**
 * Add (or update) a curated static model in config.staticModels and,
 * when discovery succeeds, sync the upstream hosts into model.hosts and
 * config.staticHosts.
 */
export async function curateStaticModel(config, {
  modelId,
  providerId = '',
  provider = null,
  ownedBy = '',
  contextLength = 128000,
  modality = 'text->text',
  isFree = false,
  promptPricePerMillion = 0,
  completionPricePerMillion = 0,
  strategyType = 'ordered',
  hostRouting = {},
  discoverHosts = true,
  publicUrl = '',
  source = 'manual',
}) {
  const cleanModelId = String(modelId || '').trim();
  if (!cleanModelId) throw new Error('شناسه مدل (modelId) الزامی است.');
  // A request URL's host/path (api-sf1-cdn.deploy.com/api) is an address, not a
  // model: the catalog must never record it as one.
  if (looksLikeWebAddress(cleanModelId)) {
    throw new Error(
      `«${cleanModelId}» یک آدرس وب است، نه شناسهٔ مدل. شناسهٔ مدل را از فیلد model درخواست بردارید (مثلاً deepseek-ai/deepseek-v4.1-flash-1017).`
    );
  }

  // providerId may be a record id, a provider name, or omitted entirely
  const wanted = String(providerId || '').trim().toLowerCase();
  const prov =
    provider ||
    (config.providers || []).find((p) => p.id === providerId) ||
    (wanted ? (config.providers || []).find((p) => String(p.name || '').toLowerCase() === wanted) : null) ||
    null;
  const existing = (config.staticModels || []).find(
    (m) => m.modelId.toLowerCase() === cleanModelId.toLowerCase()
  );

  const record = existing || {
    id: `mdl_${crypto.randomBytes(5).toString('hex')}`,
    modelId: cleanModelId,
    createdAt: new Date().toISOString(),
  };
  record.ownedBy = String(ownedBy || cleanModelId.split('/')[0] || '').trim();
  record.providerId = prov?.id || existing?.providerId || '';
  record.providerName = prov?.name || existing?.providerName || record.ownedBy;
  record.contextLength = Number(contextLength) || 128000;
  record.modality = String(modality || 'text->text');
  record.isFree = Boolean(isFree);
  record.promptPricePerMillion = Number(promptPricePerMillion) || 0;
  record.completionPricePerMillion = Number(completionPricePerMillion) || 0;
  record.strategyType = String(strategyType || 'ordered');
  record.source = source;
  record.hostRouting = { mode: 'auto', hosts: [], ignore: [], sort: 'default', allowFallbacks: true, ...(hostRouting || {}) };
  if (!Array.isArray(record.hosts)) record.hosts = [];
  // A model-level optional API key: used when routing requests for this curated
  // model (overrides the provider key). Keeps key definition possible at every level.
  if (hostRouting?.modelApiKey !== undefined) {
    record.apiKey = String(hostRouting.modelApiKey || '').trim();
  }

  let discoveredHosts = [];
  if (discoverHosts && prov) {
    const discovery = await discoverModelHosts(prov, cleanModelId, 6000, { publicUrl: publicUrl || '' });
    if (discovery.ok && Array.isArray(discovery.hosts)) {
      discoveredHosts = discovery.hosts.map(mapDiscoveredHost).filter((h) => h.name);
      const prevByName = new Map((record.hosts || []).map((h) => [h.name, h]));
      record.hosts = discoveredHosts.map((h) => ({ ...(prevByName.get(h.name) || {}), ...h }));
      for (const h of discoveredHosts) {
        upsertStaticHost(config, {
          name: h.name,
          preset: prov.preset,
          latencyMs: h.latencyMs,
          modelId: cleanModelId,
          source: 'discovered',
        });
      }
    }
  }

  // A provider without upstream host routing serves the model itself, so it is
  // also the host (خدمات‌دهنده) — register it so the hosts tab and per-host
  // stats can show the site even when discovery is unavailable.
  if (prov && !providerSupportsHostRouting(prov) && !discoveredHosts.some((h) => h.name === prov.name)) {
    const self = upsertStaticHost(config, {
      name: prov.name,
      preset: prov.preset,
      latencyMs: prov.lastLatencyMs,
      modelId: cleanModelId,
      source: 'provider',
    });
    if (self) {
      const prevByName = new Map((record.hosts || []).map((h) => [h.name, h]));
      record.hosts = [
        { name: self.name, latencyMs: self.baseLatencyMs, status: prov.lastStatus === 'online' ? 'online' : 'unknown', isFree: false, freeVariant: false, paidVariant: false },
        ...discoveredHosts.filter((h) => h.name !== self.name),
      ].map((h) => ({ ...(prevByName.get(h.name) || {}), ...h }));
    }
  }

  if (!existing) {
    (config.staticModels = config.staticModels || []).push(record);
  }
  return { record, discoveredHosts };
}
