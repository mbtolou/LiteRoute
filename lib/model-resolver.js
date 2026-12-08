// Resolves a public model page URL (e.g. an OpenRouter model page) into a full
// model profile: identity, architecture, context window and every upstream
// provider/endpoint hosting it, with pricing — used by the command wizard so a
// pasted URL alone is enough to build the overview panel.

import { buildProviderHeaders, getPreset, validateProviderUrl } from './providers.js';
import { upstreamFetch, describeUpstreamFailure } from './upstream.js';

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._:~-]{0,120}$/;

export function parseModelPageUrl(rawUrl) {
  const value = String(rawUrl || '').trim().replace(/[.,;)]+$/, '');
  if (!/^https?:\/\//i.test(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  // https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017
  // https://openrouter.ai/models/deepseek/deepseek-v4.1-flash-1017
  if (host === 'openrouter.ai' || host === 'www.openrouter.ai') {
    const clean = parts[0] === 'models' ? parts.slice(1) : parts;
    if (clean.length < 2) return null;
    const author = clean[0];
    let slug = clean[1];
    // Capture the requested variant (:free / :beta / :extended / :thinking or ?variant=)
    // but keep the base slug so the endpoints API returns every host.
    const suffix = slug.match(/:(free|beta|extended|thinking)$/i);
    let variant = suffix ? suffix[1].toLowerCase() : '';
    slug = slug.replace(/:(?:free|beta|extended|thinking)$/i, '');
    variant = url.searchParams.get('variant')?.toLowerCase() || variant;
    if (!SLUG_RE.test(author) || !SLUG_RE.test(slug)) return null;
    return { site: 'openrouter', author, slug, variant: variant || null, modelId: `${author}/${slug}`, url: `https://openrouter.ai/${author}/${slug}` };
  }

  // https://huggingface.co/deepseek-ai/DeepSeek-V4
  if (host === 'huggingface.co' || host === 'www.huggingface.co') {
    if (parts.length < 2) return null;
    const author = parts[0];
    const slug = parts[1];
    if (!SLUG_RE.test(author) || !SLUG_RE.test(slug)) return null;
    return { site: 'huggingface', author, slug, variant: null, modelId: `${author}/${slug}`, url: `https://huggingface.co/${author}/${slug}` };
  }
  return null;
}

// Users paste full endpoint URLs (from a curl command, SDK sample or docs);
// LiteRoute appends the endpoint path itself, so only the base is stored.
const UPSTREAM_ENDPOINT_SUFFIXES = ['/chat/completions', '/completions', '/messages', '/embeddings', '/responses'];

export function stripEndpointPath(rawUrl) {
  let url = String(rawUrl || '').trim().replace(/[.,;)]+$/, '');
  const lower = url.toLowerCase();
  const hit = UPSTREAM_ENDPOINT_SUFFIXES.find((s) => lower.endsWith(s));
  if (hit) url = url.slice(0, -hit.length);
  return url.replace(/\/+$/, '');
}

