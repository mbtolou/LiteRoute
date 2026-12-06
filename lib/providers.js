import crypto from 'node:crypto';
import { resolveUpstreamProxyUrl, upstreamFetch, describeUpstreamFailure } from './upstream.js';

// Data-driven provider presets (~17 entries)
export const PROVIDER_PRESETS = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    authType: 'anthropic',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    baseUrl: 'https://api.x.ai/v1',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'together',
    name: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'fireworks',
    name: 'Fireworks AI',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'cerebras',
    name: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'zai',
    name: 'Z.ai / GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    baseUrl: 'https://api.perplexity.ai',
    authType: 'bearer',
    requiresKey: true,
    isLocal: false,
  },
  {
    id: 'ollama',
    name: 'Ollama (محلی)',
    baseUrl: 'http://localhost:11434/v1',
    authType: 'none',
    requiresKey: false,
    isLocal: true,
  },
  {
    id: 'lmstudio',
    name: 'LM Studio (محلی)',
    baseUrl: 'http://localhost:1234/v1',
    authType: 'none',
    requiresKey: false,
    isLocal: true,
  },
  {
    id: 'vllm',
    name: 'vLLM (محلی)',
    baseUrl: 'http://localhost:8000/v1',
    authType: 'none',
    requiresKey: false,
    isLocal: true,
  },
  {
    id: 'custom',
    name: 'سفارشی (OpenAI-Compatible)',
    baseUrl: '',
    authType: 'bearer',
    requiresKey: false,
    isLocal: false,
  },
];

export const ALLOWED_AUTH_TYPES = ['auto', 'bearer', 'x-api-key', 'api-key', 'anthropic', 'none'];
export const ALLOWED_HOST_MODES = ['auto', 'only', 'order'];
export const ALLOWED_HOST_SORTS = ['default', 'price', 'latency', 'throughput'];
export const ALLOWED_PROVIDER_STRATEGY_TYPES = [
  'ordered',
  'round_robin',
  'cheapest',
  'latency_first',
  'quality_first',
  'fallback_chain',
  'weighted',
];

export function normalizeStringList(input) {
  const arr = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\n,]/)
      : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const clean = String(item || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

const ALLOWED_HOST_PLANS = ['cheapest', 'latency_first', 'quality_first', 'ordered', 'off'];

// Per-host routing plan + optional host-scoped API key:
// hostPlans = { "Ambient": "cheapest", "DeepInfra": "off" }
// hostKeys  = { "Ambient": "sk-..." } — used only when routing falls to that host.
function normalizeHostPlans(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const [name, plan] of Object.entries(src)) {
    const key = String(name || '').trim();
    const value = String(plan || '').trim();
    if (key && ALLOWED_HOST_PLANS.includes(value)) out[key.slice(0, 80)] = value;
  }
  return out;
}

function normalizeHostKeys(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const [name, key] of Object.entries(src)) {
    const clean = String(name || '').trim();
    const value = String(key || '').trim();
    if (clean && value) out[clean.slice(0, 80)] = value.slice(0, 300);
  }
  return out;
}

export function normalizeHostRouting(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const hosts = normalizeStringList(src.hosts ?? src.allowedHosts ?? src.only ?? src.order);
  const ignore = normalizeStringList(src.ignore ?? src.ignoredHosts);
  let mode = ALLOWED_HOST_MODES.includes(src.mode) ? src.mode : 'auto';
  if (!src.mode && hosts.length > 0) {
    mode = src.only ? 'only' : 'order';
  }
  const sort = ALLOWED_HOST_SORTS.includes(src.sort) ? src.sort : 'default';

  // Host-level plan & optional host-scoped key. Ignored hosts are folded into `ignore`.
  const hostPlans = normalizeHostPlans(src.hostPlans);
  const hostKeys = normalizeHostKeys(src.hostKeys);
  for (const [name, plan] of Object.entries(hostPlans)) {
    if (plan === 'off' && !ignore.includes(name)) ignore.push(name);
  }

  const allowFallbacks =
    src.allowFallbacks !== undefined
      ? Boolean(src.allowFallbacks)
      : src.allow_fallbacks !== undefined
        ? Boolean(src.allow_fallbacks)
        : true;
  return { mode, hosts, ignore, sort, allowFallbacks, hostPlans, hostKeys };
}

export function normalizeProviderStrategy(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const type = ALLOWED_PROVIDER_STRATEGY_TYPES.includes(src.type) ? src.type : 'ordered';
  return {
    type,
    rotateOn429: src.rotateOn429 !== undefined ? Boolean(src.rotateOn429) : true,
    rotateOnAuthError: src.rotateOnAuthError !== undefined ? Boolean(src.rotateOnAuthError) : true,
  };
}

