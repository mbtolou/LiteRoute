import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { Storage } from './lib/storage.js';
import { AuthManager } from './lib/auth.js';
import { Monitor, CircuitBreaker } from './lib/monitor.js';
import { UsageTracker } from './lib/usage.js';
import { ProxyEngine } from './lib/proxy.js';
import { createAdminRouter } from './lib/admin.js';
import { createMockProviderServer } from './lib/mock.js';
import { getAppVersion } from './lib/version.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createLiteRouteApp(options = {}) {
  const storage = new Storage({
    configPath: options.configPath,
    dataDir: options.dataDir,
  });
  const auth = new AuthManager(storage, {
    masterKey: options.masterKey,
  });
  const monitor = new Monitor();
  const circuitBreaker = new CircuitBreaker(storage, monitor);
  const usage = new UsageTracker(storage);
  const proxy = new ProxyEngine({ storage, usage, monitor, circuitBreaker });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  // Health endpoint
  app.get('/health', (req, res) => {
    res.json({ ok: true, service: 'LiteRoute', version: getAppVersion() });
  });

  // Public OpenAI-compatible proxy routes (virtual key sk-lr-...)
  app.get('/v1/models', proxy.handleListModels());
  app.post('/v1/chat/completions', proxy.handleCompletions('chat'));
  app.post('/v1/completions', proxy.handleCompletions('completions'));

  // Admin & Auth API routes
  app.use(
    '/api',
    createAdminRouter({
      storage,
      auth,
      usage,
      monitor,
      circuitBreaker,
      proxy,
      // Pre-auth SSRF guard escape hatch for fully-local deployments (Ollama / LM Studio)
      allowPrivateUpstreams:
        options.allowPrivateUpstreams ??
        process.env.LITEROUTE_ALLOW_PRIVATE_TARGETS === '1',
    })
  );

  // Static dashboard & login pages
  const publicDir = path.join(__dirname, 'public');
  app.get('/login', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.sendFile(path.join(publicDir, 'login.html'));
  });
  app.get('/', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.sendFile(path.join(publicDir, 'index.html'));
  });
  app.use(express.static(publicDir, { index: false }));

  // JSON parse & fallback error handler (sanitized)
  app.use((err, req, res, next) => {
    console.error(`[server] ${req.method} ${req.originalUrl}:`, err);
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'invalid_json', message: 'ساختار JSON ارسالی نامعتبر است.' } });
    }
    if (res.headersSent) return next(err);
    return res.status(500).json({ error: { code: 'internal_error', message: 'خطای داخلی سرور رخ داد.' } });
  });

  return { app, storage, auth, monitor, circuitBreaker, usage, proxy };
}

function parseCliArgs(argv) {
  const args = { port: null, config: null, mock: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--port' && argv[i + 1]) {
      args.port = Number(argv[++i]);
    } else if (token.startsWith('--port=')) {
      args.port = Number(token.slice(7));
    } else if (token === '--config' && argv[i + 1]) {
      args.config = argv[++i];
    } else if (token.startsWith('--config=')) {
      args.config = token.slice(9);
    } else if (token === '--mock') {
      args.mock = true;
    }
  }
  return args;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2));
  const port = cli.port || Number(process.env.PORT) || 8787;
  const { app, auth } = createLiteRouteApp({ configPath: cli.config || undefined });

  const server = app.listen(port, '0.0.0.0', async () => {
    console.log('');
    console.log('======================================================');
    console.log('  LiteRoute — مسیریاب محلی هوش مصنوعی');
    console.log(`  آدرس داشبورد : http://localhost:${port}`);
    console.log(`  مسیر API     : http://localhost:${port}/v1`);
    console.log(`  Master Key   : ${auth.getMasterKey()}`);
    console.log('======================================================');
    console.log('');

    if (cli.mock) {
      const mock = createMockProviderServer();
      const mInfo = await mock.start(0);
      console.log(`  [Mock Provider] آماده روی: ${mInfo.baseUrl}`);
    }
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
