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
    // Strip a trailing /providers|/endpoints|/activity tab segment
    slug = slug.replace(/:(?:free|beta|extended|thinking)$/i, '') + (url.searchParams.get('variant') ? '' : '');
    if (!SLUG_RE.test(author) || !SLUG_RE.test(slug)) return null;
    return { site: 'openrouter', author, slug, modelId: `${author}/${slug}`, url: `https://openrouter.ai/${author}/${slug}` };
  }

  // https://huggingface.co/deepseek-ai/DeepSeek-V4
  if (host === 'huggingface.co' || host === 'www.huggingface.co') {
    if (parts.length < 2) return null;
    const author = parts[0];
    const slug = parts[1];
    if (!SLUG_RE.test(author) || !SLUG_RE.test(slug)) return null;
    return { site: 'huggingface', author, slug, modelId: `${author}/${slug}`, url: `https://huggingface.co/${author}/${slug}` };
  }
  return null;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function perMillion(perToken) {
  const n = num(perToken);
  return n === null ? null : Number((n * 1_000_000).toFixed(6));
}

function normalizeEndpoint(ep) {
  const promptPerM = perMillion(ep?.pricing?.prompt);
  const completionPerM = perMillion(ep?.pricing?.completion);
  const uptime =
    num(ep?.uptime_last_1d) ?? num(ep?.uptime_last_30m) ?? null;
  const status = ep?.status;
  const statusLabel =
    status === 0 ? 'online' : typeof status === 'number' && status < 0 ? 'unavailable' : status === undefined ? 'unknown' : 'degraded';
  return {
    providerName: String(ep?.provider_name || ep?.providerName || ep?.name || '').trim(),
    tag: String(ep?.tag || '').trim(),
    contextLength: num(ep?.context_length),
    maxCompletionTokens: num(ep?.max_completion_tokens),
    promptPerMillion: promptPerM,
    completionPerMillion: completionPerM,
    latencyMs: num(ep?.latency_last_30m?.p50) ?? num(ep?.latencyMs) ?? null,
    throughput: num(ep?.throughput_last_30m?.p50) ?? num(ep?.throughput) ?? null,
    uptimePct: uptime,
    status: statusLabel,
    quantization: ep?.quantization || null,
    supportedParameters: Array.isArray(ep?.supported_parameters) ? ep.supported_parameters : [],
  };
}

function blendedCost(e) {
  if (e.promptPerMillion === null && e.completionPerMillion === null) return null;
  return (e.promptPerMillion || 0) + (e.completionPerMillion || 0);
}

function buildRecommendations(endpoints) {
  // Prefer endpoints the upstream currently marks as available; fall back to all
  // when status is unknown so recommendations are never empty for fresh models.
  const live = endpoints.filter((e) => e.status !== 'unavailable');
  const pool = live.length > 0 ? live : endpoints;
  const priced = pool.filter((e) => blendedCost(e) !== null);
  const byPrice = [...priced].sort((a, b) => blendedCost(a) - blendedCost(b));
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
    free: priced.length > 0 && blendedCost(byPrice[0]) === 0,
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
  const endpointsUrl = `${baseUrl}/models/${encodeURIComponent(page.author)}/${encodeURIComponent(page.slug)}/endpoints`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(2000, timeoutMs));
  try {
    const res = await upstreamFetch(endpointsUrl, { method: 'GET', headers, signal: controller.signal }, {
      provider,
      settings: config?.settings || null,
    });
    if (!res.ok) {
      return {
        ok: false,
        modelId: page.modelId,
        error: `سرویس‌دهندهٔ بالادست اطلاعات این مدل را برنگرداند (HTTP ${res.status}). شناسهٔ مدل را بررسی کنید.`,
      };
    }
    const body = await res.json().catch(() => null);
    const data = body?.data;
    if (!data || !Array.isArray(data.endpoints)) {
      return { ok: false, modelId: page.modelId, error: 'پاسخ سرویس‌دهنده ساختار مورد انتظار را ندارد.' };
    }

    const endpoints = data.endpoints
      .map(normalizeEndpoint)
      .filter((e) => e.providerName)
      .sort((a, b) => (blendedCost(a) ?? Infinity) - (blendedCost(b) ?? Infinity));

    const architecture = data.architecture || {};
    const contextLength = num(data.context_length) ?? endpoints[0]?.contextLength ?? null;
    const maxCompletionTokens = num(data.max_completion_tokens) ?? endpoints[0]?.maxCompletionTokens ?? null;
    const recommendations = buildRecommendations(endpoints);
    const profile = {
      site: page.site,
      url: page.url,
      modelId: String(data.id || page.modelId),
      displayName: String(data.name || page.slug),
      description: String(data.description || ''),
      modality: architecture.modality || null,
      inputModalities: Array.isArray(architecture.input_modalities) ? architecture.input_modalities : [],
      outputModalities: Array.isArray(architecture.output_modalities) ? architecture.output_modalities : [],
      contextLength,
      maxCompletionTokens,
      isFree: endpoints.length > 0 && endpoints.every((e) => blendedCost(e) === 0),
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
  set('modelId', profile.modelId);
  set('ownedBy', String(profile.modelId).split('/')[0]);
  set('isFree', Boolean(profile.isFree));
  set('contextLength', profile.contextLength || 128000);
  set('modality', profile.modality || 'text->text');
  if (cheapest) {
    set('promptPricePerMillion', cheapest.promptPerMillion ?? 0);
    set('completionPricePerMillion', cheapest.completionPerMillion ?? 0);
  }
  return fields;
}