export function normalizeApiPool(rawPool = [], existingPool = []) {
  if (!Array.isArray(rawPool)) return [];
  const existingById = new Map((Array.isArray(existingPool) ? existingPool : []).map((a) => [a.id, a]));
  const out = [];
  const seenIds = new Set();
  rawPool.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    let id = String(raw.id || '').trim();
    if (!id || seenIds.has(id)) {
      id = `api_${crypto.randomBytes(5).toString('hex')}`;
    }
    seenIds.add(id);
    const prev = existingById.get(id);
    const suppliedKey = raw.apiKey !== undefined ? String(raw.apiKey || '').trim() : '';
    const resolvedKey = suppliedKey || prev?.apiKey || '';
    if (!resolvedKey) return;
    const hostRouting = normalizeHostRouting(
      raw.hostRouting || {
        mode: raw.hostMode || (normalizeStringList(raw.allowedHosts).length > 0 ? 'only' : 'auto'),
        hosts: raw.allowedHosts || raw.hosts || [],
        ignore: raw.ignoredHosts || raw.ignore || [],
        sort: raw.hostSort || 'default',
        allowFallbacks: raw.allowFallbacks,
      }
    );
    out.push({
      id,
      label: String(raw.label || raw.name || `API #${idx + 1}`).trim().slice(0, 60),
      apiKey: resolvedKey,
      enabled: raw.enabled !== false,
      priority: Math.max(1, Number(raw.priority) || idx + 1),
      weight: Math.max(1, Math.min(100, Number(raw.weight) || 1)),
      rpm: Math.max(0, Number(raw.rpm) || 0),
      allowedModels: normalizeStringList(raw.allowedModels),
      hostRouting,
      note: String(raw.note || '').trim().slice(0, 140),
    });
  });
  return out;
}

export function getProviderEffectiveApis(provider) {
  if (!provider) return [];
  const pool = Array.isArray(provider.apiPool) ? provider.apiPool : [];
  const entries = [];
  const includePrimary =
    provider.primaryApiEnabled !== false &&
    (Boolean(String(provider.apiKey || '').trim()) || pool.length === 0);
  if (includePrimary) {
    entries.push({
      id: 'primary',
      label: 'کلید اصلی',
      apiKey: String(provider.apiKey || '').trim(),
      enabled: true,
      priority: 0,
      weight: 1,
      rpm: 0,
      allowedModels: [],
      hostRouting: normalizeHostRouting(provider.hostRouting),
      isPrimary: true,
    });
  }
  for (const item of pool) {
    entries.push({
      ...item,
      hostRouting: normalizeHostRouting(item.hostRouting),
      isPrimary: false,
    });
  }
  return entries;
}

export function mergeHostRouting(...layers) {
  let mode = 'auto';
  let hosts = [];
  const ignoreSet = new Set();
  let sort = 'default';
  let allowFallbacks = true;
  const hostPlans = {};
  const hostKeys = {};

  for (const layer of layers) {
    if (!layer || typeof layer !== 'object') continue;
    const norm = normalizeHostRouting(layer);
    for (const ig of norm.ignore) ignoreSet.add(ig);
    Object.assign(hostPlans, norm.hostPlans || {});
    Object.assign(hostKeys, norm.hostKeys || {});
    if (norm.hosts.length > 0 && norm.mode !== 'auto') {
      if (mode === 'only' && norm.mode === 'only' && hosts.length > 0) {
        const lowerChild = new Set(norm.hosts.map((h) => h.toLowerCase()));
        const inter = hosts.filter((h) => lowerChild.has(h.toLowerCase()));
        hosts = inter.length > 0 ? inter : [...norm.hosts];
      } else {
        mode = norm.mode;
        hosts = [...norm.hosts];
      }
    }
    if (norm.sort && norm.sort !== 'default') {
      sort = norm.sort;
    }
    if (norm.allowFallbacks === false) {
      allowFallbacks = false;
    }
  }

  return {
    mode,
    hosts,
    ignore: Array.from(ignoreSet),
    sort,
    allowFallbacks,
    hostPlans,
    hostKeys,
  };
}

