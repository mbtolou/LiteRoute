import crypto from 'node:crypto';
import {
  buildOpenRouterProviderObject,
  buildProviderHeaders,
  formatProviderHttpError,
  getPreset,
  normalizeDefaultParams,
  providerSupportsHostRouting,
  resolveEffectiveAuthType,
  validateProviderUrl,
} from './providers.js';
import { normalizeStrategyInput, selectCandidates } from './strategies.js';
import { resolveEffectiveStrategy } from './registry.js';
import { upstreamFetch, describeUpstreamFailure } from './upstream.js';
import {
  contextWindowOf,
  estimateTokensApprox,
  fitsContext,
  formatTokenCount,
  largestContextWindow,
  requiredContextTokens,
} from './context.js';
import {
  DEFAULT_RETRY_POLICY,
  computeRetryDelayMs,
  isContextOverflowFailure,
  isRetryableFailure,
  normalizeRetryPolicy,
  sleep,
} from './retry.js';

function sanitizeErrorMessage(msg) {
  if (!msg) return 'خطای ارتباط با سرویس هوش مصنوعی';
  return String(msg)
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, 'sk-••••')
    .replace(/Bearer\s+[a-zA-Z0-9._-]{8,}/gi, 'Bearer ••••')
    .slice(0, 400);
}

function estimateCost(candidate, promptTokens, completionTokens) {
  if (candidate.isFree) {
    return { costUsd: 0, costEstimated: false };
  }
  const p = candidate.promptCostPerToken;
  const c = candidate.completionCostPerToken;
  if (p === null && c === null) {
    return { costUsd: 0, costEstimated: true };
  }
  const cost = (Number(promptTokens) || 0) * (Number(p) || 0) + (Number(completionTokens) || 0) * (Number(c) || 0);
  return { costUsd: cost, costEstimated: true };
}

const MAX_CONTEXT_ESCALATION_DEPTH = 3;

function toAnthropicBody(openaiBody, modelId) {
  const messages = Array.isArray(openaiBody.messages) ? openaiBody.messages : [];
  let systemText = '';
  const anthMessages = [];
  for (const m of messages) {
    if (m.role === 'system') {
      systemText += (systemText ? '\n' : '') + (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
    } else {
      anthMessages.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      });
    }
  }
  const body = {
    model: modelId,
    max_tokens: openaiBody.max_tokens || 1024,
    messages: anthMessages,
    stream: Boolean(openaiBody.stream),
  };
  if (systemText) body.system = systemText;
  if (openaiBody.temperature !== undefined) body.temperature = openaiBody.temperature;
  return body;
}

