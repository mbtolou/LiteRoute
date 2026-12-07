import crypto from 'node:crypto';
import { normalizeHostRouting, normalizeStringList } from './providers.js';

export const ENTITY_STRATEGY_TYPES = ['ordered', 'cheapest', 'free_first', 'latency_first', 'round_robin', 'quality_first', 'fallback_chain', 'budget_aware'];

export function normalizeCuratedModel(raw = {}) {
  const modelId = String(raw.modelId || raw.id || '').trim();
  if (!modelId) return null;
  const hr = normalizeHostRouting(raw.hostRouting || {});
  return {
    id: String(raw.id || `mdl_${crypto.randomBytes(6).toString('hex')}`),
    modelId,
    providerId: String(raw.providerId || '').trim(),
    providerName: String(raw.providerName || '').trim(),
    ownedBy: String(raw.ownedBy || modelId.split('/')[0] || '').trim(),
    contextLength: Math.max(0, Number(raw.contextLength) || 0),
    modality: String(raw.modality || 'text->text').trim(),
    isFree: Boolean(raw.isFree),
    promptPricePerMillion: Math.max(0, Number(raw.promptPricePerMillion) || 0),
    completionPricePerMillion: Math.max(0, Number(raw.completionPricePerMillion) || 0),
    baseLatencyMs: Math.max(0, Number(raw.baseLatencyMs) || 0),
    strategyType: ENTITY_STRATEGY_TYPES.includes(raw.strategyType) ? raw.strategyType : 'ordered',
    hostRouting: hr,
    upstreamHosts: Array.isArray(raw.upstreamHosts) ? raw.upstreamHosts : [],
    createdAt: raw.createdAt || new Date().toISOString(),
  };
}

export function normalizeStaticHost(raw = {}) {
  const name = String(raw.name || '').trim();
  if (!name) return null;
  return {
    id: String(raw.id || `hst_${crypto.randomBytes(6).toString('hex')}`),
    name,
    preset: String(raw.preset || 'openrouter').trim(),
    baseLatencyMs: Math.max(0, Number(raw.baseLatencyMs) || 150),
    uptimePct: Math.min(100, Math.max(0, Number(raw.uptimePct) || 99.5)),
    preferred: Boolean(raw.preferred),
    isBlocked: Boolean(raw.isBlocked ?? raw.blocked),
    supportedModels: normalizeStringList(raw.supportedModels),
    createdAt: raw.createdAt || new Date().toISOString(),
  };
}

export function normalizeSchedule(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const days = Array.isArray(src.daysOfWeek)
    ? src.daysOfWeek.map((d) => Number(d)).filter((d) => d >= 0 && d <= 6)
    : [0, 1, 2, 3, 4, 5, 6];
  const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  const dailyStart = timeRe.test(String(src.dailyStart || '')) ? String(src.dailyStart) : '00:00';
  const dailyEnd = timeRe.test(String(src.dailyEnd || '')) ? String(src.dailyEnd) : '23:59';
  const dateRe = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/;
  return {
    enabled: Boolean(src.enabled),
    dailyStart,
    dailyEnd,
    startAt: dateRe.test(String(src.startAt || '')) ? String(src.startAt) : '',
    endAt: dateRe.test(String(src.endAt || '')) ? String(src.endAt) : '',
    daysOfWeek: days.length > 0 ? days : [0, 1, 2, 3, 4, 5, 6],
    tzOffsetMinutes: Math.min(840, Math.max(-840, Number(src.tzOffsetMinutes) || 0)),
  };
}

export function normalizeStrategyRecord(raw = {}, allStrategyIds = []) {
  const name = String(raw.name || '').trim();
  if (!name) return null;
  const src = raw && typeof raw === 'object' ? raw : {};
  const strategy = src.strategy && typeof src.strategy === 'object' ? src.strategy : {};
  let fallbackStrategyId = String(src.fallbackStrategyId || '').trim();
  if (fallbackStrategyId && (fallbackStrategyId === src.id || !allStrategyIds.includes(fallbackStrategyId))) {
    fallbackStrategyId = '';
  }
  return {
    id: String(src.id || `str_${crypto.randomBytes(6).toString('hex')}`),
    name: name.slice(0, 60),
    sourceType: ['custom', 'model', 'host', 'provider', 'assistant'].includes(src.sourceType) ? src.sourceType : 'custom',
    enabled: src.enabled !== false,
    strategy: {
      type: ENTITY_STRATEGY_TYPES.includes(strategy.type) ? strategy.type : 'ordered',
      models: normalizeStringList(strategy.models),
      providerIds: normalizeStringList(strategy.providerIds),
      apiSelections: Array.isArray(strategy.apiSelections) ? strategy.apiSelections : [],
      hostRouting: normalizeHostRouting(strategy.hostRouting),
      modelStrategies: Array.isArray(strategy.modelStrategies) ? strategy.modelStrategies : [],
      fallback_free: strategy.fallback_free !== false,
      max_tokens_daily: Math.max(0, Number(strategy.max_tokens_daily) || 0),
      max_cost: Math.max(0, Number(strategy.max_cost) || 0),
      rpm: Math.max(0, Number(strategy.rpm) || 0),
      budget_alert_pct: Math.min(100, Math.max(1, Number(strategy.budget_alert_pct) || 80)),
      ignore_client_model: Boolean(strategy.ignore_client_model),
    },
    schedule: normalizeSchedule(src.schedule),
    fallbackStrategyId,
    createdAt: src.createdAt || new Date().toISOString(),
  };
}

export function isStrategyActiveNow(strategyRecord, now = new Date()) {
  if (!strategyRecord || strategyRecord.enabled === false) return false;
  const sch = strategyRecord.schedule;
  if (!sch || !sch.enabled) return true;

  const tzOff = (Number(sch.tzOffsetMinutes) || 0) * 60_000;
  const local = new Date(now.getTime() + tzOff);

  if (sch.startAt) {
    const s = Date.parse(sch.startAt);
    if (Number.isFinite(s) && now.getTime() < s) return false;
  }
  if (sch.endAt) {
    const e = Date.parse(sch.endAt);
    if (Number.isFinite(e) && now.getTime() > e) return false;
  }
  if (Array.isArray(sch.daysOfWeek) && sch.daysOfWeek.length > 0 && !sch.daysOfWeek.includes(local.getUTCDay())) {
    return false;
  }
  const curM = local.getUTCHours() * 60 + local.getUTCMinutes();
  const [sh, sm] = String(sch.dailyStart || '00:00').split(':').map(Number);
  const [eh, em] = String(sch.dailyEnd || '23:59').split(':').map(Number);
  const startM = (sh || 0) * 60 + (sm || 0);
  const endM = (eh || 0) * 60 + (em || 0);
  if (startM <= endM) {
    if (curM < startM || curM > endM) return false;
  } else if (curM < startM && curM > endM) {
    return false;
  }
  return true;
}

export function resolveStrategyChain(strategies, startId, maxDepth = 5) {
  const byId = new Map(strategies.map((s) => [s.id, s]));
  const chain = [];
  const seen = new Set();
  let cur = startId ? byId.get(startId) : null;
  while (cur && !seen.has(cur.id) && chain.length < maxDepth) {
    seen.add(cur.id);
    chain.push(cur);
    cur = cur.fallbackStrategyId ? byId.get(cur.fallbackStrategyId) : null;
  }
  return chain;
}