export function urlHostname(rawUrl) {
  try {
    return new URL(String(rawUrl || '').trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
}

// A readable provider name from a base URL: api-sf1-cdn.deploy.com -> deploy
// (the label right before the TLD). IP literals (local gateways) keep their own
// address as the label.
export function providerNameFromUrl(rawUrl) {
  const host = urlHostname(rawUrl);
  if (!host) return 'custom-api';
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts[0] || 'custom-api';
  parts.pop();
  return parts[parts.length - 1] || 'custom-api';
}

// True for a pasted web address rather than a model slug. A URL host/path such
// as "api-sf1-cdn.deploy.com/api" must never be stored as a model id.
export function looksLikeWebAddress(value) {
  const text = String(value || '').trim();
  if (!text) return false;
  if (/^https?:\/\//i.test(text)) return true;
  // host.tld (optionally with a port/path) — model slugs like org/slug or
  // llama-3.1-8b never carry a TLD-shaped first label.
  return /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d{1,5})?(?:[\/?#]|$)/i.test(text);
}

// The explicit model field of a pasted curl/JSON/SDK snippet, e.g.
// `"model": "deepseek-ai/deepseek-v4.1-flash-1017"` or `model=org/slug`.
export function extractRequestedModel(text) {
  const source = String(text || '');
  const quoted = /["']?\bmodel\b["']?\s*[:=]\s*["']([^"'\s]{2,140})["']/i.exec(source);
  const bare = quoted
    ? null
    : /["']?\bmodel\b["']?\s*[:=]\s*([A-Za-z0-9][A-Za-z0-9._:/~-]{1,139})(?=[\s,}"']|$)/i.exec(source);
  const raw = String(quoted?.[1] || bare?.[1] || '').trim().replace(/[.,;)]+$/, '');
  if (!raw || looksLikeWebAddress(raw) || /YOUR|SAMPLE|PLACEHOLDER|SECRET/i.test(raw)) return '';
  return raw;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function perMillion(perToken) {
  const n = num(perToken);
  return n === null ? null : Number((n * 1_000_000).toFixed(6));
}

function normalizeEndpoint(ep, isFreeVariant = false) {
  const promptPerM = perMillion(ep?.pricing?.prompt);
  const completionPerM = perMillion(ep?.pricing?.completion);
  const uptime =
    num(ep?.uptime_last_1d) ?? num(ep?.uptime_last_30m) ?? null;
  const status = ep?.status;
  const statusLabel =
    status === 0 ? 'online' : typeof status === 'number' && status < 0 ? 'unavailable' : status === undefined ? 'unknown' : 'degraded';
  const zeroPriced = promptPerM === 0 && completionPerM === 0;
  return {
    providerName: String(ep?.provider_name || ep?.providerName || ep?.name || '').trim(),
    tag: String(ep?.tag || '').trim(),
    contextLength: num(ep?.context_length),
    maxCompletionTokens: num(ep?.max_completion_tokens),
    promptPerMillion: promptPerM,
    completionPerMillion: completionPerM,
    isFree: Boolean(isFreeVariant) || zeroPriced,
    freeVariant: Boolean(isFreeVariant) || zeroPriced,
    paidVariant: !isFreeVariant && !zeroPriced,
    latencyMs: num(ep?.latency_last_30m?.p50) ?? num(ep?.latencyMs) ?? null,
    throughput: num(ep?.throughput_last_30m?.p50) ?? num(ep?.throughput) ?? null,
    uptimePct: uptime,
    status: statusLabel,
    quantization: ep?.quantization || null,
    supportedParameters: Array.isArray(ep?.supported_parameters) ? ep.supported_parameters : [],
  };
}

// One row per upstream provider: OpenRouter lists the free endpoints of a model
// under its own ":free" slug, so a provider can appear in both responses.
const HOST_TELEMETRY_FIELDS = ['contextLength', 'maxCompletionTokens', 'promptPerMillion', 'completionPerMillion', 'latencyMs', 'throughput', 'uptimePct', 'quantization', 'tag', 'status'];

function mergeHostRows(rows) {
  const byName = new Map();
  for (const r of rows) {
    if (!r.providerName) continue;
    const prev = byName.get(r.providerName);
    if (!prev) {
      byName.set(r.providerName, { ...r });
      continue;
    }
    const preferred = r.paidVariant || !prev.paidVariant ? r : prev;
    for (const key of HOST_TELEMETRY_FIELDS) {
      if (preferred[key] !== null && preferred[key] !== undefined) prev[key] = preferred[key];
    }
    prev.freeVariant = prev.freeVariant || r.freeVariant;
    prev.paidVariant = prev.paidVariant || r.paidVariant;
    prev.supportedParameters = [...new Set([...prev.supportedParameters, ...r.supportedParameters])];
  }
  for (const row of byName.values()) {
    row.isFree = row.freeVariant && !row.paidVariant;
    if (row.isFree) {
      row.promptPerMillion = 0;
      row.completionPerMillion = 0;
    }
  }
  return [...byName.values()];
}

function blendedCost(e) {
  if (e.promptPerMillion === null && e.completionPerMillion === null) return null;
  return (e.promptPerMillion || 0) + (e.completionPerMillion || 0);
}

// A provider that also serves the ":free" slug can be used for free.
function effectiveCost(e) {
  return e.freeVariant ? 0 : blendedCost(e);
}

function buildRecommendations(endpoints) {
  // Prefer endpoints the upstream currently marks as available; fall back to all
  // when status is unknown so recommendations are never empty for fresh models.
  const live = endpoints.filter((e) => e.status !== 'unavailable');
  const pool = live.length > 0 ? live : endpoints;
  const priced = pool.filter((e) => effectiveCost(e) !== null);
  const byPrice = [...priced].sort((a, b) => effectiveCost(a) - effectiveCost(b));
  const byLatency = [...pool]
    .filter((e) => e.latencyMs !== null)
    .sort((a, b) => a.latencyMs - b.latencyMs);
  const byUptime = [...pool]
    .filter((e) => e.uptimePct !== null)
    .sort((a, b) => b.uptimePct - a.uptimePct);
  return {
    cheapest: byPrice[0]?.providerName || '',
    fastest: byLatency[0]?.providerName || '',
    mostReliable: byUptime[0]?.providerName || '',
    free: priced.length > 0 && effectiveCost(byPrice[0]) === 0,
    freeCount: pool.filter((e) => e.freeVariant).length,
    paidCount: pool.filter((e) => e.paidVariant).length,
    availableCount: live.length,
  };
}

function findResolverProvider(config) {
  const providers = Array.isArray(config?.providers) ? config.providers : [];
  const found = providers.find(
    (p) => p.enabled !== false && (p.preset === 'openrouter' || String(p.baseUrl || '').toLowerCase().includes('openrouter.ai'))
  );
  if (found) return found;
  // Public endpoints API works without a key; a synthetic provider keeps the proxy config in play.
  const preset = getPreset('openrouter');
  return {
    name: 'openrouter',
    preset: 'openrouter',
    baseUrl: preset.baseUrl,
    authType: 'auto',
    apiKey: '',
    proxyMode: 'inherit',
  };
}

function buildNextSteps(profile) {
  const steps = [];
  const freeCount = profile.recommendations?.freeCount ?? 0;
  const paidCount = profile.recommendations?.paidCount ?? 0;
  if (profile.requestedVariant === 'free' && paidCount > 0) {
    steps.push(`نشانهٔ «:free» در آدرس داشتید؛ ${freeCount} میزبان رایگان انتخاب شده و ${paidCount} میزبان پولی فقط نمایش داده شده است. در صورت نیاز می‌توانید آن‌ها را فعال کنید.`);
  } else if (freeCount > 0 && paidCount > 0) {
    steps.push(`این مدل هم ${freeCount} میزبان رایگان و هم ${paidCount} میزبان پولی دارد؛ هر دو نوع قابل انتخاب‌اند.`);
  }
  if (profile.recommendations.cheapest) {
    steps.push(`سرویس‌دهندهٔ «${profile.recommendations.cheapest}» اقتصادی‌ترین نرخ را دارد؛ برای کلید ارزان انتخاب مناسب است.`);
  }
  if (profile.recommendations.fastest) {
    steps.push(`سرویس‌دهندهٔ «${profile.recommendations.fastest}» کم‌ترین تأخیر را دارد؛ برای چت تعاملی مناسب است.`);
  }
  if (profile.endpoints.length > 1) {
    steps.push(`این مدل روی ${profile.endpoints.length} سرویس‌دهنده/نقطهٔ اتصال در دسترس است؛ استراتژی «ارزان‌ترین» یا «زنجیرهٔ جایگزین» را پیشنهاد می‌کنیم.`);
  }
  steps.push('با دکمهٔ زیر مدل را ثبت کنید تا میزبان‌های بالادست به کاتالوگ و کلیدهای مجازی اضافه شوند.');
  return steps;
}

export async function resolveModelProfile({ url, config, timeoutMs = 9000 }) {
  const page = parseModelPageUrl(url);
  if (!page) return { ok: false, error: 'آدرس صفحهٔ مدل قابل تشخیص نیست.' };
  if (page.site !== 'openrouter') {
    return {
      ok: false,
      error: 'برای این سایت هنوز پنل خودکار مدل پیاده نشده؛ شناسهٔ مدل را دستی تأیید و ثبت کنید.',
      modelId: page.modelId,
    };
  }

  const provider = findResolverProvider(config);
  const baseUrl = validateProviderUrl(provider.baseUrl);
  const headers = buildProviderHeaders(provider, config?.settings?.publicUrl || '');
  const endpointsUrlFor = (slug) => `${baseUrl}/models/${encodeURIComponent(page.author)}/${encodeURIComponent(slug)}/endpoints`;
  // Free endpoints live under their own ":free" slug on OpenRouter, so both forms
  // are asked for: the base slug gives the paid hosts, the free slug the free ones.
  const variantSlugs = [page.slug, `${page.slug}:free`];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(2000, timeoutMs));
  try {
    const responses = await Promise.all(
      variantSlugs.map(async (slug) => {
        try {
          const res = await upstreamFetch(endpointsUrlFor(slug), { method: 'GET', headers, signal: controller.signal }, {
            provider,
            settings: config?.settings || null,
          });
          if (!res.ok) return { slug, ok: false, status: res.status, data: null };
          const body = await res.json().catch(() => null);
          return { slug, ok: true, status: res.status, data: body?.data };
        } catch {
          return { slug, ok: false, status: 0, data: null };
        }
      })
    );
    const base = responses[0];
    if (!base.ok) {
      return {
        ok: false,
        modelId: page.modelId,
        error: `سرویس‌دهندهٔ بالادست اطلاعات این مدل را برنگرداند (HTTP ${base.status}). شناسهٔ مدل را بررسی کنید.`,
      };
    }
    if (!base.data || !Array.isArray(base.data.endpoints)) {
      return { ok: false, modelId: page.modelId, error: 'پاسخ سرویس‌دهنده ساختار مورد انتظار را ندارد.' };
    }

    const rawRows = [];
    for (const r of responses) {
      if (!Array.isArray(r.data?.endpoints)) continue;
      for (const ep of r.data.endpoints) rawRows.push(normalizeEndpoint(ep, r.slug !== page.slug));
    }
    const endpoints = mergeHostRows(rawRows)
      .filter((e) => e.providerName)
      .sort((a, b) => {
        // Free-capable hosts first, then by their real (paid) price, then by name
        // so the table order stays stable for the "ordered" host strategy.
        const cost = (effectiveCost(a) ?? Infinity) - (effectiveCost(b) ?? Infinity);
        if (cost !== 0) return cost;
        const blended = (blendedCost(a) ?? Infinity) - (blendedCost(b) ?? Infinity);
        if (blended !== 0) return blended;
        return a.providerName.localeCompare(b.providerName);
      });

    const architecture = base.data.architecture || {};
    const contextLength = num(base.data.context_length) ?? endpoints[0]?.contextLength ?? null;
    const maxCompletionTokens = num(base.data.max_completion_tokens) ?? endpoints[0]?.maxCompletionTokens ?? null;
    const recommendations = buildRecommendations(endpoints);
    const freeHostNames = [...new Set(endpoints.filter((e) => e.freeVariant).map((e) => e.providerName))];
    const profile = {
      site: page.site,
      url: page.url,
      requestedVariant: page.variant || null,
      modelId: String(base.data.id || page.modelId),
      displayName: String(base.data.name || page.slug),
      description: String(base.data.description || ''),
      modality: architecture.modality || null,
      inputModalities: Array.isArray(architecture.input_modalities) ? architecture.input_modalities : [],
      outputModalities: Array.isArray(architecture.output_modalities) ? architecture.output_modalities : [],
      contextLength,
      maxCompletionTokens,
      isFree: endpoints.length > 0 && endpoints.every((e) => blendedCost(e) === 0),
      hasFreeEndpoints: freeHostNames.length > 0,
      freeHostNames,
      endpoints,
      recommendations,
      providerId: provider.id || '',
      providerName: provider.name || 'openrouter',
      fetchedAt: new Date().toISOString(),
    };
    profile.summary = {
      kind: 'model_profile',
      site: profile.site,
      url: profile.url,
      modelId: profile.modelId,
      displayName: profile.displayName,
      description: profile.description,
      modality: profile.modality,
      contextLength: profile.contextLength,
      maxCompletionTokens: profile.maxCompletionTokens,
      isFree: profile.isFree,
      requestedVariant: profile.requestedVariant,
      hasFreeEndpoints: profile.hasFreeEndpoints,
      freeHostNames: profile.freeHostNames,
      endpointCount: endpoints.length,
      endpoints,
      recommendations,
      providerId: profile.providerId,
      providerName: profile.providerName,
      nextSteps: buildNextSteps(profile),
    };
    return { ok: true, ...profile };
  } catch (err) {
    const cause = describeUpstreamFailure(err);
    return {
      ok: false,
      modelId: page.modelId,
      error:
        err?.name === 'AbortError'
          ? 'زمان دریافت اطلاعات مدل از سرویس‌دهنده به پایان رسید.'
          : `خطای شبکه در دریافت اطلاعات مدل: ${err?.message || 'نامشخص'}${cause ? ` (${cause})` : ''}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

// Apply resolved profile values onto wizard fields (model intent) so the user
// lands on a pre-filled, identity-bearing form instead of an empty one.
export function applyProfilePrefill(fields, profile) {
  if (!Array.isArray(fields) || !profile) return fields;
  const cheapest = profile.endpoints?.find(
    (e) => e.promptPerMillion !== null || e.completionPerMillion !== null
  );
  const set = (key, value) => {
    const f = fields.find((x) => x.key === key);
    if (f && value !== undefined && value !== null && value !== '') f.value = value;
  };
  const wantsFree = profile.requestedVariant === 'free';
  const hasFree = (profile.recommendations?.freeCount ?? profile.freeHostNames?.length ?? 0) > 0;
  const freeSlug = wantsFree && hasFree;
  set('modelId', freeSlug ? `${profile.modelId}:free` : profile.modelId);
  set('ownedBy', String(profile.modelId).split('/')[0]);
  set('isFree', freeSlug || Boolean(profile.isFree));
  set('contextLength', profile.contextLength || 128000);
  set('modality', profile.modality || 'text->text');
  if (freeSlug) {
    set('promptPricePerMillion', 0);
    set('completionPricePerMillion', 0);
  } else if (cheapest) {
    set('promptPricePerMillion', cheapest.promptPerMillion ?? 0);
    set('completionPricePerMillion', cheapest.completionPerMillion ?? 0);
  }
  return fields;
}
