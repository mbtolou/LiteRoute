// Outbound (upstream) proxy support.
// Global setting: settings.upstreamProxy = { enabled: boolean, url: string }
// Per-provider override: provider.proxyMode = 'inherit' | 'direct' | 'custom' (+ provider.proxyUrl)

const PROXY_PROTOCOLS = new Set(['http:', 'https:']);
const proxyAgentCache = new Map();

// undici is a regular dependency, but the app must still start if node_modules is
// stale (e.g. code pulled without re-running npm install): ProxyAgent is only
// required when a proxy is actually used.
let ProxyAgent = null;
let undiciFetch = null;
try {
  const undici = await import('undici');
  ProxyAgent = undici.ProxyAgent;
  undiciFetch = undici.fetch;
} catch {
  // Stays null; getProxyAgent() raises a clear Persian error on actual proxy use.
}

export function normalizeUpstreamProxyUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('آدرس پروکسی خروجی نامعتبر است. نمونهٔ صحیح: http://127.0.0.1:7890 یا http://user:pass@host:port');
  }
  if (!PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error('پروکسی خروجی فقط با پروتکل http یا https پشتیبانی می‌شود (نمونه: http://127.0.0.1:7890).');
  }
  if (!parsed.hostname) {
    throw new Error('آدرس پروکسی باید شامل hostname باشد.');
  }
  const auth = parsed.username || parsed.password ? `${parsed.username}:${parsed.password}` : '';
  return `${parsed.protocol}//${auth ? `${auth}@` : ''}${parsed.host}`;
}

export function resolveUpstreamProxyUrl(provider, settings) {
  const mode = String(provider?.proxyMode || 'inherit');
  if (mode === 'direct') return '';
  if (mode === 'custom') {
    const raw = String(provider?.proxyUrl || '').trim();
    if (!raw) {
      throw new Error('حالت پروکسی سفارشی انتخاب شده اما آدرس پروکسی این provider خالی است.');
    }
    return normalizeUpstreamProxyUrl(raw);
  }
  const up = settings?.upstreamProxy || {};
  if (up.enabled && String(up.url || '').trim()) {
    return normalizeUpstreamProxyUrl(up.url);
  }
  return '';
}

function buildProxyAgent(proxyUrl) {
  const parsed = new URL(proxyUrl);
  if (parsed.username || parsed.password) {
    const user = decodeURIComponent(parsed.username);
    const pass = decodeURIComponent(parsed.password);
    const token = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    return new ProxyAgent({ uri: proxyUrl, token });
  }
  return new ProxyAgent(proxyUrl);
}

function getProxyAgent(proxyUrl) {
  if (!ProxyAgent) {
    throw new Error(
      'پروکسی خروجی فعال است اما پکیج "undici" نصب نیست. در پوشهٔ پروژه دستور "npm install" را اجرا کنید و برنامه را دوباره اجرا کنید.'
    );
  }
  let agent = proxyAgentCache.get(proxyUrl);
  if (!agent) {
    if (proxyAgentCache.size > 50) proxyAgentCache.clear();
    agent = buildProxyAgent(proxyUrl);
    proxyAgentCache.set(proxyUrl, agent);
  }
  return agent;
}

export function clearUpstreamProxyAgents() {
  proxyAgentCache.clear();
}

// Unwrap undici's nested error causes ("TypeError: fetch failed") into a short,
// human-readable chain (e.g. "UND_ERR_CONNECT_ERROR ← connect ECONNREFUSED 127.0.0.1:1").
// Starts BELOW the top-level error, whose message the caller already shows.
export function describeUpstreamFailure(err, maxDepth = 5) {
  const parts = [];
  let cur = err?.cause;
  for (let i = 0; cur && i < maxDepth; i += 1) {
    const name = cur.name && cur.name !== 'Error' ? cur.name : '';
    const msg = cur.message && cur.message !== 'fetch failed' ? String(cur.message).slice(0, 140) : '';
    const piece = [cur.code, name, msg].filter(Boolean).join(' ');
    if (piece && !parts.includes(piece)) parts.push(piece);
    if (!cur.cause && Array.isArray(cur.errors) && cur.errors[0]) {
      cur = cur.errors[0]; // AggregateError: descend into the first sub-error
      continue;
    }
    cur = cur.cause;
  }
  return parts.join(' ← ');
}

// Drop-in replacement for global fetch on every upstream (outbound) call.
// ctx = { provider, settings } — resolves which proxy to use, if any.
export async function upstreamFetch(resource, init = {}, ctx = {}) {
  const proxyUrl = resolveUpstreamProxyUrl(ctx?.provider, ctx?.settings);
  if (!proxyUrl) return fetch(resource, init);
  // IMPORTANT: proxied requests must go through undici's OWN fetch. Node's built-in
  // fetch rejects dispatchers from the npm undici package with
  // "InvalidArgumentError: invalid onRequestStart method" (handler interface mismatch),
  // which surfaces as an opaque "fetch failed".
  return undiciFetch(resource, { ...init, dispatcher: getProxyAgent(proxyUrl) });
}
