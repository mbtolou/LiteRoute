// Token/context-window math shared by routing and reporting. Kept free of
// provider calls so the proxy can decide before it spends a request.

export function estimateTokensApprox(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 4));
}

export function estimatePromptTokens(body = {}) {
  const source = Array.isArray(body.messages) && body.messages.length > 0
    ? JSON.stringify(body.messages)
    : Array.isArray(body.prompt)
      ? JSON.stringify(body.prompt)
      : String(body.prompt || '');
  return estimateTokensApprox(source);
}

/**
 * Tokens the upstream must be able to hold: the prompt plus whatever the client
 * reserved for the completion. Returns 0 when nothing can be inferred, which
 * callers treat as "no context requirement".
 */
export function requiredContextTokens(body = {}) {
  if (!body || typeof body !== 'object') return 0;
  const reserved = Number(body.max_tokens ?? body.max_completion_tokens) || 0;
  return estimatePromptTokens(body) + reserved;
}

/** Declared context window of a candidate in tokens, or null when unknown. */
export function contextWindowOf(cand) {
  const n = Number(cand?.contextLength) || 0;
  return n > 0 ? n : null;
}

/** Unknown windows are never treated as too small; the upstream decides instead. */
export function fitsContext(cand, requiredTokens) {
  const window = contextWindowOf(cand);
  if (window === null) return true;
  return window >= requiredTokens;
}

export function sortByContextDesc(items = []) {
  return [...items].sort((a, b) => {
    const wa = contextWindowOf(a);
    const wb = contextWindowOf(b);
    if (wa === wb) return 0;
    if (wa === null) return 1;
    if (wb === null) return -1;
    return wb - wa;
  });
}

export function largestContextWindow(items = []) {
  let max = 0;
  for (const item of items) {
    const w = contextWindowOf(item);
    if (w && w > max) max = w;
  }
  return max;
}

export function formatTokenCount(value) {
  return Number(value || 0).toLocaleString('en-US');
}