export function buildOpenRouterProviderObject(hostRouting) {
  const hr = normalizeHostRouting(hostRouting);
  const obj = {};
  if (hr.mode === 'only' && hr.hosts.length > 0) obj.only = hr.hosts;
  else if (hr.mode === 'order' && hr.hosts.length > 0) obj.order = hr.hosts;
  if (hr.ignore.length > 0) obj.ignore = hr.ignore;

  // Host-level plans: OpenRouter accepts one sort per request, so we honor the
  // plan when the selected hosts agree (a common, single-host, or uniform case).
  const planSort = { cheapest: 'price', latency_first: 'latency', quality_first: 'throughput' };
  const activePlans = Object.entries(hr.hostPlans || {}).filter(([, p]) => p && p !== 'off' && p !== 'ordered');
  if (activePlans.length > 0) {
    const sorts = new Set(activePlans.map(([, p]) => planSort[p]).filter(Boolean));
    if (sorts.size === 1) obj.sort = [...sorts][0];
  }
  if (hr.sort && hr.sort !== 'default' && !obj.sort) obj.sort = hr.sort;

  // Hosts explicitly marked `ordered` float to the front of the order list.
  const orderedHosts = Object.entries(hr.hostPlans || {}).filter(([, p]) => p === 'ordered').map(([h]) => h);
  if (orderedHosts.length > 0) {
    const priority = orderedHosts.filter((h) => !(obj.ignore || []).includes(h));
    const rest = (obj.order || []).filter((h) => !priority.includes(h));
    const merged = [...priority, ...rest];
    if (merged.length > 0) {
      delete obj.only;
      obj.order = merged;
    }
  }

  if (hr.allowFallbacks === false) obj.allow_fallbacks = false;
  return Object.keys(obj).length > 0 ? obj : null;
}

export function providerSupportsHostRouting(provider) {
  if (!provider) return false;
  if (provider.supportsHostRouting === true) return true;
  if (provider.preset === 'openrouter') return true;
  return String(provider.baseUrl || '').toLowerCase().includes('openrouter.ai');
}

const FORBIDDEN_HEADER_NAMES = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
  'keep-alive',
  'proxy-authorization',
  'te',
  'trailer',
]);

export function maskSecret(secret) {
  if (!secret || typeof secret !== 'string') return '';
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `••••${trimmed.slice(-2)}`;
  const prefix = trimmed.slice(0, Math.min(6, trimmed.indexOf('-') > 0 ? trimmed.indexOf('-') + 3 : 5));
  return `${prefix}...••••${trimmed.slice(-4)}`;
}

export function normalizeExtraHeaders(input) {
  if (!input) return {};
  let obj = input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return {};
    if (trimmed.startsWith('{')) {
      try {
        obj = JSON.parse(trimmed);
      } catch {
        throw new Error('فرمت JSON هدرهای اضافه نامعتبر است.');
      }
    } else {
      obj = {};
      for (const line of trimmed.split(/\r?\n/)) {
        const cleanLine = line.trim();
        if (!cleanLine) continue;
        const idx = cleanLine.indexOf(':');
        if (idx <= 0) {
          throw new Error(`فرمت هدر "${cleanLine}" نامعتبر است (از قالب Header-Name: value استفاده کنید).`);
        }
        obj[cleanLine.slice(0, idx).trim()] = cleanLine.slice(idx + 1).trim();
      }
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('هدرهای اضافه باید آبجکت یا خطوط Key: Value باشند.');
  }
  const out = {};
  for (const [rawKey, rawVal] of Object.entries(obj)) {
    const key = String(rawKey || '').trim();
    if (!key) continue;
    if (!/^[a-zA-Z0-9-]+$/.test(key) || FORBIDDEN_HEADER_NAMES.has(key.toLowerCase())) {
      throw new Error(`نام هدر "${key}" مجاز نیست.`);
    }
    const val = String(rawVal ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (val) {
      out[key] = val.slice(0, 1000);
    }
  }
  return out;
}

export function normalizeDefaultParams(input) {
  if (!input) return {};
  let obj = input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      throw new Error('فرمت JSON پارامترهای پیش‌فرض نامعتبر است.');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('پارامترهای پیش‌فرض باید یک آبجکت JSON باشند.');
  }
  const forbidden = new Set(['model', 'messages', 'prompt', 'stream', '__proto__', 'constructor', 'prototype']);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!k || forbidden.has(k)) continue;
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function maskUrlPassword(url) {
  try {
    const u = new URL(url);
    if (!u.password) return url;
    // Build manually — URL.toString() would percent-encode the bullet chars
    return `${u.protocol}//${u.username}:••••@${u.host}`;
  } catch {
    return url;
  }
}

