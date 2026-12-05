import crypto from 'node:crypto';

const MAX_BUFFER = 300;
const MAX_AI_TRACES = 60;

export function redactSensitiveText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, 'sk-••••')
    .replace(/gsk_[a-zA-Z0-9_-]{8,}/g, 'gsk_••••')
    .replace(/AIza[a-zA-Z0-9_-]{8,}/g, 'AIza••••')
    .replace(/Bearer\s+[a-zA-Z0-9._-]{8,}/gi, 'Bearer ••••')
    .slice(0, 320);
}

function redactTextPreserveLen(text, maxLen = 4000) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, 'sk-••••')
    .replace(/gsk_[a-zA-Z0-9_-]{8,}/g, 'gsk_••••')
    .replace(/AIza[a-zA-Z0-9_-]{8,}/g, 'AIza••••')
    .replace(/Bearer\s+[a-zA-Z0-9._-]{8,}/gi, 'Bearer ••••')
    .slice(0, maxLen);
}

export function redactSecretsDeep(val, depth = 0) {
  if (depth > 10) return '[truncated]';
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') return redactTextPreserveLen(val, 4000);
  if (typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.slice(0, 60).map((item) => redactSecretsDeep(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    const lk = k.toLowerCase();
    if (
      lk === 'apikey' ||
      lk === 'api_key' ||
      lk === 'masterkey' ||
      lk === 'authorization' ||
      lk === 'x-api-key' ||
      lk === 'x-master-key' ||
      lk === 'password' ||
      lk === 'passwordhash'
    ) {
      out[k] = v ? '••••' : '';
    } else {
      out[k] = redactSecretsDeep(v, depth + 1);
    }
  }
  return out;
}

export class Monitor {
  constructor() {
    this.events = [];
    this.aiTraces = [];
    this.clients = new Set();
  }

  emit({ type, level = 'info', message, provider = null, model = null, keyName = null, latencyMs = null, meta = null }) {
    const evt = {
      id: crypto.randomBytes(6).toString('hex'),
      ts: new Date().toISOString(),
      type: String(type || 'info'),
      level: String(level),
      message: redactSensitiveText(String(message || '')),
      provider: provider ? String(provider) : null,
      model: model ? String(model) : null,
      keyName: keyName ? String(keyName) : null,
      latencyMs: typeof latencyMs === 'number' ? Math.round(latencyMs) : null,
      meta: meta && typeof meta === 'object' ? meta : null,
    };

    this.events.push(evt);
    if (this.events.length > MAX_BUFFER) {
      this.events.shift();
    }

    const payload = `data: ${JSON.stringify(evt)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
    return evt;
  }

  emitAiTrace(trace) {
    const entry = {
      id: `tr_${crypto.randomBytes(5).toString('hex')}`,
      ts: new Date().toISOString(),
      source: trace.source === 'proxy' ? 'proxy' : 'assistant',
      provider: trace.provider ? String(trace.provider) : '',
      model: trace.model ? String(trace.model) : '',
      keyName: trace.keyName ? String(trace.keyName) : null,
      endpoint: trace.endpoint ? String(trace.endpoint) : '',
      attempt: Number(trace.attempt) || 1,
      status: Number(trace.status) || 0,
      ok: Boolean(trace.ok),
      latencyMs: typeof trace.latencyMs === 'number' ? Math.round(trace.latencyMs) : null,
      usage: trace.usage || null,
      requestPayload: redactSecretsDeep(trace.requestPayload ?? null),
      responsePayload: redactSecretsDeep(trace.responsePayload ?? null),
      error: trace.error ? redactTextPreserveLen(String(trace.error), 500) : null,
    };

    this.aiTraces.push(entry);
    if (this.aiTraces.length > MAX_AI_TRACES) {
      this.aiTraces.shift();
    }

    const payload = `event: ai_trace\ndata: ${JSON.stringify(entry)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
    return entry;
  }

  getAiTraces(limit = MAX_AI_TRACES) {
    const n = Math.min(MAX_AI_TRACES, Math.max(1, Number(limit) || MAX_AI_TRACES));
    return this.aiTraces.slice(-n).reverse();
  }

  clearAiTraces() {
    this.aiTraces = [];
  }

  getRecent(limit = 300) {
    const n = Math.min(MAX_BUFFER, Math.max(1, Number(limit) || MAX_BUFFER));
    return this.events.slice(-n).reverse();
  }

  sseHandler() {
    return (req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');

      this.clients.add(res);
      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(heartbeat);
          this.clients.delete(res);
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(heartbeat);
        this.clients.delete(res);
      });
    };
  }
}

export class CircuitBreaker {
  constructor(storage, monitor) {
    this.storage = storage;
    this.monitor = monitor;
    this.states = new Map();
  }

  getThresholds() {
    const cfg = this.storage.getConfig();
    const cb = cfg.settings?.circuitBreaker || {};
    return {
      failureThreshold: Math.max(1, Number(cb.failureThreshold) || 3),
      cooldownSeconds: Math.max(1, Number(cb.cooldownSeconds) || 60),
    };
  }

  _ensure(providerId, providerName = '') {
    let st = this.states.get(providerId);
    if (!st) {
      st = {
        providerId,
        providerName,
        state: 'closed', // 'closed' | 'open' | 'half_open'
        failures: 0,
        openedAt: null,
        cooldownUntil: null,
        lastError: null,
        totalFailures: 0,
        totalSuccesses: 0,
      };
      this.states.set(providerId, st);
    } else if (providerName) {
      st.providerName = providerName;
    }
    return st;
  }

  canRequest(providerId, providerName = '') {
    const st = this._ensure(providerId, providerName);
    if (st.state === 'closed') return { allowed: true, state: 'closed' };

    if (st.state === 'open') {
      if (Date.now() >= st.cooldownUntil) {
        st.state = 'half_open';
        this.monitor.emit({
          type: 'circuit_half_open',
          level: 'warning',
          provider: st.providerName || providerId,
          message: `دوره‌ی خنک‌سازی ${st.providerName || providerId} پایان یافت؛ تلاش آزمایشی انجام می‌شود.`,
        });
        return { allowed: true, state: 'half_open' };
      }
      const remainingSec = Math.max(1, Math.ceil((st.cooldownUntil - Date.now()) / 1000));
      return { allowed: false, state: 'open', remainingSec };
    }

    return { allowed: true, state: 'half_open' };
  }

  recordSuccess(providerId, providerName = '') {
    const st = this._ensure(providerId, providerName);
    const prevState = st.state;
    st.failures = 0;
    st.state = 'closed';
    st.openedAt = null;
    st.cooldownUntil = null;
    st.lastError = null;
    st.totalSuccesses += 1;

    if (prevState === 'open' || prevState === 'half_open') {
      this.monitor.emit({
        type: 'circuit_closed',
        level: 'success',
        provider: st.providerName || providerId,
        message: `مدار ${st.providerName || providerId} با موفقیت بسته شد و به حالت عادی برگشت.`,
      });
    }
  }

  recordFailure(providerId, providerName = '', reason = '') {
    const st = this._ensure(providerId, providerName);
    const { failureThreshold, cooldownSeconds } = this.getThresholds();
    st.failures += 1;
    st.totalFailures += 1;
    st.lastError = redactSensitiveText(reason || 'خطای ناشناخته');

    if (st.state === 'half_open' || st.failures >= failureThreshold) {
      st.state = 'open';
      st.openedAt = Date.now();
      st.cooldownUntil = st.openedAt + cooldownSeconds * 1000;
      this.monitor.emit({
        type: 'circuit_open',
        level: 'error',
        provider: st.providerName || providerId,
        message: `مدار ${st.providerName || providerId} پس از ${st.failures} شکست پیاپی به مدت ${cooldownSeconds} ثانیه باز شد.`,
        meta: { cooldownSeconds, failures: st.failures },
      });
    }
  }

  reset(providerId) {
    this.states.delete(providerId);
  }

  getAllStates(providers = []) {
    const now = Date.now();
    return providers.map((p) => {
      const st = this._ensure(p.id, p.name);
      // Auto-check transition without mutating aggressively if expired
      const isExpiredOpen = st.state === 'open' && st.cooldownUntil && now >= st.cooldownUntil;
      const effectiveState = isExpiredOpen ? 'half_open' : st.state;
      const remainingSec =
        effectiveState === 'open' && st.cooldownUntil ? Math.max(0, Math.ceil((st.cooldownUntil - now) / 1000)) : 0;
      return {
        providerId: p.id,
        providerName: p.name,
        state: effectiveState,
        failures: st.failures,
        remainingSec,
        lastError: st.lastError,
        totalFailures: st.totalFailures,
        totalSuccesses: st.totalSuccesses,
      };
    });
  }
}
