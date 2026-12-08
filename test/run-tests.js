import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createLiteRouteApp } from '../server.js';
import { createMockProviderServer } from '../lib/mock.js';
import { isPrivateHostAddress, isPrivateIp, pickRecommendedFreeModel } from '../lib/providers.js';
import { describeUpstreamFailure, normalizeUpstreamProxyUrl, resolveUpstreamProxyUrl } from '../lib/upstream.js';

function createTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'literoute-test-'));
  const configPath = path.join(dir, 'config.json');
  const masterKey = 'sk-lr-master-test-1234567890abcdef';
  const instance = createLiteRouteApp({ configPath, masterKey, allowPrivateUpstreams: true });
  return { dir, configPath, masterKey, ...instance };
}

async function startHttp(app) {
  return new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({
        server: srv,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => srv.close(() => r())),
      });
    });
  });
}

// Minimal HTTP forward proxy for tests: undici ProxyAgent CONNECT-tunnels ALL
// targets (plain http included), so both CONNECT and absolute-form requests are handled.
// This is the E2E harness that would have caught the undici-fetch dispatcher bug.
function startForwardProxy() {
  const log = [];
  const server = net.createServer((client) => {
    client.once('error', () => {});
    (async () => {
      try {
        let buf = Buffer.alloc(0);
        while (!buf.includes('\r\n\r\n')) buf = Buffer.concat([buf, ...await once(client, 'data')]);
        const idx = buf.indexOf('\r\n\r\n');
        const lines = buf.slice(0, idx).toString('latin1').split('\r\n');
        const rest = buf.slice(idx + 4);
        const headers = {};
        for (const line of lines.slice(1)) {
          const i = line.indexOf(':');
          if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
        }
        const connectMatch = /^CONNECT\s+(\S+):(\d+)\s+HTTP\/1\.[01]$/i.exec(lines[0]);
        if (connectMatch) {
          const [, host, port] = connectMatch;
          log.push(`CONNECT ${host}:${port}`);
          const upstream = net.createConnection(Number(port), host);
          upstream.once('error', () => {
            try { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch {}
          });
          upstream.once('connect', () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (rest.length) upstream.write(rest);
            client.pipe(upstream);
            upstream.pipe(client);
          });
          return;
        }
        const [method, target] = lines[0].split(' ');
        const cl = Number(headers['content-length'] || 0);
        let body = rest;
        while (body.length < cl) body = Buffer.concat([body, ...await once(client, 'data')]);
        body = cl ? body.slice(0, cl) : undefined;
        if (!/^https?:\/\//.test(target)) {
          client.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n');
          return;
        }
        log.push(`${method} ${target}`);
        const res = await fetch(target, {
          method,
          headers: { authorization: headers.authorization || '', 'content-type': headers['content-type'] || '' },
          body,
          signal: AbortSignal.timeout(8000),
        });
        const text = await res.text();
        client.end(
          `HTTP/1.1 ${res.status} ${res.statusText || 'OK'}\r\n` +
            `content-type: ${res.headers.get('content-type') || 'application/json'}\r\n` +
            `content-length: ${Buffer.byteLength(text)}\r\nconnection: close\r\n\r\n${text}`
        );
      } catch {
        try { client.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n'); } catch {}
      }
    })();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, log })));
}