function fromAnthropicResponse(data, modelId) {
  const text = Array.isArray(data.content)
    ? data.content.map((c) => c.text || '').join('')
    : '';
  const inputTokens = data.usage?.input_tokens || 0;
  const outputTokens = data.usage?.output_tokens || 0;
  return {
    id: data.id || `chatcmpl-${crypto.randomBytes(8).toString('hex')}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: modelId,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: text },
        finish_reason: data.stop_reason === 'max_tokens' ? 'length' : 'stop',
      },
    ],
    usage: {
      prompt_tokens: inputTokens,
      completion_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
    },
  };
}

export class ProxyEngine {
  constructor({ storage, usage, monitor, circuitBreaker }) {
    this.storage = storage;
    this.usage = usage;
    this.monitor = monitor;
    this.circuitBreaker = circuitBreaker;
    this.roundRobinCounters = new Map();
    this.rpmWindows = new Map(); // keyId -> [timestamps]
    this.apiRpmWindows = new Map(); // providerId:apiId -> [timestamps]
    this.lastBudgetAlertAt = new Map(); // keyId -> ts
  }

  _consumeApiRpmIfAllowed(cand) {
    const limit = Number(cand?.apiRpm) || 0;
    if (limit <= 0) return true;
    const winKey = `${cand.provider.id}:${cand.apiId || 'primary'}`;
    const now = Date.now();
    const cutoff = now - 60_000;
    const arr = (this.apiRpmWindows.get(winKey) || []).filter((t) => t > cutoff);
    if (arr.length >= limit) {
      this.apiRpmWindows.set(winKey, arr);
      return false;
    }
    arr.push(now);
    this.apiRpmWindows.set(winKey, arr);
    return true;
  }

  _extractVirtualKeyToken(req) {
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      return auth.slice(7).trim();
    }
    if (typeof req.headers['x-api-key'] === 'string') {
      return req.headers['x-api-key'].trim();
    }
    return '';
  }

  _authenticateVirtualKey(req) {
    const token = this._extractVirtualKeyToken(req);
    if (!token || !token.startsWith('sk-lr-')) {
      return {
        error: {
          status: 401,
          code: 'invalid_api_key',
          message: 'کلید مجازی معتبر (sk-lr-...) ارسال نشده است.',
        },
      };
    }
    const config = this.storage.getConfig();
    const key = config.keys.find((k) => k.token === token);
    if (!key) {
      return {
        error: {
          status: 401,
          code: 'invalid_api_key',
          message: 'کلید مجازی یافت نشد.',
        },
      };
    }
    if (key.enabled === false) {
      return {
        error: {
          status: 403,
          code: 'key_disabled',
          message: 'این کلید مجازی غیرفعال شده است.',
        },
      };
    }
    const resolution = resolveEffectiveStrategy(config, key);
    return {
      key: { ...key, strategy: resolution.effectiveStrategy },
      config,
      strategyId: resolution.strategyId,
      strategyName: resolution.strategyName,
      fallbackFrom: resolution.fallbackFrom,
    };
  }

  _checkRpm(key) {
    const limit = Number(key.strategy?.rpm) || 0;
    if (limit <= 0) return { ok: true };
    const now = Date.now();
    const cutoff = now - 60_000;
    const arr = (this.rpmWindows.get(key.id) || []).filter((t) => t > cutoff);
    if (arr.length >= limit) {
      this.rpmWindows.set(key.id, arr);
      return {
        ok: false,
        message: `محدودیت نرخ درخواست (${limit} درخواست در دقیقه) برای کلید ${key.name} پر شده است.`,
      };
    }
    arr.push(now);
    this.rpmWindows.set(key.id, arr);
    return { ok: true };
  }

  _checkBudgets(key, config) {
    const cons = this.usage.getKeyConsumption(key.id);
    const maxTokensDaily = Number(key.strategy?.max_tokens_daily) || 0;
    const maxCost = Number(key.strategy?.max_cost) || 0;
    const alertPct = Number(key.strategy?.budget_alert_pct) || config.settings?.defaultBudgetAlertPct || 80;

    if (maxTokensDaily > 0 && cons.todayTokens >= maxTokensDaily) {
      return {
        ok: false,
        code: 'budget_tokens_exceeded',
        status: 429,
        message: `سقف توکن روزانه (${maxTokensDaily.toLocaleString('en-US')}) برای کلید ${key.name} به پایان رسیده است.`,
        remainingBudgetUsd: maxCost > 0 ? Math.max(0, maxCost - cons.totalCostUsd) : Infinity,
      };
    }

    if (maxCost > 0 && cons.totalCostUsd >= maxCost) {
      return {
        ok: false,
        code: 'budget_cost_exceeded',
        status: 429,
        message: `سقف بودجه دلاری ($${maxCost}) برای کلید ${key.name} به پایان رسیده است.`,
        remainingBudgetUsd: 0,
      };
    }

    // Check 80% budget alert threshold
    const costPct = maxCost > 0 ? (cons.totalCostUsd / maxCost) * 100 : 0;
    const tokPct = maxTokensDaily > 0 ? (cons.todayTokens / maxTokensDaily) * 100 : 0;
    const currentMaxPct = Math.max(costPct, tokPct);
    if (currentMaxPct >= alertPct) {
      const lastAlert = this.lastBudgetAlertAt.get(key.id) || 0;
      if (Date.now() - lastAlert > 60_000) {
        this.lastBudgetAlertAt.set(key.id, Date.now());
        this.monitor.emit({
          type: 'budget_alert',
          level: 'warning',
          keyName: key.name,
          message: `هشدار بودجه: مصرف کلید ${key.name} به ${Math.round(currentMaxPct)}٪ سقف مجاز رسید.`,
          meta: { pct: Math.round(currentMaxPct), alertPct },
        });
      }
    }

    return {
      ok: true,
      remainingBudgetUsd: maxCost > 0 ? Math.max(0, maxCost - cons.totalCostUsd) : Infinity,
    };
  }

  handleListModels() {
    return (req, res) => {
      const auth = this._authenticateVirtualKey(req);
      if (auth.error) {
        return res.status(auth.error.status).json({ error: auth.error });
      }
      const { config } = auth;
      const items = [];
      const seen = new Set();
      const nowSec = Math.floor(Date.now() / 1000);

      for (const p of config.providers) {
        if (p.enabled === false) continue;
        for (const m of p.models || []) {
          const fullId = `${p.name}/${m.id}`;
          if (!seen.has(fullId)) {
            seen.add(fullId);
            items.push({
              id: fullId,
              object: 'model',
              created: nowSec,
              owned_by: p.name,
              literoute: { is_free: m.isFree, pricing_known: m.pricingKnown },
            });
          }
          if (!seen.has(m.id)) {
            seen.add(m.id);
            items.push({
              id: m.id,
              object: 'model',
              created: nowSec,
              owned_by: p.name,
              literoute: { is_free: m.isFree, pricing_known: m.pricingKnown },
            });
          }
        }
      }

      return res.json({ object: 'list', data: items });
    };
  }

  _resolveCallContext({ cand, key, config, prov }) {
    const baseUrl = validateProviderUrl(prov.baseUrl);
    // API key can be defined at every level (all optional). Precedence, most
    // specific first: host-scoped key > strategy-level key > model-level key >
    // api-pool key > provider primary key.
    let apiKeyOverride = cand.apiKeyOverride;
    const modelRecord = (config.staticModels || []).find(
      (m) => String(m.modelId || '').toLowerCase() === String(cand.modelId || '').toLowerCase()
    );
    if (modelRecord?.apiKey) apiKeyOverride = modelRecord.apiKey;
    if (key?.strategy?.apiKey) apiKeyOverride = key.strategy.apiKey;
    const pinnedHosts = Array.isArray(cand.hostRouting?.hosts) ? cand.hostRouting.hosts : [];
    const hostKeys = cand.hostRouting?.hostKeys || {};
    if (pinnedHosts.length > 0) {
      const hostKey = hostKeys[pinnedHosts[0]];
      if (hostKey) apiKeyOverride = hostKey;
    }
    let safeDefaults = {};
    try {
      safeDefaults = normalizeDefaultParams(prov.defaultParams);
    } catch {
      safeDefaults = {};
    }
    return {
      baseUrl,
      headers: buildProviderHeaders(prov, config.settings?.publicUrl || '', apiKeyOverride),
      isAnthropic: resolveEffectiveAuthType(prov) === 'anthropic',
      safeDefaults,
    };
  }

  _buildUpstreamRequest({ prov, cand, body, endpointType, baseUrl, isAnthropic, safeDefaults }) {
    let targetUrl;
    let upstreamBody;
    if (isAnthropic && endpointType === 'chat') {
      targetUrl = `${baseUrl}/messages`;
      upstreamBody = { ...safeDefaults, ...toAnthropicBody(body, cand.modelId), model: cand.modelId };
    } else if (endpointType === 'completions') {
      targetUrl = `${baseUrl}/completions`;
      upstreamBody = { ...safeDefaults, ...body, model: cand.modelId };
    } else {
      targetUrl = `${baseUrl}/chat/completions`;
      upstreamBody = { ...safeDefaults, ...body, model: cand.modelId };
    }

    if (endpointType !== 'completions' && !isAnthropic && providerSupportsHostRouting(prov)) {
      const hostRouterObj = buildOpenRouterProviderObject(cand.hostRouting);
      if (hostRouterObj) {
        const baseProvObj =
          upstreamBody.provider && typeof upstreamBody.provider === 'object' ? upstreamBody.provider : {};
        upstreamBody.provider = { ...baseProvObj, ...hostRouterObj };
      }
    }
    return { targetUrl, upstreamBody };
  }

  _failureResult({
    status,
    httpStatus,
    code,
    reason,
    started,
    upstreamBody,
    targetUrl,
    requestId,
    retryAfterHeader = '',
    needsReauth = false,
    isTimeout = false,
    isNetworkError = false,
    isStreamError = false,
    errorBody = '',
  }) {
    return {
      outcome: 'failure',
      status,
      httpStatus,
      code,
      needsReauth,
      isTimeout,
      isNetworkError,
      isStreamError,
      retryAfterHeader,
      latencyMs: Date.now() - started,
      reason,
      errorBody,
      upstreamBody,
      targetUrl,
      requestId,
    };
  }

  async _httpFailureResult({ upstreamRes, prov, started, upstreamBody, targetUrl, requestId }) {
    const errRaw = await upstreamRes.text().catch(() => '');
    const formatted = formatProviderHttpError(upstreamRes.status, errRaw, prov);
    return this._failureResult({
      status: upstreamRes.status >= 500 ? 502 : upstreamRes.status,
      httpStatus: upstreamRes.status,
      code: formatted.code || `http_${upstreamRes.status}`,
      needsReauth: formatted.needsReauth,
      isTimeout: upstreamRes.status === 408,
      retryAfterHeader: upstreamRes.headers?.get?.('retry-after') || '',
      reason: sanitizeErrorMessage(formatted.message),
      errorBody: errRaw.slice(0, 1000),
      started,
      upstreamBody,
      targetUrl,
      requestId,
    });
  }

  _networkFailureResult({ err, timeoutMs, started, upstreamBody, targetUrl, requestId }) {
    const isTimeout = err?.name === 'AbortError';
    const cause = describeUpstreamFailure(err);
    return this._failureResult({
      status: 502,
      httpStatus: 0,
      code: isTimeout ? 'timeout' : 'network_error',
      isTimeout,
      isNetworkError: true,
      reason: sanitizeErrorMessage(
        isTimeout
          ? `Timeout ارتباط با provider (${timeoutMs}ms)`
          : `${err?.message || 'خطای شبکه'}${cause ? ` (${cause})` : ''}`
      ),
      started,
      upstreamBody,
      targetUrl,
      requestId,
    });
  }

  _streamHeaders({ prov, cand, callCtx, totalAttempts }) {
    return {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-LiteRoute-Provider': String(prov.name || '').replace(/[^\x20-\x7E]/g, '_'),
      'X-LiteRoute-Api': String(cand.apiId || 'primary').replace(/[^\x20-\x7E]/g, '_'),
      'X-LiteRoute-Model': String(cand.modelId || '').replace(/[^\x20-\x7E]/g, '_'),
      'X-LiteRoute-Attempts': String(totalAttempts),
      ...(callCtx?.strategyName || callCtx?.strategyId
        ? { 'x-literoute-strategy': String(callCtx.strategyName || callCtx.strategyId).replace(/[^\x20-\x7E]/g, '_') }
        : {}),
      ...(callCtx?.fallbackFrom ? { 'x-literoute-fallback-from': String(callCtx.fallbackFrom).replace(/[^\x20-\x7E]/g, '_') } : {}),
    };
  }

  /**
   * Translates the upstream SSE stream to what the client expects. Anthropic
   * events are rewritten into OpenAI chunks; OpenAI-shaped bytes pass through
   * and are only sniffed for text/usage accounting.
   */
  _createSseTranslator({ res, isAnthropic, cand, requestId }) {
    const decoder = new TextDecoder();
    let collectedText = '';
    let usageFromStream = null;
    let lineBuffer = '';

    // SSE lines can be split across network chunk boundaries; buffer the
    // tail so no Anthropic delta event is ever silently dropped.
    const push = (chunkBytes, isFinal = false) => {
      const text = lineBuffer + decoder.decode(chunkBytes, { stream: !isFinal });
      const lines = text.split('\n');
      lineBuffer = isFinal ? '' : lines.pop() || '';
      if (isAnthropic) {
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const ev = JSON.parse(jsonStr);
            if (ev.type === 'content_block_delta' && ev.delta?.text) {
              collectedText += ev.delta.text;
              const oaiChunk = {
                id: requestId,
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: cand.modelId,
                choices: [{ index: 0, delta: { content: ev.delta.text }, finish_reason: null }],
              };
              res.write(`data: ${JSON.stringify(oaiChunk)}\n\n`);
            } else if (ev.type === 'message_stop') {
              const endChunk = {
                id: requestId,
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: cand.modelId,
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              };
              res.write(`data: ${JSON.stringify(endChunk)}\n\n`);
              res.write('data: [DONE]\n\n');
            }
          } catch {
            // ignore malformed event line
          }
        }
      } else {
        res.write(chunkBytes);
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload);
            const deltaContent = parsed.choices?.[0]?.delta?.content || parsed.choices?.[0]?.text || '';
            if (deltaContent) collectedText += deltaContent;
            if (parsed.usage) usageFromStream = parsed.usage;
          } catch {
            // partial JSON across chunk boundary is ok for estimation
          }
        }
      }
    };

    return {
      push,
      flushTail: () => {
        if (lineBuffer) push(new Uint8Array(), true);
      },
      get text() {
        return collectedText;
      },
      get usage() {
        return usageFromStream;
      },
    };
  }

  async _streamToClient({
    upstreamRes,
    res,
    cand,
    prov,
    key,
    config,
    body,
    callCtx,
    totalAttempts,
    isAnthropic,
    requestId,
    started,
    timeoutTimer,
    upstreamBody,
    targetUrl,
  }) {
    const reader = upstreamRes.body?.getReader();
    if (!reader) {
      clearTimeout(timeoutTimer);
      return this._failureResult({
        status: 502,
        httpStatus: 0,
        code: 'stream_unreadable',
        isStreamError: true,
        reason: 'پاسخ استریم از provider قابل خواندن نیست.',
        started,
        upstreamBody,
        targetUrl,
        requestId,
      });
    }

    let firstChunk;
    try {
      firstChunk = await reader.read();
    } catch (readErr) {
      clearTimeout(timeoutTimer);
      return this._failureResult({
        status: 502,
        httpStatus: 0,
        code: 'stream_pre_byte_error',
        isTimeout: readErr?.name === 'AbortError',
        isNetworkError: true,
        isStreamError: true,
        reason: sanitizeErrorMessage(readErr?.message || 'خطا پیش از دریافت اولین بایت استریم'),
        started,
        upstreamBody,
        targetUrl,
        requestId,
      });
    }

    if (firstChunk.done || !firstChunk.value || firstChunk.value.byteLength === 0) {
      clearTimeout(timeoutTimer);
      return this._failureResult({
        status: 502,
        httpStatus: 0,
        code: 'empty_stream',
        isStreamError: true,
        reason: 'استریم خالی پیش از اولین بایت بسته شد.',
        started,
        upstreamBody,
        targetUrl,
        requestId,
      });
    }

    // First byte received! Point of no return — commit headers and stream to client.
    res.writeHead(200, this._streamHeaders({ prov, cand, callCtx, totalAttempts }));

    const sse = this._createSseTranslator({ res, isAnthropic, cand, requestId });
    let streamErrored = false;
    try {
      sse.push(firstChunk.value);
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          sse.push(value);
        }
      }
      sse.flushTail();
    } catch (midErr) {
      streamErrored = true;
      const errMsg = sanitizeErrorMessage(midErr?.message || 'قطع ناگهانی استریم از سمت provider');
      res.write(`data: ${JSON.stringify({ error: { message: errMsg, code: 'stream_interrupted' } })}\n\n`);
      res.write('data: [DONE]\n\n');
    } finally {
      clearTimeout(timeoutTimer);
      res.end();
    }

    const latencyMs = Date.now() - started;
    const streamUsage = sse.usage;
    const promptTokens = streamUsage?.prompt_tokens ?? estimateTokensApprox(JSON.stringify(body.messages || body.prompt || ''));
    const completionTokens = streamUsage?.completion_tokens ?? estimateTokensApprox(sse.text);
    const { costUsd, costEstimated } = estimateCost(cand, promptTokens, completionTokens);

    if (streamErrored) {
      this.circuitBreaker.recordFailure(prov.id, prov.name, 'قطع استریم حین ارسال');
      this.usage.record({
        requestId,
        keyId: key.id,
        keyName: key.name,
        providerId: prov.id,
        providerName: prov.name,
        apiId: cand.apiId || 'primary',
        apiLabel: cand.apiLabel || 'کلید اصلی',
        model: cand.modelId,
        promptTokens,
        completionTokens,
        costUsd,
        costEstimated: true,
        latencyMs,
        status: 'error',
        errorCode: 'stream_interrupted',
        strategy: key.strategy.type,
        ...this._callAxisFields(callCtx, cand),
      });
    } else {
      this._recordCallSuccess({
        requestId,
        cand,
        prov,
        key,
        callCtx,
        totalAttempts,
        latencyMs,
        promptTokens,
        completionTokens,
        costUsd,
        costEstimated,
        usageKnown: Boolean(streamUsage),
        usage: streamUsage || { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
        targetUrl,
        upstreamBody,
        responsePayload: { stream: true, content: sse.text },
        verb: 'استریم',
      });
    }

    this._checkBudgets(key, config);
    return { outcome: 'streamed' };
  }

  async _completeNonStreaming({
    upstreamRes,
    cand,
    prov,
    key,
    config,
    body,
    callCtx,
    totalAttempts,
    isAnthropic,
    endpointType,
    requestId,
    started,
    timeoutTimer,
    upstreamBody,
    targetUrl,
  }) {
    const rawJson = await upstreamRes.json();
    clearTimeout(timeoutTimer);
    const data = isAnthropic && endpointType === 'chat' ? fromAnthropicResponse(rawJson, cand.modelId) : rawJson;
    const latencyMs = Date.now() - started;

    const promptTokens = data.usage?.prompt_tokens ?? estimateTokensApprox(JSON.stringify(body.messages || body.prompt || ''));
    const completionTokens = data.usage?.completion_tokens ?? estimateTokensApprox(
      data.choices?.[0]?.message?.content || data.choices?.[0]?.text || ''
    );
    const { costUsd, costEstimated } = estimateCost(cand, promptTokens, completionTokens);

    this._recordCallSuccess({
      requestId,
      cand,
      prov,
      key,
      callCtx,
      totalAttempts,
      latencyMs,
      promptTokens,
      completionTokens,
      totalTokens: data.usage?.total_tokens ?? promptTokens + completionTokens,
      costUsd,
      costEstimated,
      usageKnown: Boolean(data.usage),
      usage: data.usage || { prompt_tokens: promptTokens, completion_tokens: completionTokens },
      targetUrl,
      upstreamBody,
      responsePayload: {
        content: data.choices?.[0]?.message?.content || data.choices?.[0]?.text || '',
        finish_reason: data.choices?.[0]?.finish_reason || null,
      },
      verb: 'پاسخ',
    });

    this._checkBudgets(key, config);

    return {
      outcome: 'success',
      status: 200,
      data,
      meta: {
        provider: prov.name,
        apiId: cand.apiId || 'primary',
        apiLabel: cand.apiLabel || 'کلید اصلی',
        model: cand.modelId,
        latencyMs,
        costUsd,
        attempts: totalAttempts,
      },
    };
  }

  _recordCallSuccess({
    requestId,
    cand,
    prov,
    key,
    callCtx,
    totalAttempts,
    latencyMs,
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
    costEstimated,
    usageKnown,
    usage,
    targetUrl,
    upstreamBody,
    responsePayload,
    verb,
  }) {
    this.circuitBreaker.recordSuccess(prov.id, prov.name);
    if ((prov.apiPool?.length || 0) > 0 && cand.apiId) {
      this.circuitBreaker.recordSuccess(`${prov.id}:${cand.apiId}`, `${prov.name}:${cand.apiLabel || cand.apiId}`);
    }
    this.usage.record({
      requestId,
      keyId: key.id,
      keyName: key.name,
      providerId: prov.id,
      providerName: prov.name,
      apiId: cand.apiId || 'primary',
      apiLabel: cand.apiLabel || 'کلید اصلی',
      model: cand.modelId,
      promptTokens,
      completionTokens,
      ...(totalTokens !== undefined ? { totalTokens } : {}),
      costUsd,
      costEstimated: usageKnown ? costEstimated : true,
      latencyMs,
      status: 'success',
      strategy: key.strategy.type,
      ...this._callAxisFields(callCtx, cand),
    });

    this.monitor.emit({
      type: 'request_success',
      level: 'success',
      provider: prov.name,
      apiLabel: cand.apiLabel || 'کلید اصلی',
      model: cand.modelId,
      keyName: key.name,
      latencyMs,
      message: `${verb} موفق از ${prov.name}${cand.apiId && cand.apiId !== 'primary' ? ` [${cand.apiLabel}]` : ''}/${cand.modelId} (${latencyMs}ms${totalAttempts > 1 ? ` · تلاش ${totalAttempts}` : ''})`,
    });
    this.monitor.emitAiTrace?.({
      source: 'proxy',
      provider: prov.name,
      apiId: cand.apiId || 'primary',
      apiLabel: cand.apiLabel || 'کلید اصلی',
      model: cand.modelId,
      keyName: key.name,
      endpoint: targetUrl,
      attempt: totalAttempts,
      status: 200,
      ok: true,
      latencyMs,
      usage,
      requestPayload: upstreamBody,
      responsePayload,
    });
  }

  async _executeCandidateOnce({ cand, totalAttempts, key, config, body, endpointType, res, timeoutMs, callCtx = null }) {
    const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
    const isStream = Boolean(body.stream);
    const prov = cand.provider;
    const started = Date.now();
    const { baseUrl, headers, isAnthropic, safeDefaults } = this._resolveCallContext({ cand, key, config, prov });
    const { targetUrl, upstreamBody } = this._buildUpstreamRequest({
      prov,
      cand,
      body,
      endpointType,
      baseUrl,
      isAnthropic,
      safeDefaults,
    });

    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

    const shared = {
      cand,
      prov,
      key,
      config,
      body,
      callCtx,
      totalAttempts,
      isAnthropic,
      endpointType,
      requestId,
      started,
      timeoutTimer,
      upstreamBody,
      targetUrl,
    };

    try {
      const upstreamRes = await upstreamFetch(
        targetUrl,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(upstreamBody),
          signal: controller.signal,
        },
        { provider: prov, settings: config.settings }
      );

      if (!upstreamRes.ok) {
        clearTimeout(timeoutTimer);
        return await this._httpFailureResult({ upstreamRes, prov, started, upstreamBody, targetUrl, requestId });
      }

      // STREAMING MODE: fallback/retry ONLY before first byte is sent to client
      if (isStream && res) {
        return await this._streamToClient({ ...shared, upstreamRes, res });
      }

      return await this._completeNonStreaming({ ...shared, upstreamRes });
    } catch (err) {
      clearTimeout(timeoutTimer);
      return this._networkFailureResult({ err, timeoutMs, started, upstreamBody, targetUrl, requestId });
    }
  }

  _callAxisFields(callCtx, cand) {
    const ctx = callCtx || {};
    const host = cand?.hostRouting?.hosts?.length ? String(cand.hostRouting.hosts[0]) : String(cand?.provider?.name || '');
    return {
      machine: ctx.machine || null,
      consumer: ctx.consumer || null,
      clientIp: ctx.clientIp || null,
      strategyId: ctx.strategyId || null,
      strategyName: ctx.strategyName || null,
      fallbackFrom: ctx.fallbackFrom || null,
      host: host || null,
    };
  }

  _recordCandidateTerminalFailure(cand, res, key, totalAttempts, callCtx = null) {
    const prov = cand.provider;
    const hasApiPool = Array.isArray(prov.apiPool) && prov.apiPool.length > 0;
    const isApiKeyLevelError = res.httpStatus === 401 || res.httpStatus === 403 || res.httpStatus === 429;
    if (hasApiPool && isApiKeyLevelError) {
      this.circuitBreaker.recordFailure(
        `${prov.id}:${cand.apiId || 'primary'}`,
        `${prov.name}:${cand.apiLabel || cand.apiId || 'کلید اصلی'}`,
        res.reason
      );
    } else if (!isContextOverflowFailure(res)) {
      // An oversized prompt is a property of the request, not of the provider's
      // health, so it must not push the circuit toward opening.
      this.circuitBreaker.recordFailure(prov.id, prov.name, res.reason);
    }
    this.usage.record({
      requestId: res.requestId,
      keyId: key.id,
      keyName: key.name,
      providerId: prov.id,
      providerName: prov.name,
      apiId: cand.apiId || 'primary',
      apiLabel: cand.apiLabel || 'کلید اصلی',
      model: cand.modelId,
      latencyMs: res.latencyMs,
      status: 'error',
      errorCode: res.code || 'upstream_error',
      strategy: key.strategy.type,
      ...this._callAxisFields(callCtx, cand),
    });
    this.monitor.emit({
      type: 'request_failed',
      level: 'error',
      provider: prov.name,
      apiLabel: cand.apiLabel || 'کلید اصلی',
      model: cand.modelId,
      keyName: key.name,
      latencyMs: res.latencyMs,
      message: `خطا از ${prov.name}${cand.apiId && cand.apiId !== 'primary' ? ` [${cand.apiLabel}]` : ''}/${cand.modelId}: ${res.reason}`,
    });
    this.monitor.emitAiTrace?.({
      source: 'proxy',
      provider: prov.name,
      apiId: cand.apiId || 'primary',
      apiLabel: cand.apiLabel || 'کلید اصلی',
      model: cand.modelId,
      keyName: key.name,
      endpoint: res.targetUrl,
      attempt: totalAttempts,
      status: res.httpStatus || 0,
      ok: false,
      latencyMs: res.latencyMs,
      requestPayload: res.upstreamBody,
      responsePayload: res.errorBody ? { errorBody: res.errorBody } : null,
      error: res.reason,
    });
  }

  _contextFloorBlocks(cand, floor) {
    if (!(floor > 0)) return false;
    const window = contextWindowOf(cand);
    return window !== null && window <= floor;
  }

  _raiseContextFloor(cand, outcome, key, floor) {
    if (!isContextOverflowFailure(outcome)) return floor;
    const window = contextWindowOf(cand) || 0;
    if (window <= floor) return floor;
    this.monitor.emit({
      type: 'context_escalated',
      level: 'warning',
      provider: cand.provider?.name,
      model: cand.modelId,
      keyName: key.name,
      message: `پنجرهٔ کانتکست ${cand.modelId} (${formatTokenCount(window)} توکن) برای این درخواست کافی نبود؛ ادامه فقط با مدل‌های با context بزرگ‌تر.`,
    });
    return window;
  }

  /**
   * Big prompts must not be burned on models that cannot hold them. Candidates
   * whose declared window is too small are dropped; when the whole strategy is
   * too small the admin-configured fallback chain is walked for a strategy
   * declaring a fitting window (candidate selection only — budgets, limits and
   * usage records keep the original strategy). If nothing declares enough room
   * the request fails fast with the numbers needed to act on it.
   */
  _planContextRouting({ key, config, body, selection, callCtx, usageStats, remainingBudgetUsd }) {
    const required = requiredContextTokens(body);
    if (required <= 0 || selection.candidates.length === 0) {
      return { candidates: selection.candidates, error: null };
    }

    const fitting = selection.candidates.filter((c) => fitsContext(c, required));
    if (fitting.length === selection.candidates.length) {
      return { candidates: fitting, error: null };
    }
    if (fitting.length > 0) {
      this.monitor.emit({
        type: 'context_rerouted',
        level: 'warning',
        keyName: key.name,
        message: `حجم درخواست ≈${formatTokenCount(required)} توکن؛ ${selection.candidates.length - fitting.length} مدل با context کوچک‌تر کنار گذاشته شد و ادامه با ${fitting.map((c) => c.fullId).slice(0, 3).join('، ')} انجام می‌شود.`,
      });
      return { candidates: fitting, error: null };
    }

    const currentName = String(callCtx?.strategyName || key.strategy?.name || '').trim();
    const escalated = this._selectLargerContextFallback({
      key,
      config,
      body,
      required,
      callCtx,
      usageStats,
      remainingBudgetUsd,
    });
    if (escalated) {
      this.monitor.emit({
        type: 'context_rerouted',
        level: 'warning',
        keyName: key.name,
        model: escalated.candidates[0]?.modelId,
        message: `هیچ مدلِ استراتژی «${currentName}» پنجرهٔ ${formatTokenCount(required)} توکنی را نداشت؛ مدل‌ها از استراتژی جایگزین «${escalated.strategyName}» انتخاب شدند.`,
      });
      return { candidates: escalated.candidates, error: null };
    }

    const largest = largestContextWindow(selection.candidates);
    return {
      candidates: [],
      error: {
        status: 400,
        code: 'context_too_large',
        message: `این درخواست حدود ${formatTokenCount(required)} توکن است و بزرگ‌ترین پنجرهٔ کانتکست در دسترس این کلید ${formatTokenCount(largest)} توکن است. یک مدل با context بزرگ‌تر به استراتژی «${currentName}» اضافه کنید یا ورودی را کوتاه‌تر کنید.`,
      },
    };
  }

  _selectLargerContextFallback({ key, config, body, required, callCtx, usageStats, remainingBudgetUsd }) {
    const strategies = Array.isArray(config.strategies) ? config.strategies : [];
    const byId = new Map(strategies.map((s) => [s.id, s]));
    const visited = new Set([String(callCtx?.strategyId || key.strategyId || '').trim()]);
    let current = byId.get(String(key.strategyId || '').trim()) || null;

    for (let depth = 0; depth < MAX_CONTEXT_ESCALATION_DEPTH && current; depth++) {
      const nextId = String(current.fallbackStrategyId || '').trim();
      if (!nextId || visited.has(nextId)) return null;
      visited.add(nextId);
      const next = byId.get(nextId);
      if (!next) return null;
      current = next;

      const alt = selectCandidates({
        key: { ...key, strategy: normalizeStrategyInput(next.strategy || {}) },
        clientModel: body.model,
        providers: config.providers,
        modelRecords: config.staticModels || [],
        usageStats,
        circuitBreaker: this.circuitBreaker,
        remainingBudgetUsd,
        roundRobinCounters: this.roundRobinCounters,
      });
      // Only a declared window proves that escalating actually helps.
      const fitting = (alt.candidates || []).filter((c) => contextWindowOf(c) !== null && fitsContext(c, required));
      if (fitting.length > 0) {
        return { candidates: fitting, strategyName: String(next.name || next.id), strategyId: next.id };
      }
    }
    return null;
  }

  async executeCompletion({ key, config, body, endpointType = 'chat', res = null, callCtx = null }) {
    const rpmCheck = this._checkRpm(key);
    if (!rpmCheck.ok) {
      this.monitor.emit({
        type: 'rate_limited',
        level: 'warning',
        keyName: key.name,
        message: rpmCheck.message,
      });
      return { status: 429, error: { code: 'rate_limit_exceeded', message: rpmCheck.message } };
    }

    const budgetCheck = this._checkBudgets(key, config);
    if (!budgetCheck.ok) {
      this.monitor.emit({
        type: 'budget_exceeded',
        level: 'error',
        keyName: key.name,
        message: budgetCheck.message,
      });
      return { status: budgetCheck.status, error: { code: budgetCheck.code, message: budgetCheck.message } };
    }

    const usageStats = this.usage.getModelQualityStats();
    const selection = selectCandidates({
      key,
      clientModel: body.model,
      providers: config.providers,
      modelRecords: config.staticModels || [],
      usageStats,
      circuitBreaker: this.circuitBreaker,
      remainingBudgetUsd: budgetCheck.remainingBudgetUsd,
      roundRobinCounters: this.roundRobinCounters,
    });

    for (const sk of selection.skipped) {
      this.monitor.emit({
        type: 'provider_skipped',
        level: 'warning',
        provider: sk.candidate.provider.name,
        model: sk.candidate.modelId,
        keyName: key.name,
        message: `مدار ${sk.candidate.provider.name} باز است و درخواست رد شد (${sk.remainingSec} ثانیه تا تلاش مجدد).`,
      });
    }

    if (selection.error) {
      return { status: selection.error.status || 400, error: selection.error };
    }

    if (selection.candidates.length === 0) {
      const openInfo = selection.skipped[0];
      const msg = openInfo
        ? `این provider (${openInfo.candidate.provider.name}) مدارش باز است؛ ${openInfo.remainingSec} ثانیه دیگر تلاش کنید.`
        : 'هیچ مدل یا provider سالمی برای پاسخ‌گویی به این کلید مجازی در دسترس نیست.';
      return { status: 503, error: { code: 'no_healthy_provider', message: msg } };
    }

    let retryPolicy;
    try {
      retryPolicy = normalizeRetryPolicy(config.settings?.retryPolicy || {}, DEFAULT_RETRY_POLICY);
    } catch {
      retryPolicy = { ...DEFAULT_RETRY_POLICY };
    }
    const maxRetries = retryPolicy.enabled ? retryPolicy.maxRetries : 0;
    const timeoutMs = retryPolicy.requestTimeoutMs || 45000;

    const routing = this._planContextRouting({
      key,
      config,
      body,
      selection,
      callCtx,
      usageStats,
      remainingBudgetUsd: budgetCheck.remainingBudgetUsd,
    });
    if (routing.error) {
      this.monitor.emit({ type: 'context_too_large', level: 'error', keyName: key.name, message: routing.error.message });
      return { status: routing.error.status, error: routing.error };
    }
    const candidates = routing.candidates;

    let lastError = null;
    let totalAttempts = 0;
    // Raised whenever an upstream refuses the prompt for lack of context, so
    // models with a smaller window are not offered the same request again.
    let minContextFloor = 0;

    if (retryPolicy.retryBeforeFallback || candidates.length <= 1) {
      const noRotateSameProvider = new Set();
      for (let idx = 0; idx < candidates.length; idx++) {
        const cand = candidates[idx];
        const prov = cand.provider;
        if (noRotateSameProvider.has(prov.id)) continue;
        if (this._contextFloorBlocks(cand, minContextFloor)) continue;
        if (!this._consumeApiRpmIfAllowed(cand)) {
          lastError = {
            status: 429,
            code: 'api_rpm_exceeded',
            needsReauth: false,
            message: `سقف درخواست دقیقه‌ای برای API «${cand.apiLabel || cand.apiId}» پر شده است.`,
          };
          continue;
        }

        for (let r = 0; r <= maxRetries; r++) {
          totalAttempts += 1;
          this.monitor.emit({
            type: 'request_selected',
            level: 'info',
            provider: prov.name,
            apiLabel: cand.apiLabel || 'کلید اصلی',
            model: cand.modelId,
            keyName: key.name,
            message: `انتخاب ${prov.name}${cand.apiId && cand.apiId !== 'primary' ? ` [${cand.apiLabel}]` : ''}/${cand.modelId} (استراتژی: ${key.strategy.type}${idx > 0 ? ' · fallback' : ''}${r > 0 ? ` · تلاش مجدد ${r}/${maxRetries}` : ''})`,
          });

          const outcome = await this._executeCandidateOnce({
            cand,
            totalAttempts,
            key,
            config,
            body,
            endpointType,
            res,
            timeoutMs,
            callCtx,
          });

          if (outcome.outcome === 'streamed') {
            return { streamed: true };
          }
          if (outcome.outcome === 'success') {
            return { status: outcome.status, data: outcome.data, meta: outcome.meta };
          }

          const canRetry = r < maxRetries && isRetryableFailure(outcome, retryPolicy);
          if (canRetry) {
            const delayMs = computeRetryDelayMs(r, retryPolicy, outcome.retryAfterHeader);
            this.monitor.emit({
              type: 'request_retried',
              level: 'warning',
              provider: prov.name,
              model: cand.modelId,
              keyName: key.name,
              latencyMs: outcome.latencyMs,
              message: `تلاش مجدد (${r + 1}/${maxRetries}) برای ${prov.name}/${cand.modelId} پس از ${delayMs}ms: ${outcome.reason}`,
            });
            this.monitor.emitAiTrace?.({
              source: 'proxy',
              provider: prov.name,
              model: cand.modelId,
              keyName: key.name,
              endpoint: outcome.targetUrl,
              attempt: totalAttempts,
              status: outcome.httpStatus || 0,
              ok: false,
              latencyMs: outcome.latencyMs,
              requestPayload: outcome.upstreamBody,
              responsePayload: outcome.errorBody ? { errorBody: outcome.errorBody } : null,
              error: `${outcome.reason} (در حال تلاش مجدد...)`,
            });
            await sleep(delayMs);
            continue;
          }

          this._recordCandidateTerminalFailure(cand, outcome, key, totalAttempts, callCtx);
          minContextFloor = this._raiseContextFloor(cand, outcome, key, minContextFloor);
          if (
            (outcome.httpStatus === 429 && prov.providerStrategy?.rotateOn429 === false) ||
            ((outcome.httpStatus === 401 || outcome.httpStatus === 403) && prov.providerStrategy?.rotateOnAuthError === false)
          ) {
            noRotateSameProvider.add(prov.id);
          }
          lastError = {
            status: outcome.status,
            code: outcome.code,
            needsReauth: outcome.needsReauth,
            message: outcome.reason,
          };
          break;
        }
      }
    } else {
      // Try all fallback candidates first, then retry transient failures across passes
      const blockedIdx = new Set();
      const noRotateSameProvider = new Set();
      const lastAttemptByIdx = new Map();

      for (let pass = 0; pass <= maxRetries; pass++) {
        if (pass > 0) {
          if (blockedIdx.size >= candidates.length) break;
          const delayMs = computeRetryDelayMs(pass - 1, retryPolicy);
          await sleep(delayMs);
        }

        for (let idx = 0; idx < candidates.length; idx++) {
          if (blockedIdx.has(idx)) continue;
          const cand = candidates[idx];
          const prov = cand.provider;
          if (noRotateSameProvider.has(prov.id)) {
            blockedIdx.add(idx);
            continue;
          }
          if (this._contextFloorBlocks(cand, minContextFloor)) {
            blockedIdx.add(idx);
            continue;
          }
          if (!this._consumeApiRpmIfAllowed(cand)) {
            lastError = {
              status: 429,
              code: 'api_rpm_exceeded',
              needsReauth: false,
              message: `سقف درخواست دقیقه‌ای برای API «${cand.apiLabel || cand.apiId}» پر شده است.`,
            };
            continue;
          }
          totalAttempts += 1;

          this.monitor.emit({
            type: 'request_selected',
            level: 'info',
            provider: prov.name,
            apiLabel: cand.apiLabel || 'کلید اصلی',
            model: cand.modelId,
            keyName: key.name,
            message: `انتخاب ${prov.name}${cand.apiId && cand.apiId !== 'primary' ? ` [${cand.apiLabel}]` : ''}/${cand.modelId} (استراتژی: ${key.strategy.type}${idx > 0 ? ' · fallback' : ''}${pass > 0 ? ` · دور مجدد ${pass}/${maxRetries}` : ''})`,
          });

          const outcome = await this._executeCandidateOnce({
            cand,
            totalAttempts,
            key,
            config,
            body,
            endpointType,
            res,
            timeoutMs,
            callCtx,
          });

          if (outcome.outcome === 'streamed') {
            return { streamed: true };
          }
          if (outcome.outcome === 'success') {
            return { status: outcome.status, data: outcome.data, meta: outcome.meta };
          }

          const canRetry = pass < maxRetries && isRetryableFailure(outcome, retryPolicy);
          lastAttemptByIdx.set(idx, { cand, outcome, totalAttempts });
          if (canRetry) {
            this.monitor.emit({
              type: 'request_retried',
              level: 'warning',
              provider: prov.name,
              apiLabel: cand.apiLabel || 'کلید اصلی',
              model: cand.modelId,
              keyName: key.name,
              latencyMs: outcome.latencyMs,
              message: `خطای موقت از ${prov.name}/${cand.modelId}؛ انتقال به کاندید بعدی و برنامه‌ریزی تلاش مجدد (${pass + 1}/${maxRetries}): ${outcome.reason}`,
            });
          } else {
            blockedIdx.add(idx);
            minContextFloor = this._raiseContextFloor(cand, outcome, key, minContextFloor);
            if (
              (outcome.httpStatus === 429 && prov.providerStrategy?.rotateOn429 === false) ||
              ((outcome.httpStatus === 401 || outcome.httpStatus === 403) && prov.providerStrategy?.rotateOnAuthError === false)
            ) {
              noRotateSameProvider.add(prov.id);
            }
          }

          lastError = {
            status: outcome.status,
            code: outcome.code,
            needsReauth: outcome.needsReauth,
            message: outcome.reason,
          };
        }
      }

      for (const entry of lastAttemptByIdx.values()) {
        this._recordCandidateTerminalFailure(entry.cand, entry.outcome, key, entry.totalAttempts, callCtx);
      }
    }

    return {
      status: lastError?.status || 502,
      error: {
        code: lastError?.code || 'all_providers_failed',
        needsReauth: Boolean(lastError?.needsReauth),
        message: `همه‌ی مدل‌های کاندید با خطا مواجه شدند. آخرین خطا: ${lastError?.message || 'نامشخص'}`,
      },
    };
  }

  handleCompletions(endpointType = 'chat') {
    return async (req, res) => {
      const auth = this._authenticateVirtualKey(req);
      if (auth.error) {
        return res.status(auth.error.status).json({ error: auth.error });
      }
      const { key, config } = auth;
      const body = req.body && typeof req.body === 'object' ? req.body : {};

      const callCtx = {
        machine: String(req.headers['x-client-host'] || '').trim() || null,
        consumer: String(req.headers['x-consumer'] || '').trim() || key.customerName || null,
        clientIp: req.ip || null,
        strategyId: auth.strategyId || null,
        strategyName: auth.strategyName || null,
        fallbackFrom: auth.fallbackFrom || null,
      };

      const result = await this.executeCompletion({ key, config, body, endpointType, res, callCtx });
      if (result.streamed) return;
      if (result.error) {
        return res.status(result.status || 500).json({ error: result.error });
      }
      if (callCtx.strategyId || callCtx.strategyName) {
        res.setHeader('x-literoute-strategy', String(callCtx.strategyName || callCtx.strategyId).replace(/[^\x20-\x7E]/g, '_'));
      }
      if (callCtx.fallbackFrom) {
        res.setHeader('x-literoute-fallback-from', String(callCtx.fallbackFrom).replace(/[^\x20-\x7E]/g, '_'));
      }
      res.setHeader('X-LiteRoute-Provider', String(result.meta.provider || '').replace(/[^\x20-\x7E]/g, '_'));
      res.setHeader('X-LiteRoute-Api', String(result.meta.apiId || 'primary').replace(/[^\x20-\x7E]/g, '_'));
      res.setHeader('X-LiteRoute-Model', String(result.meta.model || '').replace(/[^\x20-\x7E]/g, '_'));
      res.setHeader('X-LiteRoute-Latency-Ms', String(result.meta.latencyMs));
      res.setHeader('X-LiteRoute-Attempts', String(result.meta.attempts || 1));
      return res.json(result.data);
    };
  }
}