export function sanitizeProviderForApi(provider) {
  const maskedExtra = {};
  for (const [k, v] of Object.entries(provider.extraHeaders || {})) {
    const lk = k.toLowerCase();
    maskedExtra[k] = lk.includes('key') || lk.includes('auth') || lk.includes('token') || lk.includes('secret')
      ? maskSecret(v)
      : v;
  }
  const apiPool = Array.isArray(provider.apiPool)
    ? provider.apiPool.map((item) => ({
        id: item.id,
        label: item.label || 'API',
        enabled: item.enabled !== false,
        priority: Number(item.priority) || 1,
        weight: Number(item.weight) || 1,
        rpm: Number(item.rpm) || 0,
        allowedModels: Array.isArray(item.allowedModels) ? item.allowedModels : [],
        hostRouting: normalizeHostRouting(item.hostRouting),
        note: item.note || '',
        hasKey: Boolean(item.apiKey),
        maskedKey: maskSecret(item.apiKey || ''),
      }))
    : [];
  const cleanHostRouting = normalizeHostRouting(provider.hostRouting);
  const maskedHostKeys = {};
  for (const hk of Object.keys(cleanHostRouting.hostKeys || {})) {
    maskedHostKeys[hk] = maskSecret(cleanHostRouting.hostKeys[hk]);
  }
  return {
    id: provider.id,
    name: provider.name,
    preset: provider.preset,
    baseUrl: provider.baseUrl,
    enabled: provider.enabled !== false,
    primaryApiEnabled: provider.primaryApiEnabled !== false,
    supportsHostRouting: providerSupportsHostRouting(provider),
    authType: provider.authType || 'auto',
    siteUrl: provider.siteUrl || '',
    appTitle: provider.appTitle || '',
    organization: provider.organization || '',
    extraHeaders: maskedExtra,
    defaultParams: provider.defaultParams || {},
    proxyMode: provider.proxyMode || 'inherit',
    proxyUrl: provider.proxyUrl ? maskUrlPassword(provider.proxyUrl) : '',
    providerStrategy: normalizeProviderStrategy(provider.providerStrategy),
    hostRouting: { ...cleanHostRouting, hostKeys: maskedHostKeys, hasHostKeys: Object.keys(maskedHostKeys) },
    apiPool,
    hasKey: Boolean(provider.apiKey),
    maskedKey: maskSecret(provider.apiKey || ''),
    models: Array.isArray(provider.models) ? provider.models : [],
    lastCheckedAt: provider.lastCheckedAt || null,
    lastStatus: provider.lastStatus || 'unknown',
    lastLatencyMs: provider.lastLatencyMs ?? null,
    lastError: provider.lastError || null,
    createdAt: provider.createdAt,
  };
}

