export const DEFAULT_RETRY_POLICY = Object.freeze({
  enabled: true,
  maxRetries: 2,
  initialDelayMs: 350,
  maxDelayMs: 5000,
  backoffMultiplier: 2,
  jitter: true,
  requestTimeoutMs: 45000,
  assistantTimeoutMs: 25000,
  retryOnTimeout: true,
  retryOnNetworkError: true,
  retryOn5xx: true,
  retryOn429: true,
  retryOnStreamError: true,
  retryAssistant: true,
  retryBeforeFallback: true,
});

function clampInt(val, fallback, min, max, label) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(`مقدار "${label}" باید عدد صحیح بین ${min} تا ${max} باشد.`);
  }
  return n;
}

function clampFloat(val, fallback, min, max, label) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`مقدار "${label}" باید عددی بین ${min} تا ${max} باشد.`);
  }
  return Number(n.toFixed(2));
}

export function normalizeRetryPolicy(input = {}, base = DEFAULT_RETRY_POLICY) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('ساختار retryPolicy باید یک آبجکت معتبر باشد.');
  }
  const merged = { ...DEFAULT_RETRY_POLICY, ...(base || {}) };
  const initialDelayMs = clampInt(input.initialDelayMs, merged.initialDelayMs, 50, 30000, 'تاخیر اولیه (ms)');
  let maxDelayMs = clampInt(input.maxDelayMs, merged.maxDelayMs, 100, 60000, 'حداکثر تاخیر (ms)');
  if (maxDelayMs < initialDelayMs) {
    maxDelayMs = initialDelayMs;
  }

  return {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : Boolean(merged.enabled),
    maxRetries: clampInt(input.maxRetries, merged.maxRetries, 0, 10, 'حداکثر تلاش مجدد'),
    initialDelayMs,
    maxDelayMs,
    backoffMultiplier: clampFloat(input.backoffMultiplier, merged.backoffMultiplier, 1, 5, 'ضریب افزایش تاخیر'),
    jitter: input.jitter !== undefined ? Boolean(input.jitter) : Boolean(merged.jitter),
    requestTimeoutMs: clampInt(input.requestTimeoutMs, merged.requestTimeoutMs, 2000, 180000, 'تایم‌اوت درخواست (ms)'),
    assistantTimeoutMs: clampInt(input.assistantTimeoutMs, merged.assistantTimeoutMs, 2000, 120000, 'تایم‌اوت دستیار (ms)'),
    retryOnTimeout: input.retryOnTimeout !== undefined ? Boolean(input.retryOnTimeout) : Boolean(merged.retryOnTimeout),
    retryOnNetworkError:
      input.retryOnNetworkError !== undefined ? Boolean(input.retryOnNetworkError) : Boolean(merged.retryOnNetworkError),
    retryOn5xx: input.retryOn5xx !== undefined ? Boolean(input.retryOn5xx) : Boolean(merged.retryOn5xx),
    retryOn429: input.retryOn429 !== undefined ? Boolean(input.retryOn429) : Boolean(merged.retryOn429),
    retryOnStreamError:
      input.retryOnStreamError !== undefined ? Boolean(input.retryOnStreamError) : Boolean(merged.retryOnStreamError),
    retryAssistant: input.retryAssistant !== undefined ? Boolean(input.retryAssistant) : Boolean(merged.retryAssistant),
    retryBeforeFallback:
      input.retryBeforeFallback !== undefined ? Boolean(input.retryBeforeFallback) : Boolean(merged.retryBeforeFallback),
  };
}

export function isRetryableFailure(info = {}, policy = DEFAULT_RETRY_POLICY) {
  if (!policy || !policy.enabled || (Number(policy.maxRetries) || 0) <= 0) {
    return false;
  }
  const status = Number(info.status) || 0;
  // Never retry hard auth / client payload errors
  if ([400, 401, 402, 403, 404, 422].includes(status)) {
    return false;
  }
  if (status === 429) {
    return Boolean(policy.retryOn429);
  }
  if (status === 408) {
    return Boolean(policy.retryOnTimeout);
  }
  if (status >= 500 && status <= 599) {
    return Boolean(policy.retryOn5xx);
  }
  if (info.isStreamError) {
    return Boolean(policy.retryOnStreamError);
  }
  if (info.isTimeout) {
    return Boolean(policy.retryOnTimeout);
  }
  if (status === 0 || info.isNetworkError) {
    return Boolean(policy.retryOnNetworkError);
  }
  return false;
}

// OpenAI/Anthropic/OpenRouter word this differently per provider, so match on
// the shared vocabulary instead of a single code.
const CONTEXT_OVERFLOW_MARKERS = [
  'context_length_exceeded',
  'context length',
  'context window',
  'context_limit',
  'maximum context',
  'too long',
  'too many tokens',
  'exceed the model',
  'exceeds the available',
  'prompt is too long',
];

/**
 * A 4xx that means "this model cannot hold the prompt". Such failures are
 * model-specific: retrying the same model is pointless, a larger context
 * window is the answer.
 */
export function isContextOverflowFailure(info = {}) {
  const status = Number(info.httpStatus) || Number(info.status) || 0;
  if (status < 400 || status > 499) return false;
  const code = String(info.code || '').toLowerCase();
  if (code === 'context_length_exceeded') return true;
  const text = `${info.reason || ''} ${info.errorBody || ''}`.toLowerCase();
  if (!text.trim()) return false;
  return CONTEXT_OVERFLOW_MARKERS.some((marker) => text.includes(marker));
}

export function computeRetryDelayMs(retryIndex, policy = DEFAULT_RETRY_POLICY, retryAfterHeader = '') {
  const initial = Math.max(50, Number(policy.initialDelayMs) || DEFAULT_RETRY_POLICY.initialDelayMs);
  const maxDelay = Math.max(initial, Number(policy.maxDelayMs) || DEFAULT_RETRY_POLICY.maxDelayMs);
  const mult = Math.max(1, Number(policy.backoffMultiplier) || DEFAULT_RETRY_POLICY.backoffMultiplier);

  let delay = initial * Math.pow(mult, Math.max(0, retryIndex));
  if (retryAfterHeader) {
    const secs = Number(String(retryAfterHeader).trim());
    if (Number.isFinite(secs) && secs > 0) {
      delay = Math.max(delay, Math.round(secs * 1000));
    }
  }
  delay = Math.min(maxDelay, delay);
  if (policy.jitter) {
    const spread = delay * 0.2;
    delay = delay - spread + Math.random() * (spread * 2);
    // Re-clamp after jitter so the ±20% spread never exceeds maxDelayMs
    delay = Math.min(maxDelay, delay);
  }
  return Math.max(25, Math.round(delay));
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}
