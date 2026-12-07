import express from 'express';

export function createMockProviderServer(options = {}) {
  const app = express();
  app.use(express.json());

  const state = {
    name: options.name || 'mock-provider',
    models: options.models || [
      { id: 'mock-free-1', free: true, pricing: { prompt: '0', completion: '0' } },
      { id: 'mock-free-2:free', pricing: { prompt: '0', completion: '0' } },
      { id: 'mock-cheap', pricing: { prompt: '0.0000001', completion: '0.0000002' } },
      { id: 'mock-pro', pricing: { prompt: '0.00001', completion: '0.00003' } },
      { id: 'm-json', free: true, pricing: { prompt: '0', completion: '0' } },
    ],
    failModels: new Set(options.failModels || []),
    rateLimitModels: new Set(options.rateLimitModels || []),
    unsupportedJsonSchemaModels: new Set(options.unsupportedJsonSchemaModels || []),
    failFirstN: { ...(options.failFirstN || {}) },
    delayFirstN: { ...(options.delayFirstN || {}) },
    failAll: Boolean(options.failAll),
    delayMs: Number(options.delayMs) || 0,
    badJsonOnce: Boolean(options.badJsonOnce),
    expectedKey: options.expectedKey || '',
    expectedKeys: Array.isArray(options.expectedKeys) ? new Set(options.expectedKeys) : null,
    invalidKeys: new Set(options.invalidKeys || []),
    rateLimitKeys: new Set(options.rateLimitKeys || []),
    modelEndpoints: options.modelEndpoints || {},
    // Real providers reject an oversized prompt instead of truncating it, so
    // tests can declare per-model windows: { 'model-id': 4096 }
    contextLimits: { ...(options.contextLimits || {}) },
    requestLog: [],
  };

  function extractSuppliedKey(req) {
    const authHeader = String(req.headers.authorization || '').trim();
    const xApiKey = String(req.headers['x-api-key'] || '').trim();
    const apiKeyHdr = String(req.headers['api-key'] || '').trim();
    return authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : xApiKey || apiKeyHdr || '';
  }

  function checkMockAuth(req) {
    const supplied = extractSuppliedKey(req);

    if (supplied === 'sk-invalid-401-test' || state.invalidKeys.has(supplied)) {
      return false;
    }
    if (state.expectedKeys && state.expectedKeys.size > 0) {
      return state.expectedKeys.has(supplied);
    }
    if (state.expectedKey && supplied !== state.expectedKey) {
      return false;
    }
    return true;
  }

  app.get('/v1/auth/key', (req, res) => {
    if (!checkMockAuth(req)) {
      return res.status(401).json({ error: { message: 'User not found.', code: 401 } });
    }
    return res.json({ data: { label: 'mock-valid-key', usage: 0 } });
  });

  app.get('/v1/models', (req, res) => {
    res.json({
      object: 'list',
      data: state.models.map((m) => ({
        id: m.id,
        object: 'model',
        owned_by: state.name,
        free: Boolean(m.free),
        pricing: m.pricing,
        ...(m.context_length ? { context_length: m.context_length } : {}),
        ...(m.architecture ? { architecture: m.architecture } : {}),
      })),
    });
  });

  const handleEndpoints = (req, res) => {
    const fullSlug = req.params.author ? `${req.params.author}/${req.params.slug}` : req.params.id;
    const endpoints = state.modelEndpoints[fullSlug] || (req.params.slug ? state.modelEndpoints[req.params.slug] : null) || null;
    if (!endpoints) {
      return res.status(404).json({ error: { message: `No endpoints found for ${fullSlug}` } });
    }
    return res.json({ data: { id: fullSlug, endpoints } });
  };

  app.get('/v1/models/:author/:slug/endpoints', handleEndpoints);
  app.get('/models/:author/:slug/endpoints', handleEndpoints);
  app.get('/api/v1/models/:author/:slug/endpoints', handleEndpoints);
  app.get('/v1/models/:id/endpoints', handleEndpoints);
  app.get('/models/:id/endpoints', handleEndpoints);
  app.get('/api/v1/models/:id/endpoints', handleEndpoints);

  app.post('/v1/chat/completions', async (req, res) => {
    const { model = 'mock-free-1', messages = [], stream = false } = req.body || {};
    const suppliedKey = extractSuppliedKey(req);
    state.requestLog.push({
      ts: Date.now(),
      model,
      stream,
      endpoint: 'chat',
      apiKeyUsed: suppliedKey,
      hostRouting: req.body?.provider || null,
      headers: { ...req.headers },
      body: { ...(req.body || {}) },
    });

    if (!checkMockAuth(req)) {
      return res.status(401).json({ error: { message: 'User not found.', code: 401 } });
    }

    const contextLimit = Number(state.contextLimits[model]) || 0;
    if (contextLimit > 0) {
      const approxTokens = Math.ceil(JSON.stringify(messages || []).length / 4) + Number(req.body?.max_tokens || 0);
      if (approxTokens > contextLimit) {
        return res.status(400).json({
          error: {
            message: `Please reduce your input; the input length and max_tokens exceed the model's context window of ${contextLimit}.`,
            type: 'invalid_request_error',
            code: 'context_length_exceeded',
          },
        });
      }
    }

    if (state.rateLimitKeys.has(suppliedKey)) {
      return res.status(429).json({ error: { message: 'Key rate limit exceeded', code: 429 } });
    }

    if (req.body?.response_format && state.unsupportedJsonSchemaModels.has(model)) {
      return res.status(400).json({ error: { message: 'response_format json_schema is not supported by this model' } });
    }

    const delayedRule = state.delayFirstN[model];
    if (delayedRule && delayedRule.count > 0) {
      delayedRule.count -= 1;
      await new Promise((r) => setTimeout(r, Number(delayedRule.delayMs) || 3000));
    } else if (state.delayMs > 0) {
      await new Promise((r) => setTimeout(r, state.delayMs));
    }

    if ((state.failFirstN[model] || 0) > 0) {
      state.failFirstN[model] -= 1;
      return res.status(503).json({ error: { message: `Transient network/503 error for ${model}` } });
    }

    if (state.rateLimitModels.has(model)) {
      return res.status(429).json({ error: { message: 'Provider returned error', code: 429 } });
    }

    if (state.failAll || state.failModels.has(model)) {
      return res.status(503).json({ error: { message: `Mock upstream error for ${model}` } });
    }

    // Special deterministic m-json handler for Config Assistant tests
    if (model === 'm-json') {
      const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
      const isRepairAttempt = messages.some((m) => String(m.content).includes('failed validation') || String(m.content).includes('invalid'));

      if ((state.badJsonOnce || lastUser.includes('تست اصلاح')) && !isRepairAttempt) {
        return res.json({
          id: 'chatcmpl-mjson-bad',
          object: 'chat.completion',
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: '{ "action": "create_key", "payload": { "name": "broken", "models": ["nonexistent/model-x"] } ' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
        });
      }

      if (messages.some((m) => m.role === 'user' && String(m.content).includes('مدل ناموجود'))) {
        return res.json({
          id: 'chatcmpl-mjson-invalid',
          object: 'chat.completion',
          model,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  action: 'create_key',
                  payload: { name: 'invalid-key', type: 'cheapest', models: ['ghost/no-such-model'] },
                  explanation_fa: 'ساخت کلید با مدل ناموجود',
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 25, total_tokens: 65 },
        });
      }

      const combinedUser = messages.filter((m) => m.role === 'user').map((m) => m.content).join(' ');
      const urlMatch = combinedUser.match(/https?:\/\/[^\s"'<>]+/i);
      let proposal;
      if (urlMatch && (combinedUser.includes('agent') || combinedUser.includes('ایجنت') || combinedUser.includes('کلید') || combinedUser.includes('سایت'))) {
        const keyMatch = combinedUser.match(/(?:sk-|gsk_|or-)[a-zA-Z0-9_-]{4,}/i);
        proposal = {
          session_title_fa: 'ساخت Agent و سرویس جدید',
          action: 'setup_agent',
          payload: {
            provider: {
              name: 'chat-added-provider',
              preset: 'custom',
              baseUrl: urlMatch[0],
              apiKey: keyMatch ? keyMatch[0] : '',
            },
            key: {
              name: 'chat-agent',
              type: 'cheapest',
              models: [],
              max_cost: 2,
              rpm: 30,
              fallback_free: true,
              ignore_client_model: true,
            },
          },
          explanation_fa: 'سرویس‌دهنده جدید متصل و کلید مجازی agent با استراتژی ارزان‌ترین و سقف بودجه ۲ دلار ساخته می‌شود.',
        };
      } else if (combinedUser.includes('مدارشکن') || combinedUser.includes('شکست')) {
        proposal = {
          session_title_fa: 'تنظیم آستانه مدارشکن',
          action: 'update_settings',
          payload: { circuitBreaker: { failureThreshold: 5, cooldownSeconds: 60 } },
          explanation_fa: 'آستانه مدارشکن روی ۵ شکست پیاپی تنظیم شد.',
        };
      } else if (combinedUser.includes('بودجه')) {
        proposal = {
          session_title_fa: 'ساخت کلید با بودجه ۲ دلاری',
          action: 'create_key',
          payload: {
            name: 'budget-project',
            type: 'budget_aware',
            models: [state.models[0].id],
            max_cost: 2,
            rpm: 30,
          },
          explanation_fa: 'کلید مجازی با سقف بودجه ۲ دلار ساخته می‌شود.',
        };
      } else {
        const defaultModel = state.models[0].id;
        proposal = {
          session_title_fa: 'ساخت کلید مجازی ارزان',
          action: 'create_key',
          payload: {
            name: 'assistant-key',
            type: 'cheapest',
            models: [defaultModel],
            rpm: 60,
          },
          explanation_fa: 'کلید مجازی ارزان با مدل پیش‌فرض پیشنهاد شد.',
        };
      }

      return res.json({
        id: 'chatcmpl-mjson-ok',
        object: 'chat.completion',
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(proposal) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 60, completion_tokens: 35, total_tokens: 95 },
      });
    }

    const replyText = `پاسخ آزمایشی از ${state.name}/${model}`;
    if (stream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const parts = ['پاسخ ', 'آزمایشی ', `از ${model}`];
      for (const part of parts) {
        const chunk = {
          id: 'chatcmpl-stream-1',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      }
      const endChunk = {
        id: 'chatcmpl-stream-1',
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      };
      res.write(`data: ${JSON.stringify(endChunk)}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }

    return res.json({
      id: `chatcmpl-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: replyText },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: 15,
        completion_tokens: 10,
        total_tokens: 25,
      },
    });
  });

  app.post('/v1/completions', (req, res) => {
    const { model = 'mock-free-1' } = req.body || {};
    state.requestLog.push({
      ts: Date.now(),
      model,
      stream: false,
      endpoint: 'completions',
      headers: { ...req.headers },
      body: { ...(req.body || {}) },
    });
    if (!checkMockAuth(req)) {
      return res.status(401).json({ error: { message: 'User not found.', code: 401 } });
    }
    if (state.failAll || state.failModels.has(model)) {
      return res.status(503).json({ error: { message: `Mock completions error for ${model}` } });
    }
    return res.json({
      id: `cmpl-${Date.now()}`,
      object: 'text_completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ text: `تکمیل متن از ${model}`, index: 0, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  });

  let server = null;
  return {
    state,
    start(port = 0) {
      return new Promise((resolve) => {
        server = app.listen(port, '127.0.0.1', () => {
          const addr = server.address();
          resolve({ port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}/v1` });
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        if (!server) return resolve();
        server.close(() => resolve());
      });
    },
  };
}