export function validateProviderUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('آدرس Base URL معتبر نیست.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('فقط پروتکل‌های http و https مجاز هستند.');
  }
  const host = parsed.hostname.toLowerCase();
  // Block cloud metadata & link-local addresses
  if (
    host === '169.254.169.254' ||
    host.startsWith('169.254.') ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host === '0.0.0.0'
  ) {
    throw new Error('آدرس مقصد غیرمجاز است.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function getPreset(presetId) {
  return PROVIDER_PRESETS.find((p) => p.id === presetId) || PROVIDER_PRESETS.find((p) => p.id === 'custom');
}

function parseNum(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function formatProviderHttpError(status, errRaw = '', provider = null) {
  const rawStr = String(errRaw || '').trim();
  let upstreamMsg = '';
  let upstreamCode = '';
  if (rawStr) {
    try {
      const parsed = JSON.parse(rawStr);
      upstreamMsg = String(parsed?.error?.message || parsed?.message || parsed?.detail || '').trim();
      upstreamCode = String(parsed?.error?.code || parsed?.code || '').trim();
    } catch {
      upstreamMsg = rawStr.slice(0, 200);
    }
  }

  const lower = `${upstreamMsg} ${upstreamCode}`.toLowerCase();
  const provName = provider?.name || provider?.preset || 'سرویس‌دهنده';
  const isOpenRouter = provider?.preset === 'openrouter' || String(provider?.baseUrl || '').toLowerCase().includes('openrouter.ai');

  if (status === 401 || lower.includes('user not found') || lower.includes('invalid_api_key') || lower.includes('incorrect api key')) {
    if (lower.includes('user not found') || isOpenRouter) {
      return {
        code: 'invalid_api_key',
        needsReauth: true,
        message: `کلید API برای "${provName}" معتبر نیست یا در OpenRouter یافت نشد (خطای ۴۰۱: ${upstreamMsg || 'User not found'}). لطفاً کلید API جدید و معتبر را وارد کنید؛ در صورت نیاز پارامترهای HTTP-Referer، X-Title یا نوع احراز هویت را بررسی نمایید.`,
      };
    }
    return {
      code: 'invalid_api_key',
      needsReauth: true,
      message: `احراز هویت با "${provName}" ناموفق بود (خطای ۴۰۱: ${upstreamMsg || 'Unauthorized'}). لطفاً کلید API معتبر و نوع هدر احراز هویت (Bearer / x-api-key / api-key) را بررسی و اصلاح کنید.`,
    };
  }

  if (status === 402 || lower.includes('insufficient') || lower.includes('credit') || lower.includes('quota exceeded')) {
    return {
      code: 'insufficient_credits',
      needsReauth: false,
      message: `اعتبار یا سقف حساب "${provName}" کافی نیست (خطای ${status}: ${upstreamMsg || 'Insufficient credits'}). حساب را شارژ کنید یا یک مدل رایگان (:free) انتخاب نمایید.`,
    };
  }

  if (status === 403) {
    return {
      code: 'forbidden',
      needsReauth: true,
      message: `دسترسی توسط "${provName}" رد شد (خطای ۴۰۳: ${upstreamMsg || 'Forbidden'}). ممکن است کلید مجوز کافی نداشته باشد یا نیاز به تنظیم پارامترهای اضافه (HTTP-Referer، X-Title، Organization ID یا هدر سفارشی) باشد.`,
    };
  }

  if (status === 404) {
    return {
      code: 'endpoint_or_model_not_found',
      needsReauth: false,
      message: `مسیر API یا مدل در "${provName}" یافت نشد (خطای ۴۰۴: ${upstreamMsg || 'Not Found'}). آدرس Base URL (معمولاً با /v1) و شناسه مدل را بررسی کنید.`,
    };
  }

  if (status === 429) {
    return {
      code: 'upstream_rate_limit',
      needsReauth: false,
      message: `محدودیت نرخ درخواست در "${provName}" پر شده است (خطای ۴۲۹: ${upstreamMsg || 'Rate limited'}). چند لحظه صبر کنید یا مدل/سرویس‌دهنده‌ی دیگری انتخاب نمایید.`,
    };
  }

  return {
    code: upstreamCode || `http_${status || 'error'}`,
    needsReauth: false,
    message: `خطای HTTP ${status} از "${provName}"${upstreamMsg ? `: ${upstreamMsg}` : ''}`,
  };
}

/**
 * Automatically detects model pricing and free status from provider /models metadata.
 * Never uses any manual/hardcoded price table.
 */
export function normalizeDiscoveredModel(raw, provider) {
  const id = typeof raw === 'string' ? raw : raw?.id || raw?.name;
  if (!id) return null;

  const pricing = raw?.pricing || {};
  let promptCost = parseNum(pricing.prompt ?? raw?.input_cost ?? raw?.prompt_cost);
  let completionCost = parseNum(pricing.completion ?? raw?.output_cost ?? raw?.completion_cost);

  if (promptCost === null && pricing.prompt_per_1m !== undefined) {
    const p1m = parseNum(pricing.prompt_per_1m);
    if (p1m !== null) promptCost = p1m / 1_000_000;
  }
  if (completionCost === null && pricing.completion_per_1m !== undefined) {
    const c1m = parseNum(pricing.completion_per_1m);
    if (c1m !== null) completionCost = c1m / 1_000_000;
  }

  const tags = Array.isArray(raw?.tags) ? raw.tags.map((t) => String(t).toLowerCase()) : [];
  const lowerId = String(id).toLowerCase();
  const explicitlyFree =
    raw?.free === true ||
    raw?.is_free === true ||
    raw?.known_free === true ||
    raw?.tier === 'free' ||
    tags.includes('free') ||
    lowerId.endsWith(':free') ||
    lowerId.includes('/free') ||
    (promptCost === 0 && completionCost === 0);

  const pricingKnown = explicitlyFree || promptCost !== null || completionCost !== null;
  if (explicitlyFree) {
    promptCost = 0;
    completionCost = 0;
  }

  const contextLength = parseNum(
    raw?.context_length ?? raw?.top_provider?.context_length ?? raw?.max_context_length ?? raw?.input_token_limit
  );
  const maxCompletionTokens = parseNum(
    raw?.top_provider?.max_completion_tokens ?? raw?.max_output_tokens ?? raw?.output_token_limit
  );
  const ownedBy =
    raw?.owned_by ||
    (String(id).includes('/') ? String(id).split('/')[0] : provider.name);
  const modality = raw?.architecture?.modality || raw?.type || null;
  const description = raw?.description ? String(raw.description).slice(0, 140) : '';

  return {
    id: String(id),
    name: raw?.name ? String(raw.name) : String(id),
    fullId: `${provider.name}/${id}`,
    providerId: provider.id,
    providerName: provider.name,
    isFree: Boolean(explicitlyFree),
    pricingKnown,
    promptCostPerToken: promptCost,
    completionCostPerToken: completionCost,
    contextLength,
    maxCompletionTokens,
    ownedBy: String(ownedBy),
    modality: modality ? String(modality) : null,
    description,
  };
}

export function resolveEffectiveAuthType(provider) {
  const explicit = provider.authType && provider.authType !== 'auto' ? provider.authType : '';
  if (explicit) return explicit;
  const preset = getPreset(provider.preset);
  return preset.authType || 'bearer';
}

export function buildProviderHeaders(provider, publicUrl = '', apiKeyOverride = null) {
  const effectiveAuth = resolveEffectiveAuthType(provider);
  const isOpenRouter =
    provider.preset === 'openrouter' || String(provider.baseUrl || '').toLowerCase().includes('openrouter.ai');
  const effectiveApiKey = apiKeyOverride !== null && apiKeyOverride !== undefined
    ? String(apiKeyOverride).trim()
    : String(provider.apiKey || '').trim();
  const headers = {
    'Content-Type': 'application/json',
  };

  if (effectiveApiKey && effectiveAuth !== 'none') {
    if (effectiveAuth === 'anthropic') {
      headers['x-api-key'] = effectiveApiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (effectiveAuth === 'x-api-key') {
      headers['x-api-key'] = effectiveApiKey;
    } else if (effectiveAuth === 'api-key') {
      headers['api-key'] = effectiveApiKey;
    } else {
      headers['Authorization'] = `Bearer ${effectiveApiKey}`;
    }
  }

  const siteUrl = String(provider.siteUrl || publicUrl || (isOpenRouter ? 'https://literoute.local' : '')).trim();
  const appTitle = String(provider.appTitle || (isOpenRouter ? 'LiteRoute' : '')).trim();
  if (siteUrl) headers['HTTP-Referer'] = siteUrl;
  if (appTitle) headers['X-Title'] = appTitle;
  if (provider.organization) headers['OpenAI-Organization'] = String(provider.organization).trim();

  if (provider.extraHeaders && typeof provider.extraHeaders === 'object') {
    for (const [k, v] of Object.entries(provider.extraHeaders)) {
      if (k && v) headers[k] = String(v);
    }
  }

  return headers;
}

export async function verifyOpenRouterKey(baseUrl, headers, timeoutMs, provider, settings = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 8000));
  const ctx = { provider, settings };
  try {
    let res = await upstreamFetch(`${baseUrl}/auth/key`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    }, ctx);
    if (res.status === 404) {
      res = await upstreamFetch(`${baseUrl}/key`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      }, ctx);
    }
    if (res.status === 404 || res.status === 405) {
      // Endpoint unavailable (e.g., mock server or non-standard OpenRouter mirror)
      return { ok: true, skipped: true };
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const formatted = formatProviderHttpError(res.status, errText, provider);
      return { ok: false, status: res.status, errorCode: formatted.code, needsReauth: formatted.needsReauth, error: formatted.message };
    }
    return { ok: true };
  } catch (err) {
    return { ok: true, skipped: true, warning: err?.message };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverProviderModels(provider, timeoutMs = 10000, options = {}) {
  const baseUrl = validateProviderUrl(provider.baseUrl);
  const preset = getPreset(provider.preset);
  const effectiveAuth = resolveEffectiveAuthType(provider);
  const started = Date.now();
  const fallbackPoolKey = getProviderEffectiveApis(provider).find((a) => a.enabled !== false && a.apiKey)?.apiKey || '';
  const probeKey = String(provider.apiKey || fallbackPoolKey || '').trim();

  if (preset.requiresKey && effectiveAuth !== 'none' && !probeKey) {
    return {
      ok: false,
      latencyMs: 0,
      errorStatus: 400,
      errorCode: 'missing_api_key',
      needsReauth: true,
      error: `کلید API برای سرویس "${preset.name}" الزامی است. لطفاً کلید معتبر را وارد کنید.`,
      models: [],
    };
  }

  const headers = buildProviderHeaders(provider, options.publicUrl || '', probeKey);

  // OpenRouter /models is public and returns 200 even with an invalid key; verify /auth/key first!
  const isOpenRouter = preset.id === 'openrouter' || baseUrl.toLowerCase().includes('openrouter.ai');
  if (isOpenRouter && probeKey) {
    const keyCheck = await verifyOpenRouterKey(baseUrl, headers, timeoutMs, provider, options.settings || null);
    if (!keyCheck.ok) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        errorStatus: keyCheck.status || 401,
        errorCode: keyCheck.errorCode || 'invalid_api_key',
        needsReauth: Boolean(keyCheck.needsReauth),
        error: keyCheck.error,
        models: [],
      };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await upstreamFetch(`${baseUrl}/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    }, { provider, settings: options.settings || null });
    const latencyMs = Date.now() - started;

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const formatted = formatProviderHttpError(res.status, errText, provider);
      return {
        ok: false,
        latencyMs,
        errorStatus: res.status,
        errorCode: formatted.code,
        needsReauth: formatted.needsReauth,
        error: formatted.message,
        models: [],
      };
    }

    const body = await res.json();
    const rawList = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : Array.isArray(body) ? body : [];
    const models = rawList
      .map((item) => normalizeDiscoveredModel(item, provider))
      .filter(Boolean);

    return { ok: true, latencyMs, models };
  } catch (err) {
    const latencyMs = Date.now() - started;
    let proxyHint = '';
    try {
      if (resolveUpstreamProxyUrl(provider, options.settings || null)) {
        proxyHint = ' — ارتباط از طریق پروکسی خروجی برقرار نشد؛ آدرس/وضعیت پروکسی (upstreamProxy) را بررسی کنید.';
      }
    } catch {
      proxyHint = ' — پروکسی خروجی این provider نامعتبر است؛ آدرس آن را اصلاح کنید.';
    }
    const cause = describeUpstreamFailure(err);
    const msg =
      err?.name === 'AbortError'
        ? 'پاسخ از provider به موقع دریافت نشد (Timeout). آدرس Base URL و دسترسی شبکه را بررسی کنید.'
        : `خطای اتصال به ${provider.name || baseUrl}: ${err?.message || 'خطای شبکه'}${cause ? ` (${cause})` : ''}${proxyHint}`;
    return { ok: false, latencyMs, errorStatus: 0, errorCode: 'network_error', needsReauth: false, error: msg, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverModelHosts(provider, modelId, timeoutMs = 6000, options = {}) {
  if (!provider || !modelId) return { ok: false, hosts: [] };
  const baseUrl = validateProviderUrl(provider.baseUrl);
  const cleanModel = String(modelId).trim();
  const fallbackPoolKey = getProviderEffectiveApis(provider).find((a) => a.enabled !== false && a.apiKey)?.apiKey || '';
  const probeKey = String(provider.apiKey || fallbackPoolKey || '').trim();
  const headers = buildProviderHeaders(provider, options.publicUrl || '', probeKey);

  // Strip :free / variant suffix for OpenRouter endpoints URL when querying author/slug
  const baseModelSlug = cleanModel.replace(/:(?:free|beta|extended|thinking)$/i, '');
  const parts = baseModelSlug.split('/');
  const candidates = [];
  if (parts.length >= 2) {
    const author = encodeURIComponent(parts[0]);
    const slug = encodeURIComponent(parts.slice(1).join('/'));
    candidates.push(`${baseUrl}/models/${author}/${slug}/endpoints`);
  }
  candidates.push(`${baseUrl}/models/${encodeURIComponent(baseModelSlug)}/endpoints`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const hostCtx = { provider, settings: options.settings || null };
  try {
    for (const url of candidates) {
      const res = await upstreamFetch(url, { method: 'GET', headers, signal: controller.signal }, hostCtx);
      if (!res.ok) continue;
      const body = await res.json().catch(() => null);
      const rawEndpoints = Array.isArray(body?.data?.endpoints)
        ? body.data.endpoints
        : Array.isArray(body?.endpoints)
          ? body.endpoints
          : Array.isArray(body?.data)
            ? body.data
            : [];
      const hosts = rawEndpoints
        .map((ep) => {
          const providerName = String(ep?.provider_name || ep?.providerName || ep?.name || '').trim();
          if (!providerName) return null;
          return {
            name: providerName,
            tag: String(ep?.tag || providerName).trim(),
            contextLength: parseNum(ep?.context_length),
            promptCostPerToken: parseNum(ep?.pricing?.prompt),
            completionCostPerToken: parseNum(ep?.pricing?.completion),
            latencyMs: parseNum(ep?.latency_last_30m?.p50 ?? ep?.latencyMs ?? ep?.latency_ms),
            throughput: parseNum(ep?.throughput_last_30m?.p50 ?? ep?.throughput),
            status: ep?.status !== undefined ? ep.status : 'online',
          };
        })
        .filter(Boolean);
      return { ok: true, hosts };
    }
    return { ok: false, hosts: [] };
  } catch {
    return { ok: false, hosts: [] };
  } finally {
    clearTimeout(timer);
  }
}

export function createProviderRecord({
  name,
  preset,
  baseUrl,
  apiKey,
  enabled = true,
  primaryApiEnabled = true,
  supportsHostRouting = false,
  authType = 'auto',
  siteUrl = '',
  appTitle = '',
  organization = '',
  extraHeaders = {},
  defaultParams = {},
  apiPool = [],
  providerStrategy = {},
  hostRouting = {},
  proxyMode = 'inherit',
  proxyUrl = '',
}) {
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 50) {
    throw new Error('نام provider باید بین ۱ تا ۵۰ کاراکتر باشد.');
  }
  if (/[/\\]/.test(cleanName)) {
    throw new Error('نام provider نباید شامل کاراکتر / یا \\ باشد.');
  }

  const cleanAuth = ALLOWED_AUTH_TYPES.includes(authType) ? authType : 'auto';
  const presetObj = getPreset(preset || 'custom');
  const effectiveUrl = validateProviderUrl(baseUrl || presetObj.baseUrl);
  const cleanExtraHeaders = normalizeExtraHeaders(extraHeaders);
  const cleanDefaultParams = normalizeDefaultParams(defaultParams);
  const ALLOWED_PROXY_MODES = ['inherit', 'direct', 'custom'];
  const cleanProxyMode = ALLOWED_PROXY_MODES.includes(proxyMode) ? proxyMode : 'inherit';
  const cleanProxyUrl = cleanProxyMode === 'custom' ? String(proxyUrl || '').trim() : '';

  return {
    id: `prv_${crypto.randomBytes(6).toString('hex')}`,
    name: cleanName,
    preset: presetObj.id,
    baseUrl: effectiveUrl,
    apiKey: String(apiKey || '').trim(),
    enabled: Boolean(enabled),
    primaryApiEnabled: Boolean(primaryApiEnabled),
    supportsHostRouting: Boolean(supportsHostRouting),
    authType: cleanAuth,
    siteUrl: String(siteUrl || '').trim(),
    appTitle: String(appTitle || '').trim(),
    organization: String(organization || '').trim(),
    extraHeaders: cleanExtraHeaders,
    defaultParams: cleanDefaultParams,
    proxyMode: cleanProxyMode,
    proxyUrl: cleanProxyUrl,
    providerStrategy: normalizeProviderStrategy(providerStrategy),
    hostRouting: normalizeHostRouting(hostRouting),
    apiPool: normalizeApiPool(apiPool),
    models: [],
    lastCheckedAt: null,
    lastStatus: 'unknown',
    lastLatencyMs: null,
    lastError: null,
    createdAt: new Date().toISOString(),
  };
}

export function pickRecommendedFreeModel(models = []) {
  const freeModels = models.filter((m) => m.isFree);
  const pool = freeModels.length > 0 ? freeModels : models;
  if (pool.length === 0) return { recommended: null, freeModels: [] };

  const scoreModel = (m) => {
    const id = String(m.id || '').toLowerCase();
    let score = m.isFree ? 100 : 0;
    if (/embed|whisper|tts|moderation|dall-e|imagen|audio/.test(id)) score -= 200;
    if (/^~|toolcall|omni|-vl\b|:thinking/.test(id)) score -= 25;
    if (/llama-3\.3|llama-3\.1|qwen2\.5|qwen-2\.5|qwen3|deepseek|gemini-2|gemma-3|gemma-2|mistral|nemotron|ernie/.test(id)) score += 40;
    if (/instruct|chat|lightning|flash|70b|72b|32b|r1|v3/.test(id)) score += 20;
    if ((Number(m.contextLength) || 0) >= 32000) score += 10;
    if (/:free$/.test(id)) score += 10;
    return score;
  };

  const sortedFree = [...freeModels].sort((a, b) => scoreModel(b) - scoreModel(a));
  const sortedPool = [...pool].sort((a, b) => scoreModel(b) - scoreModel(a));
  return {
    recommended: sortedPool[0] || null,
    freeModels: sortedFree,
  };
}

// Model family for the model-directory "similar models" feature:
// "z-ai/glm-5.3-flash:free" -> "glm" (leading alpha token of the bare model name).
export function extractModelFamily(modelId) {
  let id = String(modelId || '').toLowerCase().trim();
  id = id.replace(/:(?:free|beta|extended|thinking)$/i, '');
  if (id.includes('/')) id = id.split('/').pop();
  const m = /^([a-z][a-z0-9]*)/.exec(id);
  return m ? m[1] : id.split(/[-_.]/)[0] || id;
}

// Filter a provider catalog (or any model-id list) down to models of the same family
// as modelId, excluding the model itself — used by GET /api/models/:id/related.
export function filterRelatedModels(list, modelId, limit = 24) {
  const family = extractModelFamily(modelId);
  const selfNorm = String(modelId || '').toLowerCase().replace(/:(?:free|beta|extended|thinking)$/i, '');
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const id = String(typeof raw === 'string' ? raw : raw?.id || raw?.name || '').trim();
    if (!id) continue;
    const norm = id.toLowerCase().replace(/:(?:free|beta|extended|thinking)$/i, '');
    if (!norm || norm === selfNorm || seen.has(norm)) continue;
    if (extractModelFamily(id) !== family) continue;
    seen.add(norm);
    const pricing = raw?.pricing || null;
    const promptCost = pricing ? Number(pricing.prompt) : NaN;
    const completionCost = pricing ? Number(pricing.completion) : NaN;
    out.push({
      modelId: id,
      ownedBy: raw?.owned_by || raw?.ownedBy || (id.includes('/') ? id.split('/')[0] : ''),
      isFree: raw?.isFree ?? (norm.endsWith(':free') || (promptCost === 0 && completionCost === 0)),
      contextLength: raw?.context_length || raw?.contextLength || null,
    });
    if (out.length >= limit) break;
  }
  return out;
}