test('LiteRoute End-to-End Suite', async (t) => {
  const env = createTempEnv();
  const mock1 = createMockProviderServer({
    name: 'mock-primary',
    models: [
      { id: 'model-expensive', pricing: { prompt: '0.00002', completion: '0.00004' } },
      { id: 'model-cheap', pricing: { prompt: '0.0000001', completion: '0.0000002' } },
      {
        id: 'model-free',
        free: true,
        pricing: { prompt: '0', completion: '0' },
        context_length: 128000,
        architecture: { modality: 'text->text' },
      },
      { id: 'm-json', free: true, pricing: { prompt: '0', completion: '0' } },
    ],
  });
  const mock2 = createMockProviderServer({
    name: 'mock-backup',
    models: [
      { id: 'backup-free', free: true, pricing: { prompt: '0', completion: '0' } },
      { id: 'backup-std', pricing: { prompt: '0.000001', completion: '0.000002' } },
    ],
  });

  const m1 = await mock1.start(0);
  const m2 = await mock2.start(0);
  const lr = await startHttp(env.app);

  t.after(async () => {
    await lr.close();
    await mock1.stop();
    await mock2.stop();
    fs.rmSync(env.dir, { recursive: true, force: true });
  });

  const adminHeaders = {
    'Content-Type': 'application/json',
    'X-Master-Key': env.masterKey,
  };

  await t.test('1. Security: Unauthenticated admin requests return 401, login/logout/RBAC work', async () => {
    const unauth = await fetch(`${lr.baseUrl}/api/state`);
    assert.equal(unauth.status, 401);

    // Wizard step 2 probe before any user exists
    const probeRes = await fetch(`${lr.baseUrl}/api/auth/setup-probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
      body: JSON.stringify({ preset: 'custom', name: 'wizard-probe', baseUrl: m1.baseUrl, apiKey: 'sk-wiz-123' }),
    });
    assert.equal(probeRes.status, 200);
    const probeData = await probeRes.json();
    assert.equal(probeData.ok, true);
    assert.ok(probeData.recommendedModel);
    assert.ok(probeData.freeModels.length >= 2);
    const probedFree = probeData.allModels.find((m) => m.id === 'model-free');
    assert.equal(probedFree.contextLength, 128000);
    assert.equal(probedFree.modality, 'text->text');
    assert.equal(probedFree.ownedBy, 'mock-primary');

    // Bootstrap admin via setup
    const setupRes = await fetch(`${lr.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
      body: JSON.stringify({ username: 'admin', password: 'password123' }),
    });
    assert.equal(setupRes.status, 201);
    const setCookie = setupRes.headers.get('set-cookie');
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Strict'));

    const cookieVal = setCookie.split(';')[0];

    // Setup and setup-probe should both be locked now
    const setupAgain = await fetch(`${lr.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'hacker', password: 'password123' }),
    });
    assert.equal(setupAgain.status, 403);

    const probeLocked = await fetch(`${lr.baseUrl}/api/auth/setup-probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'custom', baseUrl: m1.baseUrl }),
    });
    assert.equal(probeLocked.status, 403);

    // Create viewer user
    const createViewer = await fetch(`${lr.baseUrl}/api/users`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'viewer1', password: 'viewerpass', role: 'viewer' }),
    });
    assert.equal(createViewer.status, 201);

    // Login as viewer
    const viewerLogin = await fetch(`${lr.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'viewer1', password: 'viewerpass' }),
    });
    assert.equal(viewerLogin.status, 200);
    const viewerCookie = viewerLogin.headers.get('set-cookie').split(';')[0];

    // Viewer can read /api/state
    const viewerRead = await fetch(`${lr.baseUrl}/api/state`, { headers: { Cookie: viewerCookie } });
    assert.equal(viewerRead.status, 200);

    // Viewer CANNOT mutate settings or create keys (403)
    const viewerMutate = await fetch(`${lr.baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: viewerCookie, 'X-Requested-With': 'LiteRoute' },
      body: JSON.stringify({ defaultBudgetAlertPct: 50 }),
    });
    assert.equal(viewerMutate.status, 403);

    // Logout clears session
    await fetch(`${lr.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieVal, 'X-Requested-With': 'LiteRoute' },
    });
    const afterLogout = await fetch(`${lr.baseUrl}/api/state`, { headers: { Cookie: cookieVal } });
    assert.equal(afterLogout.status, 401);
  });

  await t.test('1b. SSRF guard: pre-auth setup/probe reject private/loopback targets by default', async () => {
    assert.equal(isPrivateIp('127.0.0.1'), true);
    assert.equal(isPrivateIp('10.1.2.3'), true);
    assert.equal(isPrivateIp('172.16.0.1'), true);
    assert.equal(isPrivateIp('192.168.1.1'), true);
    assert.equal(isPrivateIp('169.254.169.254'), true);
    assert.equal(isPrivateIp('100.64.0.1'), true);
    assert.equal(isPrivateIp('0.0.0.0'), true);
    assert.equal(isPrivateIp('8.8.8.8'), false);
    assert.equal(isPrivateIp('::1'), true);
    assert.equal(isPrivateIp('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateIp('fc00::1'), true);
    assert.equal(isPrivateIp('fe80::1'), true);
    assert.equal(isPrivateIp('2606:4700::1111'), false);
    assert.equal(isPrivateHostAddress('localhost'), true);
    assert.equal(isPrivateHostAddress('metadata.google.internal'), true);
    assert.equal(isPrivateHostAddress('ollama.local'), true);
    assert.equal(isPrivateHostAddress('example.com'), false);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'literoute-ssrf-'));
    const masterKey = 'sk-lr-master-ssrf-1234567890abc';
    const locked = createLiteRouteApp({ configPath: path.join(dir, 'config.json'), masterKey });
    const lockedSrv = await startHttp(locked.app);
    try {
      const probeCases = [
        'http://127.0.0.1:1/v1',
        'http://localhost:11434/v1',
        'http://10.0.0.5/v1',
        'http://192.168.1.10/v1',
        'http://[::1]:9/v1',
        'http://169.254.169.254/latest/meta-data',
      ];
      for (const target of probeCases) {
        const probe = await fetch(`${lockedSrv.baseUrl}/api/auth/setup-probe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
          body: JSON.stringify({ preset: 'custom', baseUrl: target, apiKey: 'sk-x' }),
        });
        assert.equal(probe.status, 400, `probe to ${target} must be blocked`);
        const data = await probe.json();
        assert.equal(data.error.code, 'invalid_input', `probe to ${target} must fail as invalid_input`);
      }

      const setupPrivate = await fetch(`${lockedSrv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          username: 'admin',
          password: 'password123',
          provider: { preset: 'custom', name: 'local', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-x' },
        }),
      });
      assert.equal(setupPrivate.status, 400);

      // With allowPrivateUpstreams the guard is skipped (local Ollama/LM Studio deployments)
      const local = createLiteRouteApp({
        configPath: path.join(dir, 'config2.json'),
        masterKey,
        allowPrivateUpstreams: true,
      });
      const localSrv = await startHttp(local.app);
      try {
        const probeAllowed = await fetch(`${localSrv.baseUrl}/api/auth/setup-probe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
          body: JSON.stringify({ preset: 'custom', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'sk-x' }),
        });
        const allowedData = await probeAllowed.json();
        assert.notEqual(allowedData.error?.code, 'invalid_input', 'loopback target must not be rejected by the SSRF guard');
      } finally {
        await localSrv.close();
      }
    } finally {
      await lockedSrv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await t.test('2. Providers: add, auto-discover models & free tags, mask API key', async () => {
    const res1 = await fetch(`${lr.baseUrl}/api/providers`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'primary',
        preset: 'custom',
        baseUrl: m1.baseUrl,
        apiKey: 'sk-real-secret-key-9999',
      }),
    });
    assert.equal(res1.status, 201);
    const data1 = await res1.json();
    assert.equal(data1.probeOk, true);
    assert.equal(data1.provider.models.length, 4);
    assert.ok(!JSON.stringify(data1).includes('sk-real-secret-key-9999'), 'Full API key must never leak');
    assert.ok(data1.provider.maskedKey.includes('••••'));

    const res2 = await fetch(`${lr.baseUrl}/api/providers`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'backup',
        preset: 'custom',
        baseUrl: m2.baseUrl,
        apiKey: 'sk-backup-secret-1234',
      }),
    });
    assert.equal(res2.status, 201);
  });

  await t.test('3. Virtual Keys & All 6 Strategies', async () => {
    const createKey = async (name, strategy) => {
      const r = await fetch(`${lr.baseUrl}/api/keys`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ name, strategy }),
      });
      assert.equal(r.status, 201);
      return (await r.json()).key;
    };

    // 3a. cheapest
    const kCheapest = await createKey('k-cheapest', {
      type: 'cheapest',
      models: ['primary/model-expensive', 'primary/model-cheap', 'primary/model-free'],
      ignore_client_model: true,
    });
    const rCheapest = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kCheapest.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(rCheapest.status, 200);
    assert.equal(rCheapest.headers.get('x-literoute-model'), 'model-free');

    // 3b. ordered
    const kOrdered = await createKey('k-ordered', {
      type: 'ordered',
      models: ['primary/model-expensive', 'primary/model-cheap'],
      ignore_client_model: true,
    });
    const rOrdered = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kOrdered.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(rOrdered.headers.get('x-literoute-model'), 'model-expensive');

    // 3c. round_robin
    const kRR = await createKey('k-rr', {
      type: 'round_robin',
      models: ['primary/model-cheap', 'backup/backup-std'],
      ignore_client_model: true,
    });
    const rr1 = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kRR.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: '1' }] }),
    });
    const rr2 = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kRR.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: '2' }] }),
    });
    assert.notEqual(rr1.headers.get('x-literoute-model'), rr2.headers.get('x-literoute-model'));

    // 3d. budget_aware
    const kBudgetAware = await createKey('k-budget-aware', {
      type: 'budget_aware',
      models: ['primary/model-expensive', 'primary/model-free'],
      max_cost: 0.001,
      ignore_client_model: true,
    });
    const rBA = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kBudgetAware.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(rBA.headers.get('x-literoute-model'), 'model-free');

    // 3e. quality_first (make model-expensive fail once so backup-std wins quality_first)
    mock1.state.failModels.add('model-expensive');
    await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kOrdered.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'fail once' }] }),
    });
    mock1.state.failModels.delete('model-expensive');

    const kQuality = await createKey('k-quality', {
      type: 'quality_first',
      models: ['primary/model-expensive', 'backup/backup-std'],
      ignore_client_model: true,
    });
    const rQual = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kQuality.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'best' }] }),
    });
    assert.equal(rQual.headers.get('x-literoute-model'), 'backup-std');

    // 3f. fallback_chain + quick test + /v1/models
    const kFallback = await createKey('k-fallback', {
      type: 'fallback_chain',
      models: ['primary/model-expensive'],
      fallback_free: true,
      ignore_client_model: true,
    });
    const modelsRes = await fetch(`${lr.baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${kFallback.token}` },
    });
    assert.equal(modelsRes.status, 200);
    const modelsJson = await modelsRes.json();
    assert.ok(modelsJson.data.some((m) => m.id === 'primary/model-expensive'));
    assert.ok(modelsJson.data.some((m) => m.id === 'model-expensive'));

    // Quick test endpoint
    const qt = await fetch(`${lr.baseUrl}/api/keys/${kFallback.id}/test`, {
      method: 'POST',
      headers: adminHeaders,
    });
    assert.equal(qt.status, 200);
    const qtData = await qt.json();
    assert.equal(qtData.ok, true);

    // 3g. free_first — a free model wins even when listed after paid ones
    const kFreeFirst = await createKey('k-free-first', {
      type: 'free_first',
      models: ['primary/model-expensive', 'primary/model-cheap', 'primary/model-free'],
      ignore_client_model: true,
    });
    const rFreeFirst = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kFreeFirst.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(rFreeFirst.headers.get('x-literoute-model'), 'model-free');
    await fetch(`${lr.baseUrl}/api/keys/${kFreeFirst.id}`, { method: 'DELETE', headers: adminHeaders });

    // Disable & delete key
    await fetch(`${lr.baseUrl}/api/keys/${kRR.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    const disabledCall = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kRR.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(disabledCall.status, 403);

    const delRes = await fetch(`${lr.baseUrl}/api/keys/${kRR.id}`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    assert.equal(delRes.status, 200);
  });

  await t.test('4. Real Fallback & OpenAI SSE Streaming', async () => {
    const kRes = await fetch(`${lr.baseUrl}/api/keys`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'k-stream-fb',
        strategy: {
          type: 'ordered',
          models: ['primary/model-cheap', 'backup/backup-free'],
          ignore_client_model: true,
        },
      }),
    });
    const key = (await kRes.json()).key;

    // Make primary model fail -> fallback to backup/backup-free
    mock1.state.failModels.add('model-cheap');
    const streamRes = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.token}` },
      body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: 'stream' }] }),
    });
    mock1.state.failModels.delete('model-cheap');

    assert.equal(streamRes.status, 200);
    assert.equal(streamRes.headers.get('x-literoute-model'), 'backup-free');
    const sseText = await streamRes.text();
    assert.ok(sseText.includes('chat.completion.chunk'));
    assert.ok(sseText.includes('backup-free'));
    assert.ok(sseText.trim().endsWith('data: [DONE]'));

    // Verify failure/fallback monitor event was recorded
    const monRes = await fetch(`${lr.baseUrl}/api/monitor/recent`, { headers: adminHeaders });
    const monData = await monRes.json();
    assert.ok(monData.events.some((e) => e.type === 'request_failed' && e.provider === 'primary'));
  });

  await t.test('5. Circuit Breaker: opens after 3 failures, skips immediately, auto-closes after cooldown', async () => {
    // Configure short cooldown (1s via direct config or settings? settings min is 5s, test uses 1s override on circuitBreaker or 5s? Let's test 1s fast via config helper or wait 5s? Better: set 1s in config directly or test 2s!).
    // Wait: settings validation allows >= 5s; let's test circuit open + immediate skip, then simulate cooldown expiry cleanly!
    await fetch(`${lr.baseUrl}/api/settings`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ circuitBreaker: { failureThreshold: 3, cooldownSeconds: 5 } }),
    });

    const kRes = await fetch(`${lr.baseUrl}/api/keys`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'k-cb',
        strategy: { type: 'ordered', models: ['backup/backup-std'], ignore_client_model: true },
      }),
    });
    const key = (await kRes.json()).key;

    mock2.state.failAll = true;
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'fail' }] }),
      });
      assert.equal(r.status, 502);
    }

    // 4th request must skip immediately without hitting mock2!
    const logCountBefore = mock2.state.requestLog.length;
    const skippedRes = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'should skip' }] }),
    });
    assert.equal(skippedRes.status, 503);
    assert.equal(mock2.state.requestLog.length, logCountBefore, 'Open circuit must skip upstream');

    // Expire cooldown on backup circuit state and verify auto-close on success
    const backupProv = env.storage.getConfig().providers.find((p) => p.name === 'backup');
    const st = env.circuitBreaker.states.get(backupProv.id);
    st.cooldownUntil = Date.now() - 10;
    mock2.state.failAll = false;

    const recoveredRes = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'recover' }] }),
    });
    assert.equal(recoveredRes.status, 200);
    assert.equal(env.circuitBreaker.states.get(backupProv.id).state, 'closed');
  });

  await t.test('6. Budgets, RPM limit, and 80% Budget Alert', async () => {
    const kRes = await fetch(`${lr.baseUrl}/api/keys`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'k-limits',
        strategy: {
          type: 'ordered',
          models: ['primary/model-expensive'],
          max_tokens_daily: 30,
          rpm: 2,
          budget_alert_pct: 80,
          ignore_client_model: true,
        },
      }),
    });
    const key = (await kRes.json()).key;

    // Request 1 uses 25 tokens -> 25/30 = 83.3% -> triggers 80% budget alert!
    const r1 = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: '1' }] }),
    });
    assert.equal(r1.status, 200);

    const mon = await (await fetch(`${lr.baseUrl}/api/monitor/recent`, { headers: adminHeaders })).json();
    assert.ok(mon.events.some((e) => e.type === 'budget_alert' && e.keyName === 'k-limits'));

    // Request 2 succeeds (reaches 50 tokens > 30)
    const r2 = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: '2' }] }),
    });
    assert.equal(r2.status, 200);

    // Request 3 hits RPM limit (rpm: 2)
    const r3 = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: '3' }] }),
    });
    assert.equal(r3.status, 429);
    const r3Json = await r3.json();
    assert.equal(r3Json.error.code, 'rate_limit_exceeded');

    // Another key with high RPM hits daily token budget
    const kTokRes = await fetch(`${lr.baseUrl}/api/keys`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'k-tok-cap',
        strategy: { type: 'ordered', models: ['primary/model-free'], max_tokens_daily: 20, rpm: 100, ignore_client_model: true },
      }),
    });
    const kTok = (await kTokRes.json()).key;
    await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kTok.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'one' }] }),
    });
    const overCap = await fetch(`${lr.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kTok.token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'two' }] }),
    });
    assert.equal(overCap.status, 429);
    assert.equal((await overCap.json()).error.code, 'budget_tokens_exceeded');
  });

  await t.test('7. Config Assistant (m-json): valid proposal, invalid model rejection, auto-repair, and apply', async () => {
    // Point assistant model to primary/m-json
    await fetch(`${lr.baseUrl}/api/settings`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ assistantModel: 'primary/m-json' }),
    });

    // 7a. Valid proposal + apply via /api/keys { proposal }
    const chatRes = await fetch(`${lr.baseUrl}/api/chatconfig`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ message: 'یک کلید جدید با بودجه ۲ دلار بساز' }),
    });
    const chatData = await chatRes.json();
    assert.equal(chatData.ok, true);
    assert.equal(chatData.proposal.action, 'create_key');

    const applyViaKeys = await fetch(`${lr.baseUrl}/api/keys`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ proposal: chatData.proposal }),
    });
    assert.equal(applyViaKeys.status, 201);

    // 7b. Auto-repair loop (bad JSON on attempt 1 -> repaired on attempt 2)
    const repairRes = await fetch(`${lr.baseUrl}/api/chatconfig`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ message: 'تست اصلاح مدارشکن روی ۵ شکست' }),
    });
    const repairData = await repairRes.json();
    assert.equal(repairData.ok, true);
    assert.equal(repairData.repaired, true);
    assert.equal(repairData.attempts, 2);

    // 7c. Nonexistent model fails validation and CANNOT be applied
    const badModelRes = await fetch(`${lr.baseUrl}/api/chatconfig`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ message: 'با مدل ناموجود کلید بساز' }),
    });
    const badModelData = await badModelRes.json();
    assert.equal(badModelData.ok, false);
    assert.ok(badModelData.errors.length > 0);

    const tryApplyBad = await fetch(`${lr.baseUrl}/api/chatconfig/apply`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ proposal: badModelData.proposal }),
    });
    assert.equal(tryApplyBad.status, 400);

    // 7d. Compound setup_agent (site URL + API key -> adds provider + creates virtual key)
    const agentRes = await fetch(`${lr.baseUrl}/api/chatconfig`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        message: `این سایت را اضافه کن ${m2.baseUrl} با کلید sk-agent-987654 و یک agent ارزان بساز`,
      }),
    });
    const agentData = await agentRes.json();
    assert.equal(agentData.ok, true);
    assert.equal(agentData.proposal.action, 'setup_agent');

    const applyAgent = await fetch(`${lr.baseUrl}/api/chatconfig/apply`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ proposal: agentData.proposal }),
    });
    assert.equal(applyAgent.status, 200);
    const applyAgentData = await applyAgent.json();
    assert.equal(applyAgentData.createdProvider, 'chat-added-provider');
    assert.ok(applyAgentData.createdKey.token.startsWith('sk-lr-'));

    // 7e. AI Console captures redacted request/response traces for assistant & proxy + Downloadable AI Traffic Log
    assert.ok(Array.isArray(agentData.traces) && agentData.traces.length > 0);
    const consoleRes = await fetch(`${lr.baseUrl}/api/monitor/ai-console`, { headers: adminHeaders });
    assert.equal(consoleRes.status, 200);
    const consoleData = await consoleRes.json();
    assert.ok(consoleData.traces.length >= 4);
    assert.ok(consoleData.traces.some((tr) => tr.source === 'assistant'));
    assert.ok(consoleData.traces.some((tr) => tr.source === 'proxy'));
    assert.ok(!JSON.stringify(consoleData.traces).includes('sk-agent-987654'));

    const unauthDownload = await fetch(`${lr.baseUrl}/api/monitor/ai-console/download`);
    assert.equal(unauthDownload.status, 401);

    const downloadRes = await fetch(`${lr.baseUrl}/api/monitor/ai-console/download`, { headers: adminHeaders });
    assert.equal(downloadRes.status, 200);
    assert.ok((downloadRes.headers.get('content-disposition') || '').includes('literoute-ai-traffic-'));
    const downloadText = await downloadRes.text();
    assert.ok(!downloadText.includes('sk-agent-987654'), 'Downloaded traffic log must redact agent secrets');
    assert.ok(!downloadText.includes('sk-real-secret-key-9999'), 'Downloaded traffic log must redact provider keys');
    const downloadJson = JSON.parse(downloadText);
    assert.ok(Array.isArray(downloadJson.aiTraces) && downloadJson.aiTraces.length >= 4);
    assert.ok(Array.isArray(downloadJson.monitorEvents));
    assert.ok(Array.isArray(downloadJson.providers));
    assert.ok(Array.isArray(downloadJson.circuits));
  });

  await t.test('8. Usage Analytics, Monthly Projection, CSV Export, and Dashboard Static UTF-8', async () => {
    const usageRes = await fetch(`${lr.baseUrl}/api/usage?days=30`, { headers: adminHeaders });
    assert.equal(usageRes.status, 200);
    const usageData = await usageRes.json();
    assert.ok(usageData.summary.totalRequests >= 6);
    assert.ok(usageData.breakdown.length > 0);
    assert.ok(typeof usageData.summary.monthlyProjectionUsd === 'number');
    assert.ok(usageData.providerComparison.length > 0);
    assert.ok(usageData.modelShare.length > 0);
    assert.ok(Array.isArray(usageData.latencyBuckets) && usageData.latencyBuckets.length === 4);
    assert.ok(Array.isArray(usageData.hourlyHeatmap?.days) && usageData.hourlyHeatmap.days.length === 7);
    assert.ok(Array.isArray(usageData.sparklines?.requests));

    const csvRes = await fetch(`${lr.baseUrl}/api/usage/csv?days=30`, { headers: adminHeaders });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('کلید مجازی'));

    // Dashboard & static files
    const homeRes = await fetch(`${lr.baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.ok(homeHtml.includes('app-sidebar'));
    assert.ok(homeHtml.includes('workbench-shell'));
    assert.ok(homeHtml.includes('kpi-grid-4'));
    assert.ok(homeHtml.includes('telemetry-rail'));
    assert.ok(homeHtml.includes('heatmap-grid'));
    assert.ok(homeHtml.includes('دانلود ترافیک هوش'));
    assert.ok(homeHtml.includes('اتصال Provider ها'));
    assert.ok(homeHtml.includes('استراتژی‌ها و کلیدهای مجازی'));
    assert.ok(homeHtml.includes('تبدیل به استراتژی'));
    assert.ok(homeHtml.includes('config-grid'));
    assert.ok(homeHtml.includes('chat-workspace'));
    assert.ok(homeHtml.includes('ai-console-drawer'));
    assert.ok(homeHtml.includes('ai-console-fab'));
    assert.ok(homeHtml.includes('chat-input'));
    assert.ok(homeHtml.includes('helpModalOpen'));
    assert.ok(homeHtml.includes('؟ راهنما'));
    assert.ok(homeHtml.includes('@dblclick'));
    assert.ok(homeHtml.includes('chat-assistant-model'));
    assert.ok(homeHtml.includes('editProviderModal'));
    assert.ok(homeHtml.includes('مدیریت API ها'));
    assert.ok(homeHtml.includes('ویرایش استراتژی'));
    assert.ok(homeHtml.includes('msg.inputRequest'));
    assert.ok(homeHtml.includes('switchModelAndRetry'));

    const loginPageRes = await fetch(`${lr.baseUrl}/login`);
    assert.equal(loginPageRes.status, 200);
    const loginHtml = await loginPageRes.text();
    assert.ok(loginHtml.includes('OpenRouter'));
    assert.ok(loginHtml.includes('API سفارشی'));
    assert.ok(loginHtml.includes('ریست'));
    assert.ok(loginHtml.includes('@dblclick'));
    assert.ok(loginHtml.includes('wizard-fullscreen'));
    assert.ok(loginHtml.includes('wiz-auth-type'));

    const alpineRes = await fetch(`${lr.baseUrl}/vendor/alpine.js`);
    assert.equal(alpineRes.status, 200);
    const chartRes = await fetch(`${lr.baseUrl}/vendor/chart.js`);
    assert.equal(chartRes.status, 200);
  });

  await t.test('9. Wizard Master Key Setup, Assistant Model Switch, and Auth Reset Flow', async () => {
    const wizEnv = createTempEnv();
    const wizSrv = await startHttp(wizEnv.app);
    try {
      // Test pickRecommendedFreeModel scoring prefers reliable chat models over tilde/experimental ones
      const scored = pickRecommendedFreeModel([
        { id: '~recursive/flint-latest:free', isFree: true, contextLength: 32000 },
        { id: 'nvidia/nemotron-3.5-lightning:free', isFree: true, contextLength: 131072 },
      ]);
      assert.equal(scored.recommended?.id, 'nvidia/nemotron-3.5-lightning:free');

      // Setup wizard with Master Key ONLY (0 providers) to verify interactive zero-provider chat
      const minSetupRes = await fetch(`${wizSrv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({ masterKey: wizEnv.masterKey }),
      });
      assert.equal(minSetupRes.status, 201);
      const minCookie = minSetupRes.headers.get('set-cookie').split(';')[0];

      // Zero-provider greeting/chat returns a clean conversational reply (HTTP 200)
      const zeroReplyRes = await fetch(`${wizSrv.baseUrl}/api/chatconfig`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: minCookie, 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({ message: 'سلام چطور کار می‌کنی؟' }),
      });
      assert.equal(zeroReplyRes.status, 200);
      const zeroReplyData = await zeroReplyRes.json();
      assert.equal(zeroReplyData.ok, true);
      assert.equal(zeroReplyData.isReply, true);
      assert.ok(zeroReplyData.message.length > 0);

      // Zero-provider URL + API key message bootstraps setup_agent cleanly without blocking
      const zeroBootstrapRes = await fetch(`${wizSrv.baseUrl}/api/chatconfig`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: minCookie, 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          message: `این سایت را اضافه کن ${m2.baseUrl} با کلید gsk_test123456789 و یک agent ارزان بساز`,
        }),
      });
      assert.equal(zeroBootstrapRes.status, 200);
      const zeroBootstrapData = await zeroBootstrapRes.json();
      assert.equal(zeroBootstrapData.ok, true);
      assert.equal(zeroBootstrapData.proposal.action, 'setup_agent');

      // Passwordless reset returns to needsSetup before testing provider wizard setup
      await fetch(`${wizSrv.baseUrl}/api/auth/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute', Origin: wizSrv.baseUrl },
        body: JSON.stringify({}),
      });

      // Setup wizard with Master Key + provider + selected assistant model
      const setupRes = await fetch(`${wizSrv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          masterKey: wizEnv.masterKey,
          provider: { preset: 'custom', name: 'openrouter', baseUrl: m1.baseUrl, apiKey: 'sk-or-wiz-123' },
          assistantModel: 'openrouter/model-free',
        }),
      });
      assert.equal(setupRes.status, 201);
      const cookieVal = setupRes.headers.get('set-cookie').split(';')[0];

      // Immediately after Master-Key-only setup, needsSetup is false
      const meDuringLock = await (await fetch(`${wizSrv.baseUrl}/api/auth/me`)).json();
      assert.equal(meDuringLock.needsSetup, false);

      // Cross-site POST without X-Requested-With header or auth is blocked
      const csrfBlockedReset = await fetch(`${wizSrv.baseUrl}/api/auth/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(csrfBlockedReset.status, 403);

      const st1 = await (await fetch(`${wizSrv.baseUrl}/api/state`, { headers: { Cookie: cookieVal } })).json();
      assert.equal(st1.effectiveAssistantModel, 'openrouter/model-free');

      // Switch assistant base model interactively
      const switchRes = await fetch(`${wizSrv.baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieVal, 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({ assistantModel: 'openrouter/m-json' }),
      });
      assert.equal(switchRes.status, 200);
      const st2 = await (await fetch(`${wizSrv.baseUrl}/api/state`, { headers: { Cookie: cookieVal } })).json();
      assert.equal(st2.effectiveAssistantModel, 'openrouter/m-json');

      // Passwordless reset from UI (no password or masterKey needed) succeeds and returns system to needsSetup
      const passwordlessReset = await fetch(`${wizSrv.baseUrl}/api/auth/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute', Origin: wizSrv.baseUrl },
        body: JSON.stringify({}),
      });
      assert.equal(passwordlessReset.status, 200);

      const meAfter = await (await fetch(`${wizSrv.baseUrl}/api/auth/me`)).json();
      assert.equal(meAfter.needsSetup, true);
      assert.equal(meAfter.hasUsers, false);
      assert.equal(meAfter.authenticated, false);
    } finally {
      await wizSrv.close();
      fs.rmSync(wizEnv.dir, { recursive: true, force: true });
    }
  });

  await t.test('10. OpenRouter 401 verification, non-retryable assistant error, custom headers/params, and PATCH re-probe', async () => {
    const authEnv = createTempEnv();
    const strictOrMock = createMockProviderServer({
      name: 'strict-openrouter',
      expectedKey: 'sk-valid-or-key-999',
      models: [
        { id: 'nvidia/nemotron-3.5-lightning:free', free: true, pricing: { prompt: '0', completion: '0' } },
      ],
    });
    const orSrv = await strictOrMock.start(0);
    const appSrv = await startHttp(authEnv.app);

    try {
      // 10a. Setup probe with preset 'openrouter' and invalid key fails with 401 + needsReauth even though /v1/models is public
      const badProbe = await fetch(`${appSrv.baseUrl}/api/auth/setup-probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          preset: 'openrouter',
          name: 'openrouter',
          baseUrl: orSrv.baseUrl,
          apiKey: 'sk-invalid-401-test',
        }),
      });
      assert.equal(badProbe.status, 401);
      const badProbeJson = await badProbe.json();
      assert.equal(badProbeJson.ok, false);
      assert.equal(badProbeJson.error.needsReauth, true);
      assert.ok(badProbeJson.error.message.includes('User not found'));

      // 10b. Valid key passes setup probe
      const goodProbe = await fetch(`${appSrv.baseUrl}/api/auth/setup-probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          preset: 'openrouter',
          name: 'openrouter',
          baseUrl: orSrv.baseUrl,
          apiKey: 'sk-valid-or-key-999',
        }),
      });
      assert.equal(goodProbe.status, 200);
      assert.equal((await goodProbe.json()).ok, true);

      // 10c. Bootstrap admin + custom provider with an invalid key (non-openrouter preset) to test chat assistant 401 handling
      await fetch(`${appSrv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          masterKey: authEnv.masterKey,
          provider: {
            preset: 'custom',
            name: 'or-mirror',
            baseUrl: orSrv.baseUrl,
            apiKey: 'sk-invalid-401-test',
          },
        }),
      });

      const authHdr = { 'Content-Type': 'application/json', 'X-Master-Key': authEnv.masterKey };
      const stBefore = await (await fetch(`${appSrv.baseUrl}/api/state`, { headers: authHdr })).json();
      const provId = stBefore.providers[0].id;

      // Config assistant hits 401 -> must NOT retry twice, returns clear Persian error + needsReauth + failedProviderId
      const reqCountBefore = strictOrMock.state.requestLog.length;
      const badChat = await fetch(`${appSrv.baseUrl}/api/chatconfig`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ message: 'سلام وضعیت چطوره؟' }),
      });
      assert.equal(badChat.status, 200);
      const badChatJson = await badChat.json();
      assert.equal(badChatJson.ok, false);
      assert.equal(badChatJson.attempts, 1, '401 errors must stop after 1 attempt without retrying');
      assert.equal(badChatJson.needsReauth, true);
      assert.equal(badChatJson.failedProviderId, provId);
      assert.ok(badChatJson.message.includes('User not found'));
      assert.equal(strictOrMock.state.requestLog.length, reqCountBefore + 1);

      // 10d. PATCH provider with valid key + x-api-key + custom headers + defaultParams -> auto re-probes online and forwards cleanly!
      const patchRes = await fetch(`${appSrv.baseUrl}/api/providers/${provId}`, {
        method: 'PATCH',
        headers: authHdr,
        body: JSON.stringify({
          apiKey: 'sk-valid-or-key-999',
          authType: 'x-api-key',
          siteUrl: 'https://myapp.example',
          appTitle: 'MyAppTest',
          organization: 'org-xyz',
          extraHeaders: 'X-Custom-Tenant: tenant-42',
          defaultParams: JSON.stringify({ temperature: 0.42, top_p: 0.9, model: 'hijack-attempt' }),
          retest: true,
        }),
      });
      assert.equal(patchRes.status, 200);
      const patchJson = await patchRes.json();
      assert.equal(patchJson.ok, true);
      assert.equal(patchJson.provider.authType, 'x-api-key');
      assert.equal(patchJson.provider.organization, 'org-xyz');
      assert.equal(patchJson.provider.defaultParams.temperature, 0.42);
      assert.equal(patchJson.provider.defaultParams.model, undefined, 'Protected model field must be stripped from defaultParams');

      // Create key and test proxy request header & param forwarding
      const keyRes = await fetch(`${appSrv.baseUrl}/api/keys`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          name: 'custom-headers-key',
          strategy: { type: 'ordered', models: ['or-mirror/nvidia/nemotron-3.5-lightning:free'], ignore_client_model: true },
        }),
      });
      const vKey = (await keyRes.json()).key;

      const proxyRes = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${vKey.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'test headers' }] }),
      });
      assert.equal(proxyRes.status, 200);
      const lastUpstreamCall = strictOrMock.state.requestLog[strictOrMock.state.requestLog.length - 1];
      assert.equal(lastUpstreamCall.headers['x-api-key'], 'sk-valid-or-key-999');
      assert.equal(lastUpstreamCall.headers['http-referer'], 'https://myapp.example');
      assert.equal(lastUpstreamCall.headers['x-title'], 'MyAppTest');
      assert.equal(lastUpstreamCall.headers['openai-organization'], 'org-xyz');
      assert.equal(lastUpstreamCall.headers['x-custom-tenant'], 'tenant-42');
      assert.equal(lastUpstreamCall.body.temperature, 0.42);
      assert.equal(lastUpstreamCall.body.top_p, 0.9);
      assert.equal(lastUpstreamCall.body.model, 'nvidia/nemotron-3.5-lightning:free');
    } finally {
      await appSrv.close();
      await strictOrMock.stop();
      fs.rmSync(authEnv.dir, { recursive: true, force: true });
    }
  });

  await t.test('11. SDK Snippet Intent Extractor (inputRequest), complete-input, compact prompt & 429 multi-model fallback', async () => {
    const sdkEnv = createTempEnv();
    const rateModels = Array.from({ length: 65 }, (_, i) => ({
      id: `rate-free-${i + 1}:free`,
      free: true,
      pricing: { prompt: '0', completion: '0' },
    }));
    const rlMock = createMockProviderServer({
      name: 'rl-mock',
      expectedKey: 'sk-valid-snippet-key',
      rateLimitModels: ['ernie-rate-limited:free', ...rateModels.map((m) => m.id)],
      models: [
        { id: 'ernie-rate-limited:free', free: true, pricing: { prompt: '0', completion: '0' } },
        ...rateModels,
        { id: 'm-json', free: true, pricing: { prompt: '0', completion: '0' } },
      ],
    });
    const rlSrv = await rlMock.start(0);
    const appSrv = await startHttp(sdkEnv.app);

    try {
      await fetch(`${appSrv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          masterKey: sdkEnv.masterKey,
          provider: {
            preset: 'custom',
            name: 'rl-prov',
            baseUrl: rlSrv.baseUrl,
            apiKey: 'sk-valid-snippet-key',
          },
          assistantModel: 'rl-prov/ernie-rate-limited:free',
        }),
      });

      const authHdr = { 'Content-Type': 'application/json', 'X-Master-Key': sdkEnv.masterKey };

      // 11a. Pasting OpenRouter SDK snippet with <OPENROUTER_API_KEY> opens interactive input box immediately
      const sdkSnippet = `import { OpenRouter } from "@openrouter/sdk";
const openrouter = new OpenRouter({
  apiKey: "<OPENROUTER_API_KEY>"
});
const stream = await openrouter.chat.send({
  chatRequest: {
    model: "z-ai/glm-5.3-flash",
    messages: [{ role: "user", content: "How many r's are in the word 'strawberry'?" }],
    stream: true
  }
});`;
      const snippetRes = await fetch(`${appSrv.baseUrl}/api/chatconfig`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ message: sdkSnippet }),
      });
      assert.equal(snippetRes.status, 200);
      const snippetJson = await snippetRes.json();
      assert.equal(snippetJson.ok, true);
      assert.equal(snippetJson.isInputRequest, true);
      assert.equal(snippetJson.inputRequest.preset, 'openrouter');
      assert.equal(snippetJson.inputRequest.targetModel, 'z-ai/glm-5.3-flash');
      assert.equal(snippetJson.inputRequest.hasPlaceholderKey, true);
      assert.ok(Array.isArray(snippetJson.inputRequest.options) && snippetJson.inputRequest.options.length >= 2);

      // 11b. Submitting invalid key to /api/chatconfig/complete-input MUST return 422 (NOT 401 so browser session doesn't logout!)
      const badComplete = await fetch(`${appSrv.baseUrl}/api/chatconfig/complete-input`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          mode: 'new_key_agent',
          preset: 'openrouter',
          providerName: 'or-user-snippet',
          baseUrl: rlSrv.baseUrl,
          apiKey: 'sk-invalid-401-test',
          targetModel: 'z-ai/glm-5.3-flash',
          keyName: 'glm-agent',
        }),
      });
      assert.equal(badComplete.status, 422);
      const badCompleteJson = await badComplete.json();
      assert.equal(badCompleteJson.ok, false);
      assert.equal(badCompleteJson.error.needsReauth, true);

      // Ensure failed new provider was NOT persisted
      const stateAfterFail = await (await fetch(`${appSrv.baseUrl}/api/state`, { headers: authHdr })).json();
      assert.ok(!stateAfterFail.providers.some((p) => p.name === 'or-user-snippet'));

      // 11c. Submitting valid key persists provider online & builds virtual key targeting z-ai/glm-5.3-flash
      const goodComplete = await fetch(`${appSrv.baseUrl}/api/chatconfig/complete-input`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          mode: 'new_key_agent',
          preset: 'openrouter',
          providerName: 'or-user-snippet',
          baseUrl: rlSrv.baseUrl,
          apiKey: 'sk-valid-snippet-key',
          targetModel: 'z-ai/glm-5.3-flash',
          keyName: 'glm-agent',
        }),
      });
      assert.equal(goodComplete.status, 200);
      const goodCompleteJson = await goodComplete.json();
      assert.equal(goodCompleteJson.ok, true);
      assert.equal(goodCompleteJson.provider.name, 'or-user-snippet');
      assert.ok(goodCompleteJson.createdKey.token.startsWith('sk-lr-'));
      assert.ok(goodCompleteJson.createdKey.strategy.models.includes('or-user-snippet/z-ai/glm-5.3-flash'));

      // 11d. When ALL assistant candidates return 429, NEVER retry same model with "Your previous JSON was invalid..." AND keep prompt compact
      rlMock.state.requestLog.length = 0;
      rlMock.state.rateLimitModels.add('m-json');
      const all429Res = await fetch(`${appSrv.baseUrl}/api/chatconfig`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ message: 'سلام وضعیت چطوره؟' }),
      });
      assert.equal(all429Res.status, 200);
      const all429Json = await all429Res.json();
      assert.equal(all429Json.ok, false);
      assert.equal(all429Json.rateLimited, true);
      assert.ok(Array.isArray(all429Json.alternativeModels) && all429Json.alternativeModels.length > 0);
      assert.ok(
        rlMock.state.requestLog.every(
          (entry) => !JSON.stringify(entry.body.messages || []).includes('Your previous JSON was invalid')
        ),
        '429 errors must never send bogus JSON repair prompts'
      );
      const firstSysLen = String(rlMock.state.requestLog[0]?.body?.messages?.[0]?.content || '').length;
      assert.ok(firstSysLen < 8000, `Compact system prompt expected (<8000 chars), got ${firstSysLen}`);

      // 11e. Multi-model fallback: primary 429 -> fallback m-json succeeds seamlessly!
      rlMock.state.rateLimitModels.delete('m-json');
      await fetch(`${appSrv.baseUrl}/api/settings`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ assistantModel: 'rl-prov/ernie-rate-limited:free' }),
      });
      const cfgNow = sdkEnv.storage.getConfig();
      cfgNow.providers = cfgNow.providers.filter((p) => p.name === 'rl-prov');
      const provNow = cfgNow.providers[0];
      provNow.models = [
        { id: 'ernie-rate-limited:free', isFree: true },
        { id: 'm-json', isFree: true },
      ];
      sdkEnv.storage.saveConfig(cfgNow);

      const fallbackRes = await fetch(`${appSrv.baseUrl}/api/chatconfig`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ message: 'یک کلید جدید با بودجه ۲ دلار بساز' }),
      });
      const fallbackJson = await fallbackRes.json();
      assert.equal(fallbackJson.ok, true);
      assert.equal(fallbackJson.modelUsed, 'rl-prov/m-json');
      assert.equal(fallbackJson.proposal.action, 'create_key');
    } finally {
      await appSrv.close();
      await rlMock.stop();
      fs.rmSync(sdkEnv.dir, { recursive: true, force: true });
    }
  });

  await t.test('12. Upper-layer retry (flaky 503 & timeout recovery), assistant retry, retryPolicy API & VS Code settings UI', async () => {
    const retryEnv = createTempEnv();
    const flakyMock = createMockProviderServer({
      name: 'flaky-mock',
      expectedKey: 'sk-retry-key',
      models: [
        { id: 'mock-free-1', free: true, pricing: { prompt: '0', completion: '0' } },
        { id: 'timeout-flaky', free: true, pricing: { prompt: '0', completion: '0' } },
        { id: 'm-json', free: true, pricing: { prompt: '0', completion: '0' } },
      ],
      failFirstN: {
        'mock-free-1': 2,
        'm-json': 2,
      },
      delayFirstN: {
        'timeout-flaky': { count: 1, delayMs: 2450 },
      },
    });
    const flakySrv = await flakyMock.start(0);
    const appSrv = await startHttp(retryEnv.app);

    try {
      await fetch(`${appSrv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          masterKey: retryEnv.masterKey,
          provider: {
            preset: 'custom',
            name: 'flaky-prov',
            baseUrl: flakySrv.baseUrl,
            apiKey: 'sk-retry-key',
          },
          assistantModel: 'flaky-prov/m-json',
        }),
      });

      const authHdr = { 'Content-Type': 'application/json', 'X-Master-Key': retryEnv.masterKey };

      // 12a. Update retryPolicy via POST /api/settings and verify GET /api/state returns settings + defaultSettings
      const savePolicyRes = await fetch(`${appSrv.baseUrl}/api/settings`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          assistantModel: 'flaky-prov/m-json',
          retryPolicy: {
            enabled: true,
            maxRetries: 3,
            initialDelayMs: 50,
            maxDelayMs: 250,
            backoffMultiplier: 2,
            jitter: false,
            requestTimeoutMs: 2000,
            assistantTimeoutMs: 2000,
            retryOnTimeout: true,
            retryOnNetworkError: true,
            retryOn5xx: true,
            retryOn429: true,
            retryOnStreamError: true,
            retryAssistant: true,
            retryBeforeFallback: true,
          },
        }),
      });
      assert.equal(savePolicyRes.status, 200);
      const stateAfterPolicy = await (await fetch(`${appSrv.baseUrl}/api/state`, { headers: authHdr })).json();
      assert.equal(stateAfterPolicy.settings.retryPolicy.maxRetries, 3);
      assert.equal(stateAfterPolicy.settings.retryPolicy.initialDelayMs, 50);
      assert.equal(stateAfterPolicy.settings.retryPolicy.requestTimeoutMs, 2000);
      assert.equal(stateAfterPolicy.defaultSettings.retryPolicy.maxRetries, 2);
      assert.equal(stateAfterPolicy.defaultSettings.retryPolicy.initialDelayMs, 350);

      // 12b. Create virtual key and test upper-layer retry recovering from 2 consecutive 503 errors
      const keyRes = await fetch(`${appSrv.baseUrl}/api/keys`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          name: 'retry-key-1',
          strategy: { type: 'ordered', models: ['flaky-prov/mock-free-1'], ignore_client_model: true },
        }),
      });
      const vKey = (await keyRes.json()).key;

      const chatRes = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${vKey.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hello flaky network' }] }),
      });
      assert.equal(chatRes.status, 200);
      assert.equal(chatRes.headers.get('x-literoute-attempts'), '3');
      const chatJson = await chatRes.json();
      assert.ok(chatJson.choices?.[0]?.message?.content?.includes('mock-free-1'));

      // Circuit breaker must NOT record failures when upper-layer retry recovered cleanly!
      const monJson = await (await fetch(`${appSrv.baseUrl}/api/state`, { headers: authHdr })).json();
      assert.equal(monJson.circuits[0].state, 'closed');
      assert.equal(monJson.circuits[0].failures, 0);
      assert.ok(monJson.recentEvents.some((e) => e.type === 'request_retried'));

      // 12c. Upper-layer timeout retry recovers when first attempt stalls past requestTimeoutMs (2000ms)
      const timeoutKeyRes = await fetch(`${appSrv.baseUrl}/api/keys`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          name: 'retry-timeout-key',
          strategy: { type: 'ordered', models: ['flaky-prov/timeout-flaky'], ignore_client_model: true },
        }),
      });
      const tKey = (await timeoutKeyRes.json()).key;
      const timeoutChatRes = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tKey.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'recover timeout' }] }),
      });
      assert.equal(timeoutChatRes.status, 200);
      assert.equal(timeoutChatRes.headers.get('x-literoute-attempts'), '2');

      // 12d. Assistant layer retries transient 503s on the SAME primary model before falling back
      const assistantRes = await fetch(`${appSrv.baseUrl}/api/chatconfig`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ message: 'یک کلید جدید با بودجه ۲ دلار بساز' }),
      });
      assert.equal(assistantRes.status, 200);
      const assistantJson = await assistantRes.json();
      assert.equal(assistantJson.ok, true);
      assert.equal(assistantJson.modelUsed, 'flaky-prov/m-json');
      assert.equal(assistantJson.attempts, 3);
      assert.equal(assistantJson.proposal.action, 'create_key');

      // 12e. Verify VS Code-style searchable Settings UI & retry controls in public assets
      const indexHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
      const appJs = fs.readFileSync(path.join(process.cwd(), 'public', 'app.js'), 'utf8');
      assert.ok(indexHtml.includes('vsc-settings-shell'));
      assert.ok(indexHtml.includes('id="settings-search"'));
      assert.ok(indexHtml.includes('proxy.retry.maxRetries'));
      assert.ok(indexHtml.includes('settingsJsonOpen'));
      assert.ok(appJs.includes('isSettingModified('));
      assert.ok(appJs.includes('resetSingleSetting('));
    } finally {
      await appSrv.close();
      await flakyMock.stop();
      fs.rmSync(retryEnv.dir, { recursive: true, force: true });
    }
  });

  await t.test('13. Structured json_schema output + fallback, auto provider testReport in chat, password eye toggles, floating console, sessions, redaction & starters', async () => {
    const schemaEnv = createTempEnv();
    const schemaMock = createMockProviderServer({
      name: 'schema-mock',
      expectedKey: 'sk-schema-ok',
      models: [
        { id: 'm-json', free: true, pricing: { prompt: '0', completion: '0' } },
        { id: 'mock-free-1', free: true, pricing: { prompt: '0', completion: '0' } },
      ],
    });
    const fallbackMock = createMockProviderServer({
      name: 'fallback-no-schema',
      expectedKey: 'sk-fallback-ok',
      unsupportedJsonSchemaModels: ['m-json'],
      models: [{ id: 'm-json', free: true, pricing: { prompt: '0', completion: '0' } }],
    });

    const schemaSrv = await schemaMock.start(0);
    const fallbackSrv = await fallbackMock.start(0);
    const appSrv = await startHttp(schemaEnv.app);

    try {
      // 13a. Setup with first provider returns testReport
      const setupRes = await fetch(`${appSrv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          masterKey: schemaEnv.masterKey,
          provider: {
            preset: 'custom',
            name: 'schema-prov',
            baseUrl: schemaSrv.baseUrl,
            apiKey: 'sk-schema-ok',
          },
          assistantModel: 'schema-prov/m-json',
        }),
      });
      assert.equal(setupRes.status, 201);
      const setupJson = await setupRes.json();
      assert.equal(setupJson.testReport.ok, true);
      assert.equal(setupJson.testReport.providerName, 'schema-prov');
      assert.equal(setupJson.testReport.modelsCount, 2);

      const authHdr = { 'Content-Type': 'application/json', 'X-Master-Key': schemaEnv.masterKey };

      // 13b. Chat sends response_format json_schema and returns sessionTitle
      const chatRes = await fetch(`${appSrv.baseUrl}/api/chatconfig`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ message: 'یک کلید جدید با بودجه ۲ دلار بساز' }),
      });
      assert.equal(chatRes.status, 200);
      const chatJson = await chatRes.json();
      assert.equal(chatJson.ok, true);
      assert.ok(chatJson.sessionTitle && chatJson.sessionTitle.length > 0);
      const lastSentBody = schemaMock.state.requestLog[schemaMock.state.requestLog.length - 1].body;
      assert.equal(lastSentBody.response_format?.type, 'json_schema');
      assert.equal(lastSentBody.response_format?.json_schema?.name, 'literoute_config_assistant');
      assert.equal(lastSentBody.response_format?.json_schema?.strict, false);

      // 13c. Adding second provider returns auto testReport + testing via POST /api/providers/:id/test returns testReport
      const addProvRes = await fetch(`${appSrv.baseUrl}/api/providers`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          preset: 'custom',
          name: 'fallback-prov',
          baseUrl: fallbackSrv.baseUrl,
          apiKey: 'sk-fallback-ok',
        }),
      });
      assert.equal(addProvRes.status, 201);
      const addProvJson = await addProvRes.json();
      assert.equal(addProvJson.testReport.ok, true);
      assert.equal(addProvJson.testReport.providerName, 'fallback-prov');
      assert.equal(addProvJson.testReport.modelsCount, 1);

      const retestRes = await fetch(`${appSrv.baseUrl}/api/providers/${addProvJson.provider.id}/test`, {
        method: 'POST',
        headers: authHdr,
      });
      assert.equal(retestRes.status, 200);
      const retestJson = await retestRes.json();
      assert.equal(retestJson.testReport.ok, true);
      assert.equal(retestJson.testReport.providerName, 'fallback-prov');

      // 13d. Model rejecting response_format (HTTP 400) transparently retries once without response_format and succeeds
      const fallbackChatRes = await fetch(`${appSrv.baseUrl}/api/chatconfig`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          model: 'fallback-prov/m-json',
          message: 'یک کلید جدید برای پروژه بساز',
        }),
      });
      assert.equal(fallbackChatRes.status, 200);
      const fallbackChatJson = await fallbackChatRes.json();
      assert.equal(fallbackChatJson.ok, true);
      assert.equal(fallbackChatJson.modelUsed, 'fallback-prov/m-json');
      assert.equal(fallbackMock.state.requestLog.length, 2);
      assert.equal(fallbackMock.state.requestLog[0].body.response_format?.type, 'json_schema');
      assert.equal(fallbackMock.state.requestLog[1].body.response_format, undefined);

      // 13e. complete-input returns testReport + createdKey
      const completeRes = await fetch(`${appSrv.baseUrl}/api/chatconfig/complete-input`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          mode: 'new_key_agent',
          preset: 'custom',
          providerName: 'auto-tested-prov',
          baseUrl: schemaSrv.baseUrl,
          apiKey: 'sk-schema-ok',
          keyName: 'auto-test-agent',
        }),
      });
      assert.equal(completeRes.status, 200);
      const completeJson = await completeRes.json();
      assert.equal(completeJson.ok, true);
      assert.equal(completeJson.testReport.ok, true);
      assert.equal(completeJson.testReport.providerName, 'auto-tested-prov');
      assert.ok(completeJson.createdKey?.token?.startsWith('sk-lr-'));

      // 13f. Verify UI assets for password eye toggles, floating console, sessions, redaction, expand & starters
      const loginHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'login.html'), 'utf8');
      const indexHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
      const appJs = fs.readFileSync(path.join(process.cwd(), 'public', 'app.js'), 'utf8');
      const styleCss = fs.readFileSync(path.join(process.cwd(), 'public', 'style.css'), 'utf8');

      assert.ok(loginHtml.includes('id="or-key"') && loginHtml.includes('pw-toggle-btn'));
      assert.ok(loginHtml.includes('lr_initial_test_report'));
      assert.ok(indexHtml.includes('class="ai-console-fab"') && indexHtml.includes('class="ai-console-drawer"'));
      assert.ok(indexHtml.includes('chat-starters-grid') && indexHtml.includes('startStarterAction('));
      assert.ok(indexHtml.includes('chat-expand-btn') && indexHtml.includes('isLongMessage('));
      assert.ok(indexHtml.includes('chat-test-report') && indexHtml.includes('createNewChatSession()'));
      assert.ok(indexHtml.includes('pw-toggle-btn') && indexHtml.includes('showSecrets.provKey'));
      assert.ok(appJs.includes('consoleOpen: false'));
      assert.ok(appJs.includes('redactSensitiveText(') && appJs.includes('updateActiveSessionTitle('));
      assert.ok(appJs.includes('postProviderTestToChat(') && appJs.includes('consumeInitialWizardTestReport()'));
      assert.ok(styleCss.includes('.ai-console-fab') && styleCss.includes('.ai-console-drawer') && styleCss.includes('.pw-field-wrap'));
    } finally {
      await appSrv.close();
      await schemaMock.stop();
      await fallbackMock.stop();
      fs.rmSync(schemaEnv.dir, { recursive: true, force: true });
    }
  });

  await t.test('14. 3-Level Strategy System: Multi-API Pool (Level 1), Multi-Model & latency_first (Level 2), Per-Model Providers & Upstream Hosts (Level 3)', async () => {
    const stratEnv = createTempEnv();
    const orMock = createMockProviderServer({
      name: 'or-mock',
      expectedKeys: ['sk-or-bad-401', 'sk-or-rl-429', 'sk-or-good-1', 'sk-or-good-2'],
      invalidKeys: ['sk-or-bad-401'],
      rateLimitKeys: ['sk-or-rl-429'],
      models: [
        { id: 'z-ai/glm-5.3-flash', pricing: { prompt: '0.000001', completion: '0.000002' } },
        { id: 'deepseek/deepseek-chat', pricing: { prompt: '0.000002', completion: '0.000004' } },
        { id: 'm-json', free: true, pricing: { prompt: '0', completion: '0' } },
      ],
      modelEndpoints: {
        'z-ai/glm-5.3-flash': [
          { provider_name: 'DeepInfra', latency_last: 140, uptime_last_30m: 99.8, pricing: { prompt: '0.000001', completion: '0.000002' } },
          { provider_name: 'Together', latency_last: 210, uptime_last_30m: 99.5, pricing: { prompt: '0.0000012', completion: '0.0000022' } },
          { provider_name: 'Z.AI', latency_last: 320, uptime_last_30m: 98.9, pricing: { prompt: '0.0000015', completion: '0.0000025' } },
          { provider_name: 'Fireworks', latency_last: 185, uptime_last_30m: 99.2, pricing: { prompt: '0.0000013', completion: '0.0000023' } },
        ],
      },
    });
    const fastMock = createMockProviderServer({
      name: 'fast-mock',
      expectedKey: 'sk-fast-ok',
      models: [
        { id: 'z-ai/glm-5.3-flash', pricing: { prompt: '0.000003', completion: '0.000006' } },
        { id: 'fast-only-model', free: true, pricing: { prompt: '0', completion: '0' } },
      ],
    });

    const orSrv = await orMock.start(0);
    const fastSrv = await fastMock.start(0);
    const appSrv = await startHttp(stratEnv.app);

    try {
      await fetch(`${appSrv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          masterKey: stratEnv.masterKey,
          provider: {
            preset: 'custom',
            name: 'or-multi',
            baseUrl: orSrv.baseUrl,
            apiKey: 'sk-or-good-1',
            supportsHostRouting: true,
          },
          assistantModel: 'or-multi/m-json',
        }),
      });

      const authHdr = { 'Content-Type': 'application/json', 'X-Master-Key': stratEnv.masterKey };

      // Add second provider also hosting z-ai/glm-5.3-flash (does NOT support OpenRouter hostRouting)
      const addFastRes = await fetch(`${appSrv.baseUrl}/api/providers`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          preset: 'custom',
          name: 'fast-host',
          baseUrl: fastSrv.baseUrl,
          apiKey: 'sk-fast-ok',
          supportsHostRouting: false,
        }),
      });
      assert.equal(addFastRes.status, 201);
      const fastProv = (await addFastRes.json()).provider;

      const state1 = await (await fetch(`${appSrv.baseUrl}/api/state`, { headers: authHdr })).json();
      const orProv = state1.providers.find((p) => p.name === 'or-multi');
      assert.ok(orProv && fastProv);

      // Level 1: Configure multi-API pool on or-multi:
      // - primary key temporarily set to 401 bad key
      // - api-rl returns 429 rate limit
      // - api-good-1 (rpm: 2, allowedModels: z-ai/glm-5.3-flash)
      // - api-good-2 (no model restriction, hostRouting order Fireworks)
      const patchPoolRes = await fetch(`${appSrv.baseUrl}/api/providers/${orProv.id}`, {
        method: 'PATCH',
        headers: authHdr,
        body: JSON.stringify({
          apiKey: 'sk-or-bad-401',
          supportsHostRouting: true,
          providerStrategy: {
            type: 'ordered',
            rotateOn429: true,
            rotateOnAuthError: true,
          },
          apiPool: [
            {
              id: 'api-rl',
              label: 'OR Key RateLimited',
              apiKey: 'sk-or-rl-429',
              enabled: true,
              priority: 2,
              weight: 1,
            },
            {
              id: 'api-good-1',
              label: 'OR Key Good 1',
              apiKey: 'sk-or-good-1',
              enabled: true,
              priority: 3,
              weight: 1,
              rpm: 2,
              allowedModels: ['z-ai/glm-5.3-flash'],
            },
            {
              id: 'api-good-2',
              label: 'OR Key Good 2',
              apiKey: 'sk-or-good-2',
              enabled: true,
              priority: 4,
              weight: 2,
              hostRouting: { mode: 'order', hosts: ['Fireworks'], sort: 'throughput', allowFallbacks: true },
            },
          ],
          retest: false,
        }),
      });
      assert.equal(patchPoolRes.status, 200);
      const patchedOr = (await patchPoolRes.json()).provider;
      assert.equal(patchedOr.apiPool.length, 3);
      assert.equal(patchedOr.supportsHostRouting, true);

      // Security check: plaintext apiPool keys must NEVER leak in /api/providers or /api/state
      const provListText = await (await fetch(`${appSrv.baseUrl}/api/providers`, { headers: authHdr })).text();
      assert.ok(!provListText.includes('sk-or-bad-401'));
      assert.ok(!provListText.includes('sk-or-rl-429'));
      assert.ok(!provListText.includes('sk-or-good-1'));
      assert.ok(!provListText.includes('sk-or-good-2'));

      // Disable primary bad key? No — keep it enabled first to prove Level-1 automatic rotation skips 401 & 429 onto api-good-1!
      const kPoolRes = await fetch(`${appSrv.baseUrl}/api/keys`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          name: 'level1-pool-key',
          strategy: {
            type: 'ordered',
            models: ['or-multi/z-ai/glm-5.3-flash'],
            ignore_client_model: true,
          },
        }),
      });
      assert.equal(kPoolRes.status, 201);
      const kPool = (await kPoolRes.json()).key;

      const failoverCall = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kPool.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'level1 failover' }] }),
      });
      assert.equal(failoverCall.status, 200);
      assert.equal(failoverCall.headers.get('x-literoute-api'), 'api-good-1');

      // Ensure provider-level circuit remained CLOSED (401/429 failures isolated to primary & api-rl!)
      const circuitsAfter = (await (await fetch(`${appSrv.baseUrl}/api/state`, { headers: authHdr })).json()).circuits;
      const orCircuit = circuitsAfter.find((c) => c.providerId === orProv.id);
      assert.equal(orCircuit.state, 'closed');

      // Second & third call to test per-API RPM=2 overflow from api-good-1 -> api-good-2
      const call2 = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kPool.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'rpm 2 of 2' }] }),
      });
      assert.equal(call2.status, 200);
      assert.equal(call2.headers.get('x-literoute-api'), 'api-good-1');

      const call3 = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kPool.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'overflow to api-good-2' }] }),
      });
      assert.equal(call3.status, 200);
      assert.equal(call3.headers.get('x-literoute-api'), 'api-good-2');

      // Test apiPool allowedModels filter: deepseek/deepseek-chat must skip api-good-1 and hit api-good-2
      const kAllowedRes = await fetch(`${appSrv.baseUrl}/api/keys`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          name: 'allowed-models-key',
          strategy: {
            type: 'ordered',
            models: ['or-multi/deepseek/deepseek-chat'],
            ignore_client_model: true,
          },
        }),
      });
      const kAllowed = (await kAllowedRes.json()).key;
      const allowedCall = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kAllowed.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'deepseek' }] }),
      });
      assert.equal(allowedCall.status, 200);
      assert.equal(allowedCall.headers.get('x-literoute-api'), 'api-good-2');

      // Test Level 1 round_robin rotation across two clean keys
      await fetch(`${appSrv.baseUrl}/api/providers/${orProv.id}`, {
        method: 'PATCH',
        headers: authHdr,
        body: JSON.stringify({
          primaryApiEnabled: false,
          providerStrategy: { type: 'round_robin', rotateOn429: true, rotateOnAuthError: true },
          apiPool: [
            { id: 'rr-a', label: 'RR Key A', apiKey: 'sk-or-good-1', enabled: true, priority: 1, weight: 1 },
            { id: 'rr-b', label: 'RR Key B', apiKey: 'sk-or-good-2', enabled: true, priority: 2, weight: 1 },
          ],
          retest: false,
        }),
      });

      const rr1 = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kPool.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'rr 1' }] }),
      });
      const rr2 = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kPool.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'rr 2' }] }),
      });
      assert.equal(rr1.status, 200);
      assert.equal(rr2.status, 200);
      assert.notEqual(rr1.headers.get('x-literoute-api'), rr2.headers.get('x-literoute-api'));

      // Level 2: apiSelections + latency_first strategy + PATCH /api/keys/:id persistence
      const kLevel2Res = await fetch(`${appSrv.baseUrl}/api/keys`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          name: 'level2-latency-key',
          strategy: {
            type: 'latency_first',
            providerIds: [orProv.id, fastProv.id],
            apiSelections: [{ providerId: orProv.id, apiId: 'rr-b' }],
            models: ['or-multi/z-ai/glm-5.3-flash', 'fast-host/z-ai/glm-5.3-flash'],
            ignore_client_model: true,
          },
        }),
      });
      assert.equal(kLevel2Res.status, 201);
      const kLevel2 = (await kLevel2Res.json()).key;

      // Seed faster latency for fast-host/z-ai/glm-5.3-flash vs slower or-multi/z-ai/glm-5.3-flash
      stratEnv.usage.record({
        requestId: 'seed-fast',
        keyId: kLevel2.id,
        keyName: kLevel2.name,
        providerId: fastProv.id,
        providerName: 'fast-host',
        model: 'z-ai/glm-5.3-flash',
        apiId: 'primary',
        latencyMs: 45,
        status: 'success',
      });
      stratEnv.usage.record({
        requestId: 'seed-or',
        keyId: kLevel2.id,
        keyName: kLevel2.name,
        providerId: orProv.id,
        providerName: 'or-multi',
        model: 'z-ai/glm-5.3-flash',
        apiId: 'rr-b',
        latencyMs: 650,
        status: 'success',
      });

      const latCall = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kLevel2.token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'pick fastest' }] }),
      });
      assert.equal(latCall.status, 200);
      assert.equal(latCall.headers.get('x-literoute-provider'), 'fast-host');

      // Level 3: Upstream host discovery API (GET /api/models/hosts) + Per-Model Rule with Targets & Host Routing
      const hostsRes = await fetch(
        `${appSrv.baseUrl}/api/models/hosts?modelId=${encodeURIComponent('z-ai/glm-5.3-flash')}`,
        { headers: authHdr }
      );
      assert.equal(hostsRes.status, 200);
      const hostsJson = await hostsRes.json();
      assert.equal(hostsJson.ok, true);
      assert.equal(hostsJson.upstreamDiscovered, true);
      assert.ok(hostsJson.upstreamHosts.some((h) => h.name === 'DeepInfra'));
      assert.ok(hostsJson.upstreamHosts.some((h) => h.name === 'Together'));
      assert.ok(hostsJson.liteRouteProviders.some((p) => p.providerName === 'or-multi'));
      assert.ok(hostsJson.liteRouteProviders.some((p) => p.providerName === 'fast-host'));

      // Update key via PATCH /api/keys/:id with Level-3 modelStrategies rule
      const patchKeyRes = await fetch(`${appSrv.baseUrl}/api/keys/${kLevel2.id}`, {
        method: 'PATCH',
        headers: authHdr,
        body: JSON.stringify({
          strategy: {
            type: 'cheapest',
            providerIds: [orProv.id, fastProv.id],
            apiSelections: [
              { providerId: orProv.id, apiId: 'rr-a' },
              { providerId: orProv.id, apiId: 'rr-b' },
              { providerId: fastProv.id, apiId: 'primary' },
            ],
            models: ['or-multi/z-ai/glm-5.3-flash', 'fast-host/z-ai/glm-5.3-flash'],
            ignore_client_model: true,
            modelStrategies: [
              {
                modelPattern: 'z-ai/glm-5.3-flash',
                strategyType: 'ordered',
                targets: [
                  { providerId: orProv.id, providerName: 'or-multi', apiId: 'rr-a' },
                  { providerId: fastProv.id, providerName: 'fast-host', apiId: 'primary' },
                ],
                hostRouting: {
                  mode: 'only',
                  hosts: ['DeepInfra', 'Together'],
                  sort: 'latency',
                  allowFallbacks: false,
                },
              },
            ],
          },
        }),
      });
      assert.equal(patchKeyRes.status, 200);
      const patchedKey = (await patchKeyRes.json()).key;
      assert.equal(patchedKey.strategy.modelStrategies.length, 1);
      assert.deepEqual(patchedKey.strategy.modelStrategies[0].hostRouting.hosts, ['DeepInfra', 'Together']);

      // Level-3 request #1 -> hits or-multi with exact API 'rr-a' ('sk-or-good-1') AND OpenRouter body.provider
      orMock.state.requestLog.length = 0;
      fastMock.state.requestLog.length = 0;
      const l3Res1 = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kLevel2.token}` },
        body: JSON.stringify({ model: 'z-ai/glm-5.3-flash', messages: [{ role: 'user', content: 'level3 primary' }] }),
      });
      assert.equal(l3Res1.status, 200);
      assert.equal(l3Res1.headers.get('x-literoute-provider'), 'or-multi');
      assert.equal(l3Res1.headers.get('x-literoute-api'), 'rr-a');
      const lastOrReq = orMock.state.requestLog[orMock.state.requestLog.length - 1];
      assert.equal(lastOrReq.apiKeyUsed, 'sk-or-good-1');
      assert.deepEqual(lastOrReq.body.provider, {
        only: ['DeepInfra', 'Together'],
        sort: 'latency',
        allow_fallbacks: false,
      });

      // Level-3 failover -> simulate or-multi failure on z-ai/glm-5.3-flash -> falls back to fast-host WITHOUT sending OpenRouter provider field
      orMock.state.failModels.add('z-ai/glm-5.3-flash');
      const l3Res2 = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kLevel2.token}` },
        body: JSON.stringify({ model: 'z-ai/glm-5.3-flash', messages: [{ role: 'user', content: 'level3 fallback' }] }),
      });
      orMock.state.failModels.delete('z-ai/glm-5.3-flash');
      assert.equal(l3Res2.status, 200);
      assert.equal(l3Res2.headers.get('x-literoute-provider'), 'fast-host');
      const lastFastReq = fastMock.state.requestLog[fastMock.state.requestLog.length - 1];
      assert.equal(lastFastReq.apiKeyUsed, 'sk-fast-ok');
      assert.equal(lastFastReq.body.provider, undefined);

      // Verify 3-level strategy UI elements exist in static dashboard files
      const indexHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
      const appJs = fs.readFileSync(path.join(process.cwd(), 'public', 'app.js'), 'utf8');
      assert.ok(indexHtml.includes('مدیریت API ها') && indexHtml.includes('openStrategyBuilderForCreate()'));
      assert.ok(indexHtml.includes('discoverHostsForRule') && indexHtml.includes('سطح ۱') && indexHtml.includes('سطح ۲') && indexHtml.includes('سطح ۳'));
      assert.ok(appJs.includes('apiSelections') && appJs.includes('modelStrategies') && appJs.includes('apiPool'));
    } finally {
      await appSrv.close();
      await orMock.stop();
      await fastMock.stop();
      fs.rmSync(stratEnv.dir, { recursive: true, force: true });
    }
  });

  await t.test('15. Curated Models, Upstream Hosts, Scheduled Fallback Strategies & Multi-Axis Usage Reporting', async () => {
    const env15 = createTempEnv();
    const orMock = createMockProviderServer({
      name: 'or-mock-15',
      expectedKeys: ['sk-or-valid-15'],
      models: [
        { id: 'z-ai/glm-5.3-flash', pricing: { prompt: '0.000001', completion: '0.000002' } },
        { id: 'deepseek/deepseek-chat', pricing: { prompt: '0.000002', completion: '0.000004' } },
        { id: 'm-assistant', free: true, pricing: { prompt: '0', completion: '0' } },
      ],
      modelEndpoints: {
        'z-ai/glm-5.3-flash': [
          { provider_name: 'DeepInfra', latency_last: 130, uptime_last_30m: 99.9, pricing: { prompt: '0.000001', completion: '0.000002' } },
          { provider_name: 'Together', latency_last: 220, uptime_last_30m: 99.4, pricing: { prompt: '0.0000012', completion: '0.0000022' } },
          { provider_name: 'Fireworks', latency_last: 175, uptime_last_30m: 99.7, pricing: { prompt: '0.0000011', completion: '0.0000021' } },
        ],
      },
    });

    const orSrv = await orMock.start(0);
    const appSrv = await startHttp(env15.app);

    try {
      // 1. Initial Setup
      await fetch(`${appSrv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          masterKey: env15.masterKey,
          provider: {
            preset: 'openrouter',
            name: 'openrouter',
            baseUrl: orSrv.baseUrl,
            apiKey: 'sk-or-valid-15',
            supportsHostRouting: true,
          },
          assistantModel: 'openrouter/m-assistant',
        }),
      });

      const authHdr = { 'Content-Type': 'application/json', 'X-Master-Key': env15.masterKey };

      // 2. Curated Models CRUD + Discover Hosts + Auto-sync to staticHosts
      const addModelRes = await fetch(`${appSrv.baseUrl}/api/models`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          modelId: 'z-ai/glm-5.3-flash',
          providerId: 'openrouter',
          contextLength: 128000,
          discoverHosts: true,
        }),
      });
      assert.equal(addModelRes.status, 201);
      const modelData = await addModelRes.json();
      assert.equal(modelData.model.modelId, 'z-ai/glm-5.3-flash');
      assert.ok(Array.isArray(modelData.model.hosts) && modelData.model.hosts.length >= 3);

      // Verify staticHosts got populated automatically
      const hostsRes = await fetch(`${appSrv.baseUrl}/api/hosts`, { headers: authHdr });
      assert.equal(hostsRes.status, 200);
      const hostList = (await hostsRes.json()).hosts;
      assert.ok(hostList.some((h) => h.name === 'DeepInfra'));
      assert.ok(hostList.some((h) => h.name === 'Fireworks'));

      // Test host sync endpoint
      const syncRes = await fetch(`${appSrv.baseUrl}/api/hosts/sync`, { method: 'POST', headers: authHdr });
      assert.equal(syncRes.status, 200);

      // 3. Smart Setup / Complete Input auto-curates model and hosts
      const completeRes = await fetch(`${appSrv.baseUrl}/api/chatconfig/complete-input`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          mode: 'new_key_agent',
          providerName: 'openrouter',
          baseUrl: orSrv.baseUrl,
          apiKey: 'sk-or-valid-15',
          targetModel: 'deepseek/deepseek-chat',
          keyName: 'agent-deepseek',
          customerName: 'Fintech Corp',
        }),
      });
      assert.equal(completeRes.status, 200);
      const completeData = await completeRes.json();
      assert.ok(completeData.curatedModel);
      assert.equal(completeData.curatedModel.modelId, 'deepseek/deepseek-chat');
      assert.equal(completeData.createdKey.customerName, 'Fintech Corp');

      // 4. First-Class Strategies CRUD & Time Schedule Fallback
      // Create Strategy B (Fallback target)
      const stratBRes = await fetch(`${appSrv.baseUrl}/api/strategies`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          name: 'strategy-night-fallback',
          strategy: {
            type: 'ordered',
            models: ['openrouter/z-ai/glm-5.3-flash'],
          },
        }),
      });
      assert.equal(stratBRes.status, 201);
      const stratB = (await stratBRes.json()).strategy;

      // Create Strategy A (Primary with expired/outside daily schedule)
      const now = new Date();
      const curH = now.getHours();
      // An interval that does not include current hour
      const startH = String((curH + 5) % 24).padStart(2, '0');
      const endH = String((curH + 6) % 24).padStart(2, '0');

      const stratARes = await fetch(`${appSrv.baseUrl}/api/strategies`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          name: 'strategy-daytime-primary',
          strategy: {
            type: 'latency_first',
            models: ['openrouter/z-ai/glm-5.3-flash'],
          },
          schedule: {
            enabled: true,
            dailyStart: `${startH}:00`,
            dailyEnd: `${endH}:00`,
          },
          fallbackStrategyId: stratB.id,
        }),
      });
      assert.equal(stratARes.status, 201);
      const stratA = (await stratARes.json()).strategy;

      // Issue customer key bound to Strategy A
      const custKeyRes = await fetch(`${appSrv.baseUrl}/api/keys`, {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          name: 'customer-strat-a-key',
          customerName: 'Retail Branch 1',
          strategyId: stratA.id,
        }),
      });
      assert.equal(custKeyRes.status, 201);
      const custKey = (await custKeyRes.json()).key;

      // 5. Send proxy request with Customer Key + Client Host + Consumer Headers
      const proxyCall1 = await fetch(`${appSrv.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${custKey.token}`,
          'X-Client-Host': 'workstation-node-9',
          'X-Consumer': 'Retail Branch 1',
        },
        body: JSON.stringify({
          model: 'auto',
          messages: [{ role: 'user', content: 'hello from branch 1' }],
        }),
      });
      assert.equal(proxyCall1.status, 200);

      // Verify proxy routed to Strategy B because Strategy A was out-of-schedule!
      const activeStratHeader = proxyCall1.headers.get('x-literoute-strategy');
      assert.ok(activeStratHeader === stratB.id || activeStratHeader === stratB.name);
      const fallbackFromHeader = proxyCall1.headers.get('x-literoute-fallback-from');
      assert.ok(fallbackFromHeader === stratA.id || fallbackFromHeader === stratA.name);

      // 6. Multi-Axis Usage Reporting Endpoint Tests
      // Group by Machine
      const machineRepRes = await fetch(`${appSrv.baseUrl}/api/usage/report?groupBy=machine`, { headers: authHdr });
      assert.equal(machineRepRes.status, 200);
      const machineRep = await machineRepRes.json();
      assert.ok(machineRep.grouped.some((g) => g.axisValue === 'workstation-node-9'));

      // Group by Consumer
      const consumerRepRes = await fetch(`${appSrv.baseUrl}/api/usage/report?groupBy=consumer`, { headers: authHdr });
      assert.equal(consumerRepRes.status, 200);
      const consumerRep = await consumerRepRes.json();
      assert.ok(consumerRep.grouped.some((g) => g.axisValue === 'Retail Branch 1'));

      // Group by Strategy
      const stratRepRes = await fetch(`${appSrv.baseUrl}/api/usage/report?groupBy=strategy`, { headers: authHdr });
      assert.equal(stratRepRes.status, 200);
      const stratRep = await stratRepRes.json();
      assert.ok(stratRep.grouped.some((g) => g.axisValue === stratB.id || g.axisValue === stratB.name));

      // CSV export for multi-axis report
      const csvRes = await fetch(`${appSrv.baseUrl}/api/usage/report/csv?groupBy=consumer`, { headers: authHdr });
      assert.equal(csvRes.status, 200);
      const csvText = await csvRes.text();
      assert.ok(csvText.includes('GroupAxis,TotalRequests'));
      assert.ok(csvText.includes('Retail Branch 1'));

      // 7. Static UI Assertions
      const indexHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
      const appJs = fs.readFileSync(path.join(process.cwd(), 'public', 'app.js'), 'utf8');
      assert.ok(indexHtml.includes('smartSetupModal'));
      assert.ok(indexHtml.includes('models-grid') && indexHtml.includes('filteredCuratedModels'));
      assert.ok(indexHtml.includes('hosts-grid') && indexHtml.includes('filteredStaticHosts'));
      assert.ok(indexHtml.includes('strategy-card') && indexHtml.includes('filteredStrategies'));
      assert.ok(indexHtml.includes('گزارش چندمحوره تماس‌های API'));

      assert.ok(appJs.includes('curatedModels') && appJs.includes('staticHosts') && appJs.includes('strategies'));
      assert.ok(appJs.includes('openSmartSetupModal') && appJs.includes('loadAxisReport'));
    } finally {
      await appSrv.close();
      await orMock.stop();
      fs.rmSync(env15.dir, { recursive: true, force: true });
    }
  });

  await t.test('16. Upstream Proxy: URL normalization, resolver semantics, settings persistence, per-provider override & UI wiring', async () => {
    // --- Unit: normalizeUpstreamProxyUrl ---
    assert.equal(normalizeUpstreamProxyUrl(''), '');
    assert.equal(normalizeUpstreamProxyUrl('  http://127.0.0.1:7890 '), 'http://127.0.0.1:7890');
    assert.equal(normalizeUpstreamProxyUrl('http://user:pass@10.0.0.5:8080'), 'http://user:pass@10.0.0.5:8080');
    assert.throws(() => normalizeUpstreamProxyUrl('socks5://127.0.0.1:1080'), /http یا https/);
    assert.throws(() => normalizeUpstreamProxyUrl('not a url'), /نامعتبر/);

    // --- Unit: resolveUpstreamProxyUrl semantics ---
    const globalOn = { upstreamProxy: { enabled: true, url: 'http://proxy-global:3128' } };
    assert.equal(resolveUpstreamProxyUrl({}, globalOn), 'http://proxy-global:3128');
    assert.equal(resolveUpstreamProxyUrl({}, { upstreamProxy: { enabled: false, url: 'http://proxy-global:3128' } }), '');
    assert.equal(resolveUpstreamProxyUrl({}, {}), '');
    assert.equal(resolveUpstreamProxyUrl({ proxyMode: 'direct' }, globalOn), '', 'direct bypasses global proxy');
    assert.equal(resolveUpstreamProxyUrl({ proxyMode: 'custom', proxyUrl: 'http://per-provider:9' }, globalOn), 'http://per-provider:9');
    assert.equal(resolveUpstreamProxyUrl({ proxyMode: 'custom', proxyUrl: 'http://per-provider:9' }, {}), 'http://per-provider:9');
    assert.throws(() => resolveUpstreamProxyUrl({ proxyMode: 'custom', proxyUrl: '' }, globalOn), /خالی است/);

    // --- Unit: describeUpstreamFailure unwraps the hidden cause chain ---
    const chained = new TypeError('fetch failed');
    chained.cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' });
    assert.ok(describeUpstreamFailure(chained).includes('ECONNREFUSED'), 'must unwrap err.cause');
    assert.equal(describeUpstreamFailure(new Error('no cause')), '', 'errors without a cause must yield an empty string');
    const agg = new TypeError('fetch failed');
    agg.cause = Object.assign(new Error('multiple failures'), { errors: [Object.assign(new Error('connect ETIMEDOUT 10.0.0.9:8080'), { code: 'ETIMEDOUT' })] });
    assert.ok(describeUpstreamFailure(agg).includes('ETIMEDOUT'), 'must descend into AggregateError.errors');

    // --- sanitizeProviderForApi masks proxy credentials ---
    const { sanitizeProviderForApi } = await import('../lib/providers.js');
    const sanitized = sanitizeProviderForApi({ proxyMode: 'custom', proxyUrl: 'http://alice:s3cret@10.0.0.9:8118', name: 'x', baseUrl: 'http://x/v1' });
    assert.equal(sanitized.proxyMode, 'custom');
    assert.ok(sanitized.proxyUrl.includes('••••'), 'proxy password must be masked');
    assert.ok(!sanitized.proxyUrl.includes('s3cret'), 'raw proxy password must never leak');
    const sanitizedNoAuth = sanitizeProviderForApi({ proxyMode: 'inherit', proxyUrl: '' });
    assert.equal(sanitizedNoAuth.proxyMode, 'inherit');
    assert.equal(sanitizedNoAuth.proxyUrl, '');

    // --- Settings API: enable global proxy pointing to a dead port ---
    const deadProxy = 'http://127.0.0.1:1';
    const setOn = await fetch(`${lr.baseUrl}/api/settings`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ upstreamProxy: { enabled: true, url: deadProxy } }),
    });
    assert.equal(setOn.status, 200);
    const stateOn = await (await fetch(`${lr.baseUrl}/api/state`, { headers: adminHeaders })).json();
    assert.equal(stateOn.settings.upstreamProxy.enabled, true);
    assert.equal(stateOn.settings.upstreamProxy.url, deadProxy);
    assert.equal(stateOn.defaultSettings.upstreamProxy.enabled, false);

    // Enabled without URL is rejected
    const setBad = await fetch(`${lr.baseUrl}/api/settings`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ upstreamProxy: { enabled: true, url: '' } }),
    });
    assert.equal(setBad.status, 400);

    // --- Provider discovery must be routed through the (dead) proxy → fails ---
    const addRes = await fetch(`${lr.baseUrl}/api/providers`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: 'proxied', preset: 'custom', baseUrl: m1.baseUrl, apiKey: 'sk-proxy-test-1' }),
    });
    assert.equal(addRes.status, 201);
    const added = await addRes.json();
    assert.equal(added.probeOk, false, 'discovery must fail while global proxy is a dead port');
    const provId = added.provider.id;

    // --- Per-provider override: direct bypasses global proxy → succeeds ---
    const patchDirect = await fetch(`${lr.baseUrl}/api/providers/${provId}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ proxyMode: 'direct', retest: true }),
    });
    assert.equal(patchDirect.status, 200);
    const directData = await patchDirect.json();
    assert.equal(directData.ok, true, 'proxyMode=direct must bypass the global proxy');

    // --- Per-provider custom proxy (dead) → fails even though URL differs ---
    const patchCustom = await fetch(`${lr.baseUrl}/api/providers/${provId}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:2', retest: true }),
    });
    assert.equal(patchCustom.status, 200);
    assert.equal((await patchCustom.json()).ok, false, 'custom dead proxy must fail');

    // --- E2E regression: a HEALTHY proxy must succeed (undici's own fetch + ProxyAgent).
    // Guards against Node's built-in fetch rejecting npm-undici dispatchers
    // ("InvalidArgumentError: invalid onRequestStart method" → opaque "fetch failed").
    const fwd = await startForwardProxy();
    try {
      const patchHealthy = await fetch(`${lr.baseUrl}/api/providers/${provId}`, {
        method: 'PATCH',
        headers: adminHeaders,
        body: JSON.stringify({ proxyMode: 'custom', proxyUrl: `http://127.0.0.1:${fwd.port}`, retest: true }),
      });
      assert.equal(patchHealthy.status, 200);
      const healthyData = await patchHealthy.json();
      assert.equal(
        healthyData.ok,
        true,
        `provider discovery must succeed through a healthy proxy${healthyData.ok ? '' : ` — error: ${healthyData.error}`}`
      );
      assert.ok(
        fwd.log.some((entry) => entry.startsWith('GET ')),
        'discovery traffic must actually flow through the proxy'
      );
    } finally {
      await new Promise((r) => fwd.server.close(r));
    }

    // --- Invalid inputs rejected ---
    const patchBogus = await fetch(`${lr.baseUrl}/api/providers/${provId}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ proxyMode: 'bogus' }),
    });
    assert.equal(patchBogus.status, 400);
    const patchSocks = await fetch(`${lr.baseUrl}/api/providers/${provId}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ proxyMode: 'custom', proxyUrl: 'socks5://127.0.0.1:1080' }),
    });
    assert.equal(patchSocks.status, 400);

    // --- Restore: inherit + global proxy disabled → succeeds again ---
    const offRes = await fetch(`${lr.baseUrl}/api/settings`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ upstreamProxy: { enabled: false, url: '' } }),
    });
    assert.equal(offRes.status, 200);
    const patchInherit = await fetch(`${lr.baseUrl}/api/providers/${provId}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ proxyMode: 'inherit', retest: true }),
    });
    assert.equal(patchInherit.status, 200);
    const inheritData = await patchInherit.json();
    assert.equal(inheritData.ok, true);
    assert.ok(inheritData.provider.models.length >= 4);

    // --- Wizard probe validates proxy input and routes the probe through it (fresh pre-setup instance) ---
    const env16 = createTempEnv();
    const lr16 = await startHttp(env16.app);
    try {
      const badProbe = await fetch(`${lr16.baseUrl}/api/auth/setup-probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({ preset: 'custom', name: 'p2', baseUrl: m1.baseUrl, apiKey: 'sk-x', upstreamProxy: { enabled: true, url: 'garbage' } }),
      });
      assert.equal(badProbe.status, 400);
      assert.ok((await badProbe.json()).error.message.includes('نامعتبر'));

      const deadProbe = await fetch(`${lr16.baseUrl}/api/auth/setup-probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({ preset: 'custom', name: 'p3', baseUrl: m1.baseUrl, apiKey: 'sk-y', upstreamProxy: { enabled: true, url: deadProxy } }),
      });
      assert.equal(deadProbe.status, 400);
      const deadData = await deadProbe.json();
      assert.equal(deadData.ok, false);
      assert.ok(/پروکسی|اتصال|network/i.test(`${deadData.error?.code} ${deadData.error?.message}`), 'probe must fail through the dead proxy');

      const goodProbe = await fetch(`${lr16.baseUrl}/api/auth/setup-probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({ preset: 'custom', name: 'p3', baseUrl: m1.baseUrl, apiKey: 'sk-y' }),
      });
      assert.equal(goodProbe.status, 200);
      assert.equal((await goodProbe.json()).ok, true);
    } finally {
      await lr16.close();
      fs.rmSync(env16.dir, { recursive: true, force: true });
    }

    // --- Static UI wiring ---
    const indexHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
    const loginHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'login.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(process.cwd(), 'public', 'app.js'), 'utf8');
    assert.ok(indexHtml.includes('upstreamProxy.enabled') && indexHtml.includes('set-upstream-proxy'));
    assert.ok(loginHtml.includes('wiz-upstream-proxy') && loginHtml.includes('buildWizardUpstreamProxy'));
    assert.ok(appJs.includes('upstreamProxy') && appJs.includes('proxyMode'));
  });

  await t.test('17. Command wizard: deterministic intent parsing, /commands/parse API & model directory (related models)', async () => {
    // --- Unit: parseCommand intents ---
    const { parseCommand } = await import('../lib/commands.js');
    const { extractModelFamily, filterRelatedModels } = await import('../lib/providers.js');
    const ctx = {
      providers: [{ id: 'prov-x', name: 'OpenRouter', preset: 'openrouter', enabled: true }],
      modelCatalog: [{ fullId: 'OpenRouter/z-ai/glm-5.3-flash', modelId: 'z-ai/glm-5.3-flash', isFree: true }],
    };

    const modelCmd = parseCommand('مدل z-ai/glm-5.3-flash رو از openrouter ثبت کن', ctx);
    assert.equal(modelCmd.intent, 'model');
    assert.equal(modelCmd.identity.value, 'z-ai/glm-5.3-flash');
    assert.deepEqual(modelCmd.missing, [], 'modelId + providerId must both be pre-picked');
    assert.equal(modelCmd.fields.find((f) => f.key === 'providerId').value, 'prov-x');

    const providerCmd = parseCommand('یک provider جدید برای deepseek اضافه کن با کلید sk-abc123XYZ456789012345', ctx);
    assert.equal(providerCmd.intent, 'provider');
    assert.equal(providerCmd.fields.find((f) => f.key === 'preset').value, 'deepseek');
    assert.ok(providerCmd.fields.find((f) => f.key === 'baseUrl').value.includes('api.deepseek.com'), 'preset default baseUrl is prefilled');
    assert.equal(providerCmd.fields.find((f) => f.key === 'apiKey').value, 'sk-abc123XYZ456789012345');
    assert.deepEqual(providerCmd.missing, []);

    const strategyCmd = parseCommand('استراتژی جدید ارزون بساز به اسم economic با بودجه 5 دلار', ctx);
    assert.equal(strategyCmd.intent, 'strategy');
    assert.equal(strategyCmd.fields.find((f) => f.key === 'name').value, 'economic');
    assert.equal(strategyCmd.fields.find((f) => f.key === 'type').value, 'cheapest');
    assert.equal(strategyCmd.fields.find((f) => f.key === 'max_cost').value, 5);
    assert.deepEqual(strategyCmd.missing, []);

    const proxyCmd = parseCommand('پروکسی خروجی رو روی http://127.0.0.1:7890 بذار', ctx);
    assert.equal(proxyCmd.intent, 'proxy');
    assert.equal(proxyCmd.fields.find((f) => f.key === 'url').value, 'http://127.0.0.1:7890');
    assert.deepEqual(proxyCmd.missing, []);
    assert.equal(parseCommand('یه چیزی یه جوری', ctx).intent, 'unknown');

    // A pasted model-page URL alone must be recognized as a model request
    const urlCmd = parseCommand('https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017', ctx);
    assert.equal(urlCmd.intent, 'model', 'model-page URL must map to model intent');
    assert.equal(urlCmd.modelPageUrl, 'https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017');
    assert.equal(urlCmd.fields.find((f) => f.key === 'modelId').value, 'deepseek/deepseek-v4.1-flash-1017');
    assert.equal(urlCmd.fields.find((f) => f.key === 'providerId').value, 'prov-x', 'OpenRouter provider must be auto-picked');
    assert.deepEqual(urlCmd.missing, []);

    const { parseModelPageUrl, applyProfilePrefill } = await import('../lib/model-resolver.js');
    assert.deepEqual(
      { author: parseModelPageUrl('https://openrouter.ai/models/z-ai/glm-5.3-flash').author, site: parseModelPageUrl('https://openrouter.ai/models/z-ai/glm-5.3-flash').site },
      { author: 'z-ai', site: 'openrouter' },
      'the /models/ page form must resolve too'
    );
    assert.equal(parseModelPageUrl('https://example.com/foo/bar'), null, 'non-model hosts are not model pages');

    const prefillFields = [
      { key: 'modelId', value: '' },
      { key: 'contextLength', value: 128000 },
      { key: 'promptPricePerMillion', value: 0 },
      { key: 'completionPricePerMillion', value: 0 },
      { key: 'isFree', value: false },
    ];
    applyProfilePrefill(prefillFields, {
      modelId: 'deepseek/deepseek-v4.1-flash-1017',
      contextLength: 1048576,
      isFree: false,
      endpoints: [{ providerName: 'Ambient', promptPerMillion: 0.05, completionPerMillion: 0.25 }],
    });
    assert.equal(prefillFields.find((f) => f.key === 'modelId').value, 'deepseek/deepseek-v4.1-flash-1017');
    assert.equal(prefillFields.find((f) => f.key === 'contextLength').value, 1048576);
    assert.equal(prefillFields.find((f) => f.key === 'promptPricePerMillion').value, 0.05);

    // --- Unit: resolveModelProfile against a mock endpoints API (no real network) ---
    const { resolveModelProfile } = await import('../lib/model-resolver.js');
    const { discoverModelHosts } = await import('../lib/providers.js');
    const resolverMock = createMockProviderServer({
      name: 'or-resolver',
      models: [{ id: 'acme/ultra-model', pricing: { prompt: '0.000001', completion: '0.000002' } }],
      modelEndpoints: {
        'acme/ultra-model': [
          { provider_name: 'CheapCo', context_length: 128000, pricing: { prompt: '0.0000001', completion: '0.0000002' }, latency_last_30m: { p50: 900 }, uptime_last_1d: 99.5, status: 0 },
          { provider_name: 'FastCo', context_length: 200000, pricing: { prompt: '0.000003', completion: '0.000004' }, latency_last_30m: { p50: 120 }, uptime_last_1d: 98.0, status: 0 },
        ],
        // OpenRouter serves free endpoints under their own ":free" slug, so a base-slug
        // query alone hides them. Both the wizard profile and host discovery must merge them.
        'acme/ultra-model:free': [
          { provider_name: 'FastCo', context_length: 200000, pricing: { prompt: '0', completion: '0' }, latency_last_30m: { p50: 300 }, uptime_last_1d: 97.0, status: 0 },
          { provider_name: 'FreeCo', context_length: 128000, pricing: { prompt: '0', completion: '0' }, latency_last_30m: { p50: 800 }, uptime_last_1d: 96.0, status: 0 },
        ],
      },
    });
    const rmInfo = await resolverMock.start(0);
    try {
      const profile = await resolveModelProfile({
        url: 'https://openrouter.ai/acme/ultra-model',
        config: {
          providers: [{ id: 'prov-or', name: 'or-resolver', preset: 'openrouter', baseUrl: `${rmInfo.baseUrl.replace(/\/v1$/, '')}/api/v1`, apiKey: '', enabled: true }],
          settings: { upstreamProxy: { enabled: false, url: '' } },
        },
      });
      assert.equal(profile.ok, true, profile.error || 'resolver must succeed against mock endpoints');
      assert.equal(profile.modelId, 'acme/ultra-model');
      assert.equal(profile.endpoints.length, 3, 'free-slug hosts must be merged into the list');
      assert.equal(profile.requestedVariant, null);
      const fastCo = profile.endpoints.find((e) => e.providerName === 'FastCo');
      assert.equal(fastCo.freeVariant, true, 'provider seen under :free must be flagged free-capable');
      assert.equal(fastCo.paidVariant, true, 'the same provider still offers paid');
      assert.equal(fastCo.isFree, false, 'a dual provider is not free-only');
      assert.equal(fastCo.promptPerMillion, 3, 'paid pricing must survive the merge');
      const freeCo = profile.endpoints.find((e) => e.providerName === 'FreeCo');
      assert.equal(freeCo.isFree, true);
      assert.equal(freeCo.promptPerMillion, 0);
      assert.equal(profile.endpoints[0].providerName, 'FreeCo', 'free-capable hosts sort first');
      assert.equal(profile.recommendations.cheapest, 'FreeCo', 'cheapest by effective (free-aware) cost');
      assert.equal(profile.recommendations.fastest, 'FastCo', 'fastest endpoint by latency');
      assert.equal(profile.recommendations.freeCount, 2);
      assert.equal(profile.recommendations.paidCount, 2);
      assert.equal(profile.summary.kind, 'model_profile');
      assert.ok(Array.isArray(profile.summary.nextSteps) && profile.summary.nextSteps.length > 0);

      // The ":free" page keeps the free preference through prefill
      const freeProfile = await resolveModelProfile({
        url: 'https://openrouter.ai/acme/ultra-model:free',
        config: {
          providers: [{ id: 'prov-or', name: 'or-resolver', preset: 'openrouter', baseUrl: `${rmInfo.baseUrl.replace(/\/v1$/, '')}/api/v1`, apiKey: '', enabled: true }],
          settings: { upstreamProxy: { enabled: false, url: '' } },
        },
      });
      assert.equal(freeProfile.ok, true, freeProfile.error || 'free page must resolve');
      assert.equal(freeProfile.requestedVariant, 'free');
      const freeFields = [{ key: 'modelId', value: '' }, { key: 'isFree', value: false }, { key: 'promptPricePerMillion', value: 9 }, { key: 'completionPricePerMillion', value: 9 }];
      applyProfilePrefill(freeFields, freeProfile.summary);
      assert.equal(freeFields.find((f) => f.key === 'modelId').value, 'acme/ultra-model:free');
      assert.equal(freeFields.find((f) => f.key === 'isFree').value, true);
      assert.equal(freeFields.find((f) => f.key === 'promptPricePerMillion').value, 0);

      // Host discovery for the base model must list the free providers too
      const discovered = await discoverModelHosts(
        { id: 'prov-or', name: 'or-resolver', preset: 'openrouter', baseUrl: `${rmInfo.baseUrl.replace(/\/v1$/, '')}/api/v1`, apiKey: '', enabled: true },
        'acme/ultra-model',
        4000
      );
      assert.equal(discovered.ok, true, 'discovery must succeed against the mock');
      const byName = new Map(discovered.hosts.map((h) => [h.name, h]));
      assert.equal(byName.size, 3, 'paid + free hosts merged by provider name');
      assert.equal(byName.get('FreeCo').freeVariant, true);
      assert.equal(byName.get('FreeCo').isFree, true);
      assert.equal(byName.get('FastCo').freeVariant, true);
      assert.equal(byName.get('FastCo').paidVariant, true);
    } finally {
      await resolverMock.stop();
    }

    // --- Unit: family extraction + related filtering ---
    assert.equal(extractModelFamily('z-ai/glm-5.3-flash:free'), 'glm');
    assert.equal(extractModelFamily('GLM-4.6'), 'glm');
    const related = filterRelatedModels(
      [
        { id: 'z-ai/glm-5.3-flash:free' },
        { id: 'thudm/glm-4.6', pricing: { prompt: '0', completion: '0' } },
        { id: 'deepseek/deepseek-chat-v3', pricing: { prompt: '0.001', completion: '0.002' } },
        'glm-4.5-air',
        { id: 'm-json' },
      ],
      'z-ai/glm-5.3-flash'
    );
    const relatedIds = related.map((r) => r.modelId);
    assert.ok(relatedIds.includes('thudm/glm-4.6'), 'same family from another vendor must be included');
    assert.ok(relatedIds.includes('glm-4.5-air'));
    assert.ok(!relatedIds.includes('deepseek/deepseek-chat-v3'), 'different family must be excluded');
    assert.ok(!relatedIds.includes('z-ai/glm-5.3-flash:free'), 'the model itself must be excluded');
    assert.ok(related.find((r) => r.modelId === 'thudm/glm-4.6').isFree === true, 'zero pricing counts as free');

    // --- API: /commands/parse ---
    const parseRes = await fetch(`${lr.baseUrl}/api/commands/parse`, {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'یک provider برای groq اضافه کن' }),
    });
    assert.equal(parseRes.status, 200);
    const parsedApi = await parseRes.json();
    assert.equal(parsedApi.intent, 'provider');
    assert.ok(parsedApi.fields.some((f) => f.key === 'apiKey'));
    assert.ok(parsedApi.context.providers.every((p) => typeof p.name === 'string' && p.name), 'provider options must not leak secrets');

    const parseNoAuth = await fetch(`${lr.baseUrl}/api/commands/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'x' }),
    });
    assert.ok([401, 403].includes(parseNoAuth.status), 'parse endpoint requires auth');

    const parseEmpty = await fetch(`${lr.baseUrl}/api/commands/parse`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(parseEmpty.status, 400);

    // --- API: model directory — related models from the live provider catalog ---
    const provsJson = await (await fetch(`${lr.baseUrl}/api/providers`, { headers: adminHeaders })).json();
    const mockProv = (provsJson.providers || []).find((p) => String(p.baseUrl || '').includes('127.0.0.1') && (p.models || []).length > 0);
    assert.ok(mockProv, 'a mock provider with discovered models must exist by scenario 17');

    const addRelatedModel = await fetch(`${lr.baseUrl}/api/models`, {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId: 'model-cheap-wizard', providerId: mockProv.id, discoverHosts: false }),
    });
    assert.equal(addRelatedModel.status, 201);
    const addedModel = (await addRelatedModel.json()).model;
    assert.ok(addedModel.id);

    const relatedRes = await fetch(`${lr.baseUrl}/api/models/${addedModel.id}/related`, { headers: adminHeaders });
    assert.equal(relatedRes.status, 200);
    const relatedApi = await relatedRes.json();
    assert.equal(relatedApi.ok, true);
    assert.equal(relatedApi.family, 'model');
    assert.equal(relatedApi.source, 'discovery', 'mock provider catalog must be discovered live');
    const apiRelatedIds = relatedApi.related.map((r) => r.modelId);
    assert.ok(apiRelatedIds.includes('model-expensive'), 'same-family sibling must be suggested');
    assert.ok(apiRelatedIds.includes('model-free'));
    assert.ok(!apiRelatedIds.includes('m-json'), 'different-family model must not be suggested');
    assert.ok(!apiRelatedIds.includes('model-cheap-wizard'), 'self must not appear');

    const relatedMissing = await fetch(`${lr.baseUrl}/api/models/does-not-exist/related`, { headers: adminHeaders });
    assert.equal(relatedMissing.status, 404);

    // --- UI wiring ---
    const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const wizardJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    assert.ok(indexHtml.includes('runCommandParse') && indexHtml.includes('openModelDirectory') && indexHtml.includes('cmdSubmitLabel'));
    assert.ok(wizardJs.includes('assistantMode') && wizardJs.includes('quickRegisterRelated') && wizardJs.includes('buildCmdPayload'));
  });

  await t.test('18. Playground probes for every routing level, read-only host records & per-host usage stats', async () => {
    const env18 = createTempEnv();
    const mock18 = createMockProviderServer({
      name: 'or-mock-18',
      expectedKeys: ['sk-or-valid-18'],
      models: [
        { id: 'z-ai/glm-5.3-flash', pricing: { prompt: '0.000001', completion: '0.000002' } },
        { id: 'deepseek/deepseek-chat', pricing: { prompt: '0.000002', completion: '0.000004' } },
      ],
      modelEndpoints: {
        'z-ai/glm-5.3-flash': [
          { provider_name: 'DeepInfra', latency_last: 130, uptime_last_30m: 99.9, pricing: { prompt: '0.000001', completion: '0.000002' } },
          { provider_name: 'Together', latency_last: 220, uptime_last_30m: 99.4, pricing: { prompt: '0.0000012', completion: '0.0000022' } },
        ],
      },
    });
    const orSrv18 = await mock18.start(0);
    const appSrv18 = await startHttp(env18.app);
    const hdr18 = { 'Content-Type': 'application/json', 'X-Master-Key': env18.masterKey };
    const noAuthHdr = { 'Content-Type': 'application/json' };
    const msg = [{ role: 'user', content: 'سلام، یک تست کوتاه' }];

    const runProbe = async (payload, headers = hdr18) => {
      const res = await fetch(`${appSrv18.baseUrl}/api/playground/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      return { status: res.status, data: await res.json() };
    };

    try {
      await fetch(`${appSrv18.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          masterKey: env18.masterKey,
          provider: {
            preset: 'openrouter',
            name: 'openrouter',
            baseUrl: orSrv18.baseUrl,
            apiKey: 'sk-or-valid-18',
            supportsHostRouting: true,
          },
          assistantModel: 'openrouter/z-ai/glm-5.3-flash',
        }),
      });

      const addModelRes = await fetch(`${appSrv18.baseUrl}/api/models`, {
        method: 'POST',
        headers: hdr18,
        body: JSON.stringify({ modelId: 'z-ai/glm-5.3-flash', providerId: 'openrouter', discoverHosts: true }),
      });
      assert.equal(addModelRes.status, 201);
      const curated = (await addModelRes.json()).model;
      assert.ok(curated.id.startsWith('mdl_'), 'curated records use an internal id');
      assert.equal(curated.modelId, 'z-ai/glm-5.3-flash', 'public model identifier must be kept for display');

      const hosts = (await (await fetch(`${appSrv18.baseUrl}/api/hosts`, { headers: hdr18 })).json()).hosts;
      const together = hosts.find((h) => h.name === 'Together');
      assert.ok(together, 'discovered hosts must exist');

      // Hosts are derived records: manual creation is gone, edits and sync remain.
      const manualHost = await fetch(`${appSrv18.baseUrl}/api/hosts`, {
        method: 'POST',
        headers: hdr18,
        body: JSON.stringify({ name: 'Hand Made Host' }),
      });
      assert.equal(manualHost.status, 404, 'manual host creation must no longer be routed');
      assert.equal((await (await fetch(`${appSrv18.baseUrl}/api/hosts/sync`, { method: 'POST', headers: hdr18 })).json()).ok, true);

      const stratRes = await fetch(`${appSrv18.baseUrl}/api/strategies`, {
        method: 'POST',
        headers: hdr18,
        body: JSON.stringify({ name: 'pg-strategy', strategy: { type: 'ordered', models: ['openrouter/z-ai/glm-5.3-flash'] } }),
      });
      assert.equal(stratRes.status, 201);
      const strategy = (await stratRes.json()).strategy;

      const keyRes = await fetch(`${appSrv18.baseUrl}/api/keys`, {
        method: 'POST',
        headers: hdr18,
        body: JSON.stringify({
          name: 'pg-customer-key',
          customerName: 'PG Corp',
          strategy: { type: 'cheapest', models: ['openrouter/z-ai/glm-5.3-flash'], max_cost: 5, rpm: 120 },
        }),
      });
      assert.equal(keyRes.status, 201);
      const customerKey = (await keyRes.json()).key;
      assert.ok(customerKey.token, 'admin sees the real token once');

      const providers = (await (await fetch(`${appSrv18.baseUrl}/api/providers`, { headers: hdr18 })).json()).providers;
      const orProv = providers.find((p) => p.name === 'openrouter');

      // --- Validation ---
      const unauth = await runProbe({ level: 'model', targetId: curated.id, messages: msg }, noAuthHdr);
      assert.equal(unauth.status, 401, 'playground probe requires admin auth');

      const noTarget = await runProbe({ level: 'model', messages: msg });
      assert.equal(noTarget.status, 400);
      assert.equal(noTarget.data.error.code, 'missing_target');

      const emptyMsgs = await runProbe({ level: 'model', targetId: curated.id, messages: [{ role: 'user', content: '   ' }] });
      assert.equal(emptyMsgs.status, 400);
      assert.equal(emptyMsgs.data.error.code, 'empty_messages');

      const badTarget = await runProbe({ level: 'model', targetId: 'mdl_missing', messages: msg });
      assert.equal(badTarget.status, 400);
      assert.equal(badTarget.data.error.code, 'probe_invalid');

      const bogusLevel = await runProbe({ level: 'galaxy', targetId: curated.id, messages: msg });
      assert.equal(bogusLevel.status, 400, 'an unknown level degrades to key + missing target, never a probe run');

      // --- The five levels all route through the real selection pipeline ---
      const levelRuns = {
        key: { level: 'key', targetId: customerKey.id },
        strategy: { level: 'strategy', targetId: strategy.id },
        model: { level: 'model', targetId: curated.id },
        provider: { level: 'provider', targetId: orProv.id, model: 'z-ai/glm-5.3-flash' },
        host: { level: 'host', targetId: together.id, model: 'z-ai/glm-5.3-flash' },
      };
      for (const [level, payload] of Object.entries(levelRuns)) {
        const run = await runProbe({ ...payload, messages: msg, maxTokens: 32 });
        assert.equal(run.status, 200, `${level} level probe must succeed: ${JSON.stringify(run.data.error || {})}`);
        assert.equal(run.data.ok, true);
        assert.equal(run.data.level, level);
        assert.ok(String(run.data.reply).length > 0, `${level} level must return model text`);
        assert.equal(run.data.meta.model, 'z-ai/glm-5.3-flash');
        assert.equal(run.data.meta.provider, 'openrouter');
        assert.ok(run.data.usage, `${level} level must report token usage`);
      }

      // The host level pins the upstream host, which is what the host panel reports on.
      const afterRuns = await (await fetch(`${appSrv18.baseUrl}/api/usage?days=30`, { headers: hdr18 })).json();
      assert.ok(Array.isArray(afterRuns.hostStats), 'analytics must expose per-host statistics');
      const togetherStat = afterRuns.hostStats.find((h) => h.host === 'Together');
      assert.ok(togetherStat, 'the host-level probe must be attributed to its host');
      assert.ok(togetherStat.requests >= 1);
      assert.equal(togetherStat.successRate, 100);
      assert.equal(typeof togetherStat.avgLatencyMs, 'number');
      assert.ok(togetherStat.models.includes('z-ai/glm-5.3-flash'));
      const sorted = afterRuns.hostStats.every((h, i, arr) => i === 0 || arr[i - 1].requests >= h.requests);
      assert.ok(sorted, 'host stats are ordered by traffic');

      // The host axis of the multi-axis report sees the same attribution.
      const hostReport = await (await fetch(`${appSrv18.baseUrl}/api/usage/report?groupBy=host&host=Together`, { headers: hdr18 })).json();
      assert.ok(hostReport.grouped.some((g) => g.axisValue === 'Together'));

      // A blocked host cannot be probed.
      const blockRes = await fetch(`${appSrv18.baseUrl}/api/hosts/${together.id}`, {
        method: 'PATCH',
        headers: hdr18,
        body: JSON.stringify({ blocked: true }),
      });
      assert.equal(blockRes.status, 200);
      const blockedRun = await runProbe({ level: 'host', targetId: together.id, model: 'z-ai/glm-5.3-flash', messages: msg });
      assert.equal(blockedRun.status, 400);
      assert.equal(blockedRun.data.error.code, 'probe_invalid');
      await fetch(`${appSrv18.baseUrl}/api/hosts/${together.id}`, {
        method: 'PATCH',
        headers: hdr18,
        body: JSON.stringify({ blocked: false }),
      });

      // A probe never burns the customer budget: the real key limits stay untouched.
      const keyAfter = (await (await fetch(`${appSrv18.baseUrl}/api/keys`, { headers: hdr18 })).json()).keys.find((k) => k.id === customerKey.id);
      assert.equal(keyAfter.strategy.max_cost, 5);
      assert.equal(keyAfter.strategy.rpm, 120);

      // --- Dashboard wiring ---
      const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
      const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
      assert.ok(indexHtml.includes('addCuratedModel()'), 'the add-model dialog must be wired to its handler');
      assert.ok(indexHtml.includes('x-show="addModelOpen"'), 'the add-model dialog markup must exist');
      assert.ok(indexHtml.includes('modelLabel(m)'), 'model cards show the public model id');
      assert.ok(indexHtml.includes('clearModelFilter()') && indexHtml.includes('modelCountLabel()'), 'a leftover filter must be visible and clearable');
      assert.ok(indexHtml.includes('clearHostFilter()') && indexHtml.includes('hostCountLabel()'), 'the host list must expose its filter state');
      assert.ok(indexHtml.includes('submitStrategyBuilder()') && indexHtml.includes('strategyBuilderSummary()'), 'the strategy builder must expose its submit footer');
      assert.ok(indexHtml.includes('playgroundCanSend()') && indexHtml.includes('playgroundBlockReason()'), 'the send button must be level-aware instead of hard-disabled');
      assert.ok(indexHtml.includes('openPlaygroundFor(') && appJs.includes('openPlaygroundFor(level'), 'entity cards must jump into the playground');
      assert.ok(appJs.includes('playgroundSendViaProbe') && appJs.includes('/api/playground/run'));
      assert.ok(appJs.includes('hostStatsFor(h)') && appJs.includes('loadHostStats'), 'the host panel renders usage statistics');
      assert.ok(!indexHtml.includes('addStaticHost') && !appJs.includes('addStaticHost'), 'hosts are no longer manually creatable');
    } finally {
      await appSrv18.close();
      await mock18.stop();
      fs.rmSync(env18.dir, { recursive: true, force: true });
    }
  });

  await t.test('19. Context-window routing: preemptive skip, overflow escalation, fail-fast & cross-strategy fallback', async () => {
    const env19 = createTempEnv();
    const mock19 = createMockProviderServer({
      name: 'or-mock-19',
      expectedKeys: ['sk-or-valid-19'],
      models: [
        { id: 'tiny/model', pricing: { prompt: '0.000001', completion: '0.000002' }, context_length: 2048 },
        { id: 'small/model', pricing: { prompt: '0.000002', completion: '0.000004' }, context_length: 8192 },
        { id: 'big/model', pricing: { prompt: '0.000004', completion: '0.000008' }, context_length: 256000 },
        { id: 'unknown/model', pricing: { prompt: '0.000003', completion: '0.000006' } },
      ],
      // small/model advertises 8192 but only really holds 4096, which is exactly
      // the stale-catalog situation the reactive path has to survive.
      contextLimits: { 'tiny/model': 2048, 'small/model': 4096 },
    });
    const orSrv19 = await mock19.start(0);
    const appSrv19 = await startHttp(env19.app);
    const hdr19 = { 'Content-Type': 'application/json', 'X-Master-Key': env19.masterKey };
    const bigPrompt = 'پ'.repeat(20000);

    const createKey = async (name, payload) => {
      const res = await fetch(`${appSrv19.baseUrl}/api/keys`, {
        method: 'POST',
        headers: hdr19,
        body: JSON.stringify({ name, ...payload }),
      });
      assert.equal(res.status, 201, `key ${name} must be created`);
      return (await res.json()).key;
    };
    const chat = async (token, content) => {
      const res = await fetch(`${appSrv19.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content }] }),
      });
      return { status: res.status, data: await res.json() };
    };
    const loadState = async () =>
      (await (await fetch(`${appSrv19.baseUrl}/api/state`, { headers: hdr19 })).json());

    try {
      await fetch(`${appSrv19.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LiteRoute' },
        body: JSON.stringify({
          masterKey: env19.masterKey,
          provider: {
            preset: 'openrouter',
            name: 'openrouter',
            baseUrl: orSrv19.baseUrl,
            apiKey: 'sk-or-valid-19',
          },
          assistantModel: 'openrouter/big/model',
        }),
      });

      // 1. Preemptive: a model that cannot hold the prompt is never called.
      mock19.state.requestLog.length = 0;
      const tinyFirst = await createKey('ctx-preemptive', {
        strategy: { type: 'ordered', models: ['openrouter/tiny/model', 'openrouter/big/model'] },
      });
      const oversized = await chat(tinyFirst.token, bigPrompt);
      assert.equal(oversized.status, 200);
      assert.equal(oversized.data.model, 'big/model', 'an oversized prompt must land on a model that can hold it');
      assert.ok(
        !mock19.state.requestLog.some((r) => r.model === 'tiny/model'),
        'a declared 2048-token window must not be offered a ~5000-token prompt'
      );
      const rerouted = (await loadState()).recentEvents.filter((e) => e.type === 'context_rerouted');
      assert.ok(rerouted.length > 0, 'the rerouting must be visible in the console');

      const normalRun = await chat(tinyFirst.token, 'یک کلمه');
      assert.equal(normalRun.status, 200);
      assert.equal(normalRun.data.model, 'tiny/model', 'context filtering must stay silent for small requests');

      // 2. Reactive: the upstream contradicts its own advertised window.
      const smallOnly = await createKey('ctx-overflow-only', {
        strategy: { type: 'ordered', models: ['openrouter/small/model'] },
      });
      const overflowed = await chat(smallOnly.token, bigPrompt);
      assert.equal(overflowed.status, 400, 'the upstream context error must reach the client');
      const orCircuit = (await loadState()).circuits.find((c) => c.providerName === 'openrouter');
      assert.equal(orCircuit.failures, 0, 'an oversized prompt is not evidence of an unhealthy provider');

      const smallThenBig = await createKey('ctx-escalate', {
        strategy: { type: 'ordered', models: ['openrouter/small/model', 'openrouter/big/model'] },
      });
      const escalatedRun = await chat(smallThenBig.token, bigPrompt);
      assert.equal(escalatedRun.status, 200);
      assert.equal(escalatedRun.data.model, 'big/model', 'the retry must move to a bigger window, not the same model');
      assert.ok(
        (await loadState()).recentEvents.some((e) => e.type === 'context_escalated'),
        'the overflow-driven switch must be reported'
      );

      // 3. Nothing in the key can hold it: fail fast instead of burning attempts.
      const tinyOnly = await createKey('ctx-impossible', {
        strategy: { type: 'ordered', models: ['openrouter/tiny/model'] },
      });
      const impossible = await chat(tinyOnly.token, bigPrompt);
      assert.equal(impossible.status, 400);
      assert.equal(impossible.data.error.code, 'context_too_large');
      assert.match(impossible.data.error.message, /context/);

      // 4. Undeclared windows are never blocked by metadata.
      const unknownKey = await createKey('ctx-unknown', {
        strategy: { type: 'ordered', models: ['openrouter/unknown/model'] },
      });
      const unknownRun = await chat(unknownKey.token, bigPrompt);
      assert.equal(unknownRun.status, 200, 'a model without a declared context window stays routable');

      // 5. The admin-configured strategy chain rescues the request.
      const wideRes = await fetch(`${appSrv19.baseUrl}/api/strategies`, {
        method: 'POST',
        headers: hdr19,
        body: JSON.stringify({ name: 'wide-strategy', strategy: { type: 'ordered', models: ['openrouter/big/model'] } }),
      });
      assert.equal(wideRes.status, 201);
      const wide = (await wideRes.json()).strategy;
      const narrowRes = await fetch(`${appSrv19.baseUrl}/api/strategies`, {
        method: 'POST',
        headers: hdr19,
        body: JSON.stringify({ name: 'narrow-strategy', strategy: { type: 'ordered', models: ['openrouter/tiny/model'] } }),
      });
      assert.equal(narrowRes.status, 201);
      const narrow = (await narrowRes.json()).strategy;
      const patchRes = await fetch(`${appSrv19.baseUrl}/api/strategies/${narrow.id}`, {
        method: 'PATCH',
        headers: hdr19,
        body: JSON.stringify({ fallbackStrategyId: wide.id }),
      });
      assert.equal(patchRes.status, 200);

      const chainedKey = await createKey('ctx-chain', { strategyId: narrow.id });
      const chainRun = await chat(chainedKey.token, bigPrompt);
      assert.equal(chainRun.status, 200, 'a fallback strategy holding a bigger window must rescue the request');
      assert.equal(chainRun.data.model, 'big/model');
      assert.ok(
        (await loadState()).recentEvents.some(
          (e) => e.type === 'context_rerouted' && String(e.message || '').includes('استراتژی جایگزین')
        ),
        'escalating outside the strategy must name the strategy it came from'
      );

      // Budgets and accounting stay with the original strategy.
      const chainReport = await (
        await fetch(`${appSrv19.baseUrl}/api/usage/report?groupBy=model&keyId=${chainedKey.id}`, { headers: hdr19 })
      ).json();
      assert.ok(
        chainReport.grouped.some((g) => g.axisValue === 'big/model' && g.successCount > 0),
        'the escalated call must be attributed to the model that answered'
      );
      assert.ok(
        !chainReport.grouped.some((g) => g.axisValue === 'tiny/model'),
        'a model dropped for lack of context must not appear in the ledger'
      );
    } finally {
      await appSrv19.close();
      await mock19.stop();
      fs.rmSync(env19.dir, { recursive: true, force: true });
    }
  });

  await t.test('20. Non-OpenRouter endpoints: pasted curl URL, unlisted curated model & reachable modal fields', async () => {
    const env20 = createTempEnv();
    const mock20 = createMockProviderServer({
      name: 'cdn-mock-20',
      expectedKeys: ['sk-cdn-20'],
      models: [{ id: 'listed/model', pricing: { prompt: '0.000001', completion: '0.000002' }, context_length: 32768 }],
    });
    const cdn20 = await mock20.start(0);
    const appSrv20 = await startHttp(env20.app);
    const hdr20 = { 'Content-Type': 'application/json', 'X-Master-Key': env20.masterKey };
    const unlistedModelId = 'deepseek-ai/deepseek-v4.1-flash-1017';

    try {
      // 1. The full curl URL collapses to its base path so the endpoint is not doubled.
      const provRes = await fetch(`${appSrv20.baseUrl}/api/providers`, {
        method: 'POST',
        headers: hdr20,
        body: JSON.stringify({
          preset: 'custom',
          name: 'cdn20',
          baseUrl: `${cdn20.baseUrl}/chat/completions`,
          apiKey: 'sk-cdn-20',
          authType: 'bearer',
        }),
      });
      assert.equal(provRes.status, 201);
      const provBody = await provRes.json();
      assert.equal(provBody.provider.preset, 'custom');
      assert.equal(
        provBody.provider.baseUrl,
        cdn20.baseUrl,
        'a pasted /chat/completions URL must be stored as the base URL'
      );
      assert.equal(provBody.probeOk, true, 'the custom endpoint must be reachable through /v1/models');

      // 1b. A public non-OpenRouter URL must never be saved under the openrouter
      // preset: it would run OpenRouter-only probes (/auth/key) against it.
      const mislabeledRes = await fetch(`${appSrv20.baseUrl}/api/providers`, {
        method: 'POST',
        headers: hdr20,
        body: JSON.stringify({
          preset: 'openrouter',
          name: 'mislabeled-20',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-any',
        }),
      });
      assert.equal(mislabeledRes.status, 201);
      const mislabeled = (await mislabeledRes.json()).provider;
      assert.equal(
        mislabeled.preset,
        'custom',
        'an openrouter preset with a foreign public URL must be saved as custom'
      );
      const privateOrRes = await fetch(`${appSrv20.baseUrl}/api/providers`, {
        method: 'POST',
        headers: hdr20,
        body: JSON.stringify({ preset: 'openrouter', name: 'or-private-20', baseUrl: cdn20.baseUrl }),
      });
      assert.equal(privateOrRes.status, 201);
      assert.equal(
        (await privateOrRes.json()).provider.preset,
        'openrouter',
        'private hosts keep the explicit preset (local OpenRouter-compatible clones)'
      );

      // 2. A curated model the endpoint does not advertise is still routable.
      const modelRes = await fetch(`${appSrv20.baseUrl}/api/models`, {
        method: 'POST',
        headers: hdr20,
        body: JSON.stringify({
          modelId: unlistedModelId,
          providerId: provBody.provider.id,
          contextLength: 163840,
          promptPricePerMillion: 0.25,
          completionPricePerMillion: 1,
          strategyType: 'ordered',
          discoverHosts: true,
        }),
      });
      assert.equal(modelRes.status, 201);
      const curated = (await modelRes.json()).model;
      assert.equal(curated.providerId, provBody.provider.id);

      const createKey = async (name, strategy) => {
        const res = await fetch(`${appSrv20.baseUrl}/api/keys`, {
          method: 'POST',
          headers: hdr20,
          body: JSON.stringify({ name, strategy }),
        });
        assert.equal(res.status, 201, `key ${name} must be created`);
        return (await res.json()).key;
      };
      const chat = async (token, model) => {
        const res = await fetch(`${appSrv20.baseUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: 'سلام' }] }),
        });
        return { status: res.status, data: await res.json() };
      };

      const pinnedKey = await createKey('cdn20-pinned', {
        type: 'ordered',
        models: [unlistedModelId],
        ignore_client_model: true,
      });
      mock20.state.requestLog.length = 0;
      const pinnedRun = await chat(pinnedKey.token, 'auto');
      assert.equal(pinnedRun.status, 200, JSON.stringify(pinnedRun.data));
      assert.equal(pinnedRun.data.model, unlistedModelId);
      const sent = mock20.state.requestLog[mock20.state.requestLog.length - 1];
      assert.equal(sent.endpoint, 'chat');
      assert.equal(sent.apiKeyUsed, 'sk-cdn-20', 'the custom provider key must authorize the upstream call');
      assert.equal(sent.hostRouting, null, 'host routing must stay out of non-OpenRouter payloads');

      // 3. Naming the model from the client resolves through the curated record.
      const openKey = await createKey('cdn20-open', { type: 'ordered', models: [unlistedModelId] });
      const namedRun = await chat(openKey.token, unlistedModelId);
      assert.equal(namedRun.status, 200, JSON.stringify(namedRun.data));
      assert.equal(namedRun.data.model, unlistedModelId);

      // 4. The add-model dialog must scroll and must offer the custom-site entry.
      const styleCss = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
      const panelRule = styleCss.slice(
        styleCss.indexOf('.modal-panel {'),
        styleCss.indexOf('.toast-stack {')
      );
      assert.ok(panelRule.includes('max-height'), 'modal panels must be height-capped');
      assert.ok(panelRule.includes('overflow-y: auto'), 'modal panels must scroll instead of overflowing');

      const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
      assert.ok(indexHtml.includes("value=\"__new__\""), 'the provider select must offer a new non-OpenRouter site');
      assert.ok(
        indexHtml.includes("modelForm.providerId === '__new__'"),
        'the inline base-URL/key fields must be tied to that option'
      );
      assert.ok(indexHtml.includes('addModelHostRoutingVisible()'), 'host options must hide for custom endpoints');

      const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
      assert.ok(appJs.includes('async ensureInlineProvider('), 'the model form must be able to create a provider');
      assert.ok(appJs.includes('inferPresetForUrl('), 'a typed URL must steer the preset away from openrouter');
      assert.ok(
        fs.readFileSync(new URL('../public/login.html', import.meta.url), 'utf8').includes('onWizardUrlInput()'),
        'the wizard base-URL field must re-infer the preset on input'
      );
      assert.equal(
        (appJs.match(/newProvider: \{ name: '', baseUrl: '', apiKey: '', authType: 'auto' \}/g) || []).length,
        2,
        'the inline provider form must be reset together with the model form'
      );

      // 5. A pasted curl is read by its explicit model field. The request URL's
      // own path must never become an org/model id, and an unregistered host must
      // not silently bind the model to another provider (OpenRouter).
      const { parseCommand } = await import('../lib/commands.js');
      const curl = [
        `curl --location '${cdn20.baseUrl}/api/v1/chat/completions' \\`,
        `--header 'authorization: Bearer <YOUR_SECRET_KEY_HERE>' \\`,
        `--header 'Content-Type: application/json' \\`,
        `--data '{"model": "${unlistedModelId}", "messages": []}'`,
      ].join('\n');
      const curlCtx = {
        providers: [{ id: 'or-20', name: 'openrouter', preset: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' }],
        modelCatalog: [],
      };
      const curlCmd = parseCommand(curl, curlCtx);
      assert.equal(curlCmd.intent, 'model');
      assert.equal(
        curlCmd.fields.find((f) => f.key === 'modelId').value,
        unlistedModelId,
        'the model must come from the explicit model field, never from the URL path'
      );
      assert.equal(
        curlCmd.fields.find((f) => f.key === 'providerId').value,
        '',
        'a URL for an unregistered host must not fall back to another provider'
      );
      assert.ok(
        !curlCmd.missing.includes('providerId'),
        'an unregistered host is created automatically, so it must not be reported missing'
      );
      assert.equal(
        curlCmd.fields.find((f) => f.key === 'baseUrl').value,
        `${cdn20.baseUrl}/api/v1`,
        'the auto-created provider must be built from the pasted base URL'
      );
      assert.ok(
        curlCmd.fields.find((f) => f.key === 'providerName').value,
        'the auto-created provider needs a host-derived name'
      );

      // 6. The provider's preset/name/baseUrl come from the pasted URL's host,
      // and a base64 key on its labeled line is picked up.
      const newProvCmd = parseCommand(
        `یک provider جدید برای ${cdn20.baseUrl}/api/v1/chat/completions اضافه کن\napi-key: +KTLZgC9B6KTr1u5ePknfQ==`,
        { providers: [], modelCatalog: [] }
      );
      assert.equal(newProvCmd.intent, 'provider');
      const newProvField = (k) => newProvCmd.fields.find((f) => f.key === k).value;
      assert.equal(newProvField('preset'), 'custom', 'an unlisted host is a custom provider, not OpenRouter/DeepSeek');
      assert.equal(newProvField('baseUrl'), `${cdn20.baseUrl}/api/v1`, 'the endpoint suffix is stripped');
      assert.equal(newProvField('apiKey'), '+KTLZgC9B6KTr1u5ePknfQ==', 'a labeled base64 key is recognized');
      assert.deepEqual(newProvCmd.missing, []);
    } finally {
      await appSrv20.close();
      await mock20.stop();
      fs.rmSync(env20.dir, { recursive: true, force: true });
    }
  });

  await t.test('21. A request URL is never accepted as a model id (assistant + catalog)', async () => {
    const { looksLikeWebAddress, providerNameFromUrl } = await import('../lib/model-resolver.js');
    assert.equal(looksLikeWebAddress('api-sf1-cdn.deploy.com/api'), true, 'a host/path is a web address');
    assert.equal(looksLikeWebAddress('https://api-sf1-cdn.deploy.com/api/v1'), true);
    assert.equal(looksLikeWebAddress('deepseek-ai/deepseek-v4.1-flash-1017'), false, 'org/slug stays a model');
    assert.equal(looksLikeWebAddress('meta-llama/llama-3.1-8b-instruct'), false);
    assert.equal(providerNameFromUrl('https://api-sf1-cdn.deploy.com/api/v1'), 'deploy');

    // The catalog refuses an address, whichever path submitted it.
    const { curateStaticModel } = await import('../lib/registry.js');
    const bareConfig = { providers: [], staticModels: [], staticHosts: [] };
    await assert.rejects(
      () => curateStaticModel(bareConfig, { modelId: 'api-sf1-cdn.deploy.com/api', discoverHosts: false }),
      /آدرس وب/,
      'curateStaticModel must reject a URL-shaped model id'
    );
    assert.equal((bareConfig.staticModels || []).length, 0, 'no catalog record is written for an address');

    // The assistant's deterministic extractor reads the curl's model field, names
    // the unlisted host "deploy" and keeps the endpoint out of the base URL.
    const { runConfigAssistant, validateProposal } = await import('../lib/config-assistant.js');
    const storage = {
      getConfig: () => ({ providers: [], keys: [], strategies: [], staticModels: [], settings: {} }),
    };
    const curl = [
      `curl --location 'https://api-sf1-cdn.deploy.com/api/v1/chat/completions' \\`,
      `--header 'authorization: Bearer <YOUR_SECRET_KEY_HERE>' \\`,
      `--header 'Content-Type: application/json' \\`,
      `--data '{"model": "deepseek-ai/deepseek-v4.1-flash-1017", "messages": []}'`,
      'api-key: +KTLZgC9B6KTr1u5ePknfQ==',
    ].join('\n');
    const assistant = await runConfigAssistant({ storage, message: curl });
    assert.equal(assistant.ok, true);
    assert.equal(assistant.proposal?.action, 'setup_agent', 'a full curl is handled without the LLM');
    assert.equal(assistant.proposal.payload.targetModel, 'deepseek-ai/deepseek-v4.1-flash-1017');
    assert.equal(assistant.proposal.payload.provider.name, 'deploy', 'provider name comes from the host, not the model org');
    assert.equal(assistant.proposal.payload.provider.preset, 'custom');
    assert.equal(assistant.proposal.payload.provider.baseUrl, 'https://api-sf1-cdn.deploy.com/api/v1');

    // A proposal carrying the URL as a model id is rejected (the repair prompt
    // then replaces it with the user's model field).
    const badProposal = {
      action: 'setup_agent',
      payload: {
        provider: { name: 'deploy', preset: 'custom', baseUrl: 'https://api-sf1-cdn.deploy.com/api/v1', apiKey: 'k' },
        key: { name: 'deploy-agent', models: ['deploy/api-sf1-cdn.deploy.com/api'] },
      },
      explanation_fa: 'x',
    };
    const v = validateProposal(badProposal, { providers: [], keys: [], settings: {} });
    assert.equal(v.valid, false);
    assert.ok(v.errors.some((e) => /آدرس وب/.test(e)), 'the URL model id must be reported');
  });
});



