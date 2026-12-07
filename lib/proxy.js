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
import { selectCandidates } from './strategies.js';
import { resolveEffectiveStrategy } from './registry.js';
import { upstreamFetch, describeUpstreamFailure } from './upstream.js';
import {
  DEFAULT_RETRY_POLICY,
  computeRetryDelayMs,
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

function estimateTokensApprox(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 4));
}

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

  async _executeCandidateOnce({ cand, totalAttempts, key, config, body, endpointType, res, timeoutMs, callCtx = null }) {
    const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
    const isStream = Boolean(body.stream);
    const prov = cand.provider;
    const started = Date.now();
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
    const headers = buildProviderHeaders(prov, config.settings?.publicUrl || '', apiKeyOverride);
    const isAnthropic = resolveEffectiveAuthType(prov) === 'anthropic';
    let safeDefaults = {};
    try {
      safeDefaults = normalizeDefaultParams(prov.defaultParams);
    } catch {
      safeDefaults = {};
    }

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

    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const upstreamRes = await upstreamFetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(upstreamBody),
        signal: controller.signal,
      }, { provider: prov, settings: config.settings });

      if (!upstreamRes.ok) {
        clearTimeout(timeoutTimer);
        const errRaw = await upstreamRes.text().catch(() => '');
        const retryAfterHeader = upstreamRes.headers?.get?.('retry-after') || '';
        const formatted = formatProviderHttpError(upstreamRes.status, errRaw, prov);
        const reason = sanitizeErrorMessage(formatted.message);
        const latencyMs = Date.now() - started;
        return {
          outcome: 'failure',
          status: upstreamRes.status >= 500 ? 502 : upstreamRes.status,
          httpStatus: upstreamRes.status,
          code: formatted.code || `http_${upstreamRes.status}`,
          needsReauth: formatted.needsReauth,
          isTimeout: upstreamRes.status === 408,
          isNetworkError: false,
          isStreamError: false,
          retryAfterHeader,
          latencyMs,
          reason,
          errorBody: errRaw.slice(0, 1000),
          upstreamBody,
          targetUrl,
          requestId,
        };
      }

      // STREAMING MODE: fallback/retry ONLY before first byte is sent to client
      if (isStream && res) {
        const reader = upstreamRes.body?.getReader();
        if (!reader) {
          clearTimeout(timeoutTimer);
          return {
            outcome: 'failure',
            status: 502,
            httpStatus: 0,
            code: 'stream_unreadable',
            needsReauth: false,
            isTimeout: false,
            isNetworkError: false,
            isStreamError: true,
            retryAfterHeader: '',
            latencyMs: Date.now() - started,
            reason: 'پاسخ استریم از provider قابل خواندن نیست.',
            errorBody: '',
            upstreamBody,
            targetUrl,
            requestId,
          };
        }

        let firstChunk;
        try {
          firstChunk = await reader.read();
        } catch (readErr) {
          clearTimeout(timeoutTimer);
          return {
            outcome: 'failure',
            status: 502,
            httpStatus: 0,
            code: 'stream_pre_byte_error',
            needsReauth: false,
            isTimeout: readErr?.name === 'AbortError',
            isNetworkError: true,
            isStreamError: true,
            retryAfterHeader: '',
            latencyMs: Date.now() - started,
            reason: sanitizeErrorMessage(readErr?.message || 'خطا پیش از دریافت اولین بایت استریم'),
            errorBody: '',
            upstreamBody,
            targetUrl,
            requestId,
          };
        }

        if (firstChunk.done || !firstChunk.value || firstChunk.value.byteLength === 0) {
          clearTimeout(timeoutTimer);
          return {
            outcome: 'failure',
            status: 502,
            httpStatus: 0,
            code: 'empty_stream',
            needsReauth: false,
            isTimeout: false,
            isNetworkError: false,
            isStreamError: true,
            retryAfterHeader: '',
            latencyMs: Date.now() - started,
            reason: 'استریم خالی پیش از اولین بایت بسته شد.',
            errorBody: '',
            upstreamBody,
            targetUrl,
            requestId,
          };
        }

        // First byte received! Point of no return — commit headers and stream to client.
        res.writeHead(200, {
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
        });

        const decoder = new TextDecoder();
        let collectedText = '';
        let usageFromStream = null;
        let streamErrored = false;
        let lineBuffer = '';

        // SSE lines can be split across network chunk boundaries; buffer the
        // tail so no Anthropic delta event is ever silently dropped.
        const processSseChunk = (chunkBytes, isFinal = false) => {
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

        try {
          processSseChunk(firstChunk.value);
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              processSseChunk(value);
            }
          }
          if (lineBuffer) {
            processSseChunk(new Uint8Array(), true);
          }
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
        const promptEst = usageFromStream?.prompt_tokens ?? estimateTokensApprox(JSON.stringify(body.messages || body.prompt || ''));
        const compEst = usageFromStream?.completion_tokens ?? estimateTokensApprox(collectedText);
        const { costUsd, costEstimated } = estimateCost(cand, promptEst, compEst);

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
            promptTokens: promptEst,
            completionTokens: compEst,
            costUsd,
            costEstimated: true,
            latencyMs,
            status: 'error',
            errorCode: 'stream_interrupted',
            strategy: key.strategy.type,
            ...this._callAxisFields(callCtx, cand),
          });
        } else {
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
            promptTokens: promptEst,
            completionTokens: compEst,
            costUsd,
            costEstimated: usageFromStream ? costEstimated : true,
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
            message: `استریم موفق از ${prov.name}${cand.apiId && cand.apiId !== 'primary' ? ` [${cand.apiLabel}]` : ''}/${cand.modelId} (${latencyMs}ms${totalAttempts > 1 ? ` · تلاش ${totalAttempts}` : ''})`,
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
            usage: usageFromStream || { prompt_tokens: promptEst, completion_tokens: compEst, total_tokens: promptEst + compEst },
            requestPayload: upstreamBody,
            responsePayload: { stream: true, content: collectedText },
          });
        }

        this._checkBudgets(key, config);
        return { outcome: 'streamed' };
      }

      // NON-STREAMING MODE
      const rawJson = await upstreamRes.json();
      clearTimeout(timeoutTimer);
      const data = isAnthropic && endpointType === 'chat' ? fromAnthropicResponse(rawJson, cand.modelId) : rawJson;
      const latencyMs = Date.now() - started;

      const promptTokens = data.usage?.prompt_tokens ?? estimateTokensApprox(JSON.stringify(body.messages || body.prompt || ''));
      const completionTokens = data.usage?.completion_tokens ?? estimateTokensApprox(data.choices?.[0]?.message?.content || data.choices?.[0]?.text || '');
      const { costUsd, costEstimated } = estimateCost(cand, promptTokens, completionTokens);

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
        totalTokens: data.usage?.total_tokens ?? promptTokens + completionTokens,
        costUsd,
        costEstimated: data.usage ? costEstimated : true,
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
        message: `پاسخ موفق از ${prov.name}${cand.apiId && cand.apiId !== 'primary' ? ` [${cand.apiLabel}]` : ''}/${cand.modelId} (${latencyMs}ms${totalAttempts > 1 ? ` · تلاش ${totalAttempts}` : ''})`,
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
        usage: data.usage || { prompt_tokens: promptTokens, completion_tokens: completionTokens },
        requestPayload: upstreamBody,
        responsePayload: {
          content: data.choices?.[0]?.message?.content || data.choices?.[0]?.text || '',
          finish_reason: data.choices?.[0]?.finish_reason || null,
        },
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
    } catch (err) {
      clearTimeout(timeoutTimer);
      const latencyMs = Date.now() - started;
      const isTimeout = err?.name === 'AbortError';
      const cause = describeUpstreamFailure(err);
      const reason = sanitizeErrorMessage(
        isTimeout
          ? `Timeout ارتباط با provider (${timeoutMs}ms)`
          : `${err?.message || 'خطای شبکه'}${cause ? ` (${cause})` : ''}`
      );
      return {
        outcome: 'failure',
        status: 502,
        httpStatus: 0,
        code: isTimeout ? 'timeout' : 'network_error',
        needsReauth: false,
        isTimeout,
        isNetworkError: true,
        isStreamError: false,
        retryAfterHeader: '',
        latencyMs,
        reason,
        errorBody: '',
        upstreamBody,
        targetUrl,
        requestId,
      };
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
    } else {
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

    let lastError = null;
    let totalAttempts = 0;

    if (retryPolicy.retryBeforeFallback || selection.candidates.length <= 1) {
      const noRotateSameProvider = new Set();
      for (let idx = 0; idx < selection.candidates.length; idx++) {
        const cand = selection.candidates[idx];
        const prov = cand.provider;
        if (noRotateSameProvider.has(prov.id)) continue;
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
          if (blockedIdx.size >= selection.candidates.length) break;
          const delayMs = computeRetryDelayMs(pass - 1, retryPolicy);
          await sleep(delayMs);
        }

        for (let idx = 0; idx < selection.candidates.length; idx++) {
          if (blockedIdx.has(idx)) continue;
          const cand = selection.candidates[idx];
          const prov = cand.provider;
          if (noRotateSameProvider.has(prov.id)) {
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
