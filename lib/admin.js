import crypto from 'node:crypto';
import express from 'express';
import {
  ALLOWED_AUTH_TYPES,
  PROVIDER_PRESETS,
  assertPublicTargetUrl,
  createProviderRecord,
  discoverModelHosts,
  discoverProviderModels,
  extractModelFamily,
  filterRelatedModels,
  getProviderEffectiveApis,
  maskSecret,
  maskUrlPassword,
  normalizeApiPool,
  normalizeDefaultParams,
  normalizeExtraHeaders,
  normalizeHostRouting,
  normalizeProviderStrategy,
  pickRecommendedFreeModel,
  providerSupportsHostRouting,
  sanitizeProviderForApi,
  validateProviderUrl,
} from './providers.js';
import { buildModelCatalog, normalizeStrategyInput } from './strategies.js';
import { parseCommand } from './commands.js';
import { applyProfilePrefill, providerNameFromUrl, resolveModelProfile } from './model-resolver.js';
import {
  curateStaticModel,
  normalizeSchedule,
  normalizeStrategyRecord,
  resolveEffectiveStrategy,
  upsertStaticHost,
} from './registry.js';
import {
  applyConfigProposal,
  buildProviderTestReport,
  completeChatInputRequest,
  runConfigAssistant,
  runWizardGuidance,
  selectAssistantModel,
} from './config-assistant.js';
import { generateSnippets } from './snippets.js';
import { redactSecretsDeep } from './monitor.js';
import { DEFAULT_RETRY_POLICY, normalizeRetryPolicy } from './retry.js';
import { normalizeUpstreamProxyUrl } from './upstream.js';
import { getAppVersion } from './version.js';

const ALLOWED_PROXY_MODES = ['inherit', 'direct', 'custom'];

// Express 4 does not reject promises from async handlers — a throw inside an
// async route would crash the process instead of returning a 500.
function ah(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function maskVirtualToken(token) {
  return maskSecret(String(token || ''));
}

function maskHostKeysObject(hostKeys) {
  const out = {};
  for (const [host, val] of Object.entries(hostKeys || {})) {
    out[host] = val ? maskSecret(String(val)) : '';
  }
  return out;
}

function maskStrategySecrets(strategy) {
  if (!strategy || typeof strategy !== 'object') return strategy;
  const out = { ...strategy };
  if (out.apiKey) out.apiKey = maskSecret(out.apiKey);
  if (out.hostRouting && typeof out.hostRouting === 'object') {
    out.hostRouting = {
      ...out.hostRouting,
      hostKeys: maskHostKeysObject(out.hostRouting.hostKeys),
    };
  }
  if (Array.isArray(out.modelStrategies)) {
    out.modelStrategies = out.modelStrategies.map((rule) => {
      if (!rule || typeof rule !== 'object' || !rule.hostRouting) return rule;
      return { ...rule, hostRouting: { ...rule.hostRouting, hostKeys: maskHostKeysObject(rule.hostRouting.hostKeys) } };
    });
  }
  return out;
}

function maskModelRecordSecrets(model) {
  const out = { ...model };
  if (out.apiKey) out.apiKey = maskSecret(out.apiKey);
  if (out.hostRouting && typeof out.hostRouting === 'object') {
    out.hostRouting = {
      ...out.hostRouting,
      hostKeys: maskHostKeysObject(out.hostRouting.hostKeys),
    };
  }
  return out;
}

// A masked value round-tripped from the UI (`sk-...••••abcd`) keeps the stored secret
function resolveMaskedValue(incoming, prev) {
  const val = String(incoming ?? '').trim();
  if (!val) return '';
  if (val.includes('••••')) return String(prev || '').trim();
  return val;
}

function mergeMaskedHostKeys(prevRouting, incomingRouting) {
  if (!incomingRouting || typeof incomingRouting !== 'object') return incomingRouting;
  const inKeys = incomingRouting.hostKeys && typeof incomingRouting.hostKeys === 'object' ? incomingRouting.hostKeys : null;
  const prevKeys = prevRouting && typeof prevRouting.hostKeys === 'object' ? prevRouting.hostKeys : {};
  const next = { ...incomingRouting };
  if (inKeys) {
    const merged = { ...prevKeys };
    for (const [host, val] of Object.entries(inKeys)) {
      merged[host] = resolveMaskedValue(val, prevKeys[host]);
    }
    next.hostKeys = merged;
  } else {
    next.hostKeys = prevKeys;
  }
  return next;
}

function mergeMaskedStrategySecrets(prevStrategy, incomingStrategy) {
  const incoming = { ...incomingStrategy };
  if (typeof incoming.apiKey === 'string' && incoming.apiKey.includes('••••')) {
    incoming.apiKey = String(prevStrategy?.apiKey || '');
  }
  if (incoming.hostRouting !== undefined) {
    incoming.hostRouting = mergeMaskedHostKeys(prevStrategy?.hostRouting, incoming.hostRouting);
  }
  if (Array.isArray(incoming.modelStrategies)) {
    const prevRules = Array.isArray(prevStrategy?.modelStrategies) ? prevStrategy.modelStrategies : [];
    incoming.modelStrategies = incoming.modelStrategies.map((rule) => {
      if (!rule || typeof rule !== 'object' || rule.hostRouting === undefined) return rule;
      const prev = prevRules.find((r) => r && r.modelPattern === rule.modelPattern) || null;
      return { ...rule, hostRouting: mergeMaskedHostKeys(prev?.hostRouting, rule.hostRouting) };
    });
  }
  return incoming;
}

function matchesRequestOrigin(req) {
  const source = String(req.headers.origin || '').trim() || String(req.headers.referer || '').trim();
  if (!source) return false;
  try {
    const srcHost = new URL(source).host;
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    return Boolean(expectedHost) && srcHost === expectedHost;
  } catch {
    return false;
  }
}

function sanitizeSettingsForViewer(settings) {
  const out = { ...(settings || {}) };
  if (out.upstreamProxy && typeof out.upstreamProxy === 'object') {
    out.upstreamProxy = { ...out.upstreamProxy, url: out.upstreamProxy.url ? maskUrlPassword(out.upstreamProxy.url) : '' };
  }
  return out;
}

function formatPrice(perMillion) {
  const n = Number(perMillion);
  if (!Number.isFinite(n)) return 'نامشخص';
  if (n === 0) return 'رایگان ($0)';
  return `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
}

function sanitizeUpstreamProxyInput(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const url = String(raw.url || '').trim();
  if (Boolean(raw.enabled) && !url) {
    throw new Error('برای فعال‌سازی پروکسی خروجی، آدرس پروکسی الزامی است.');
  }
  const cleanUrl = url ? normalizeUpstreamProxyUrl(url) : '';
  return { enabled: Boolean(raw.enabled) && Boolean(cleanUrl), url: cleanUrl };
}

export function createAdminRouter({ storage, auth, usage, monitor, circuitBreaker, proxy, allowPrivateUpstreams = false }) {
  const router = express.Router();

  function isSetupCompleted() {
    const cfg = storage.getConfig();
    return auth.hasAnyUsers() || Boolean(cfg.setupCompleted) || cfg.providers.length > 0;
  }

  // Registering a model pasted from a real request (curl/SDK sample) must not
  // require a second trip to build its provider: an unknown base URL creates
  // one (named after its host, e.g. "deploy") and returns it.
  async function ensureProviderForBaseUrl(config, { baseUrl, providerName = '', apiKey = '' }) {
    const cleanUrl = validateProviderUrl(String(baseUrl || '').trim());
    const host = (() => {
      try {
        return new URL(cleanUrl).hostname.toLowerCase();
      } catch {
        return '';
      }
    })();
    const existing = (config.providers || []).find((p) => {
      try {
        return host && new URL(p.baseUrl).hostname.toLowerCase() === host;
      } catch {
        return false;
      }
    });
    if (existing) return existing;

    const cleanName = (s) => String(s || '').trim().replace(/[/\\]/g, '-').slice(0, 50);
    let name = cleanName(providerName) || providerNameFromUrl(cleanUrl);
    if ((config.providers || []).some((p) => String(p.name || '').toLowerCase() === name.toLowerCase())) {
      let i = 2;
      while ((config.providers || []).some((p) => String(p.name || '').toLowerCase() === `${name}-${i}`.toLowerCase())) i += 1;
      name = `${name}-${i}`;
    }

    const prov = createProviderRecord({
      name,
      preset: 'custom',
      baseUrl: cleanUrl,
      apiKey: String(apiKey || '').trim(),
      authType: 'auto',
    });
    const probe = await discoverProviderModels(prov, 7000, {
      publicUrl: config.settings?.publicUrl || '',
      settings: config.settings,
    });
    prov.lastCheckedAt = new Date().toISOString();
    prov.lastLatencyMs = probe.latencyMs;
    if (probe.ok) {
      prov.lastStatus = 'online';
      prov.models = probe.models;
      prov.lastError = null;
    } else {
      prov.lastStatus = 'error';
      prov.lastError = probe.error;
    }
    config.providers.push(prov);
    monitor.emit({
      type: 'provider_added',
      level: probe.ok ? 'success' : 'warning',
      provider: prov.name,
      latencyMs: probe.latencyMs,
      message: probe.ok
        ? `provider "${prov.name}" برای آدرس ${cleanUrl} خودکار ساخته شد (${prov.models.length} مدل).`
        : `provider "${prov.name}" برای آدرس ${cleanUrl} خودکار ساخته شد اما بررسی اولیه ناموفق بود: ${probe.error}`,
    });
    return prov;
  }

  // --- Public Auth Endpoints ---
  router.get('/auth/me', (req, res) => {
    const user = auth.resolveRequestUser(req);
    const hasUsers = auth.hasAnyUsers();
    const setupDone = isSetupCompleted();
    if (!user) {
      return res.json({
        authenticated: false,
        needsSetup: !setupDone,
        hasUsers,
        presets: !setupDone ? PROVIDER_PRESETS : undefined,
      });
    }
    return res.json({
      authenticated: true,
      needsSetup: false,
      hasUsers,
      user: { username: user.username, role: user.role },
    });
  });

  // One-time setup wizard probe (only allowed before initial setup completes)
  router.post('/auth/setup-probe', ah(async (req, res) => {
    if (isSetupCompleted()) {
      return res.status(403).json({
        error: { code: 'setup_locked', message: 'راه‌اندازی اولیه قبلاً انجام شده است.' },
      });
    }
    const rl = auth.checkRateLimit(`probe:${req.ip || 'unknown'}`, { max: 20, windowMs: 10 * 60 * 1000 });
    if (!rl.ok) {
      return res.status(429).json({
        error: { code: 'rate_limited', message: `تلاش‌های تست اتصال بیش از حد مجاز است. ${rl.retryAfterSec} ثانیه دیگر تلاش کنید.` },
      });
    }
    try {
      const {
        preset = 'openrouter',
        name,
        baseUrl,
        apiKey,
        authType = 'auto',
        siteUrl = '',
        appTitle = '',
        organization = '',
        extraHeaders = {},
        defaultParams = {},
        proxyMode = 'inherit',
        proxyUrl = '',
        upstreamProxy = {},
      } = req.body || {};
      if (!allowPrivateUpstreams && baseUrl) {
        await assertPublicTargetUrl(baseUrl);
      }
      const prov = createProviderRecord({
        name: name || (preset === 'openrouter' ? 'openrouter' : preset || 'custom'),
        preset,
        baseUrl,
        apiKey: apiKey || '',
        authType,
        siteUrl,
        appTitle,
        organization,
        extraHeaders,
        defaultParams,
        proxyMode,
        proxyUrl,
      });
      const publicUrl = storage.getConfig().settings?.publicUrl || '';
      // The wizard proxy is not persisted yet — probe with the settings it is about to save
      const probeSettings = {
        ...storage.getConfig().settings,
        upstreamProxy: sanitizeUpstreamProxyInput(upstreamProxy),
      };
      const probe = await discoverProviderModels(prov, 10000, { publicUrl, settings: probeSettings });
      if (!probe.ok) {
        const errStatus = probe.errorStatus >= 400 && probe.errorStatus < 500 ? probe.errorStatus : 400;
        return res.status(errStatus).json({
          ok: false,
          error: {
            code: probe.errorCode || 'probe_failed',
            needsReauth: Boolean(probe.needsReauth),
            message: probe.error || 'اتصال به سرویس برقرار نشد.',
          },
        });
      }
      const { recommended, freeModels } = pickRecommendedFreeModel(probe.models);
      return res.json({
        ok: true,
        latencyMs: probe.latencyMs,
        recommendedModel: recommended,
        freeModels: freeModels.slice(0, 120),
        allModelsCount: probe.models.length,
        allModels: probe.models.slice(0, 200),
      });
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_input', message: err.message } });
    }
  }));

  // One-time first-run admin bootstrap (locks automatically once completed)
  router.post('/auth/setup', ah(async (req, res) => {
    if (isSetupCompleted()) {
      return res.status(403).json({
        error: { code: 'setup_locked', message: 'حساب مدیر قبلاً ایجاد شده است. لطفاً وارد شوید.' },
      });
    }
    const rl = auth.checkRateLimit(`setup:${req.ip || 'unknown'}`, { max: 10, windowMs: 15 * 60 * 1000 });
    if (!rl.ok) {
      return res.status(429).json({
        error: { code: 'rate_limited', message: `تلاش‌های راه‌اندازی بیش از حد مجاز است. ${rl.retryAfterSec} ثانیه دیگر تلاش کنید.` },
      });
    }
    try {
      const { username, password, masterKey, provider, assistantModel, upstreamProxy } = req.body || {};
      let sessionUser = null;

      if (masterKey && typeof masterKey === 'string') {
        const verified = auth.authenticateCredentials({ masterKey });
        if (!verified) {
          return res.status(401).json({
            error: { code: 'invalid_credentials', message: 'کلید Master وارد شده معتبر نیست.' },
          });
        }
        sessionUser = verified;
      } else {
        sessionUser = auth.createUser({ username: username || 'admin', password, role: 'admin' });
      }

      const config = storage.getConfig();
      config.setupCompleted = true;

      // Persist the global upstream proxy BEFORE probing so the wizard probe already uses it
      if (upstreamProxy !== undefined) {
        config.settings.upstreamProxy = sanitizeUpstreamProxyInput(upstreamProxy);
      }

      let setupTestReport = null;
      if (provider && (provider.baseUrl || provider.preset)) {
        if (!allowPrivateUpstreams && provider.baseUrl) {
          await assertPublicTargetUrl(provider.baseUrl);
        }
        const prov = createProviderRecord({
          name: provider.name || provider.preset || 'openrouter',
          preset: provider.preset || 'openrouter',
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey || '',
          authType: provider.authType || 'auto',
          siteUrl: provider.siteUrl || '',
          appTitle: provider.appTitle || '',
          organization: provider.organization || '',
          extraHeaders: provider.extraHeaders || {},
          defaultParams: provider.defaultParams || {},
          proxyMode: provider.proxyMode || 'inherit',
          proxyUrl: provider.proxyUrl || '',
        });
        const probe = await discoverProviderModels(prov, 8000, { publicUrl: config.settings?.publicUrl || '', settings: config.settings });
        prov.lastCheckedAt = new Date().toISOString();
        prov.lastLatencyMs = probe.latencyMs;
        if (probe.ok) {
          prov.lastStatus = 'online';
          prov.models = probe.models;
        } else {
          prov.lastStatus = 'error';
          prov.lastError = probe.error;
        }
        if (!config.providers.some((p) => p.name === prov.name)) {
          config.providers.push(prov);
        }
        setupTestReport = buildProviderTestReport(prov, probe);
        if (assistantModel && String(assistantModel).trim()) {
          const cleanModel = String(assistantModel).trim();
          config.settings.assistantModel = cleanModel.includes('/') ? cleanModel : `${prov.name}/${cleanModel}`;
        } else if (probe.ok) {
          const { recommended } = pickRecommendedFreeModel(probe.models);
          if (recommended) {
            config.settings.assistantModel = recommended.fullId;
          }
        }
      }
      storage.saveConfig(config);

      const token = auth.createSession(sessionUser);
      res.setHeader('Set-Cookie', auth.buildSetCookieHeader(req, token));
      return res.status(201).json({
        ok: true,
        user: { username: sessionUser.username, role: sessionUser.role },
        ...(setupTestReport ? { testReport: setupTestReport } : {}),
      });
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_input', message: err.message } });
    }
  }));

  // Reset wipes all settings and accounts. It is reachable without authentication
  // only before initial setup, or from the bundled same-origin UI (custom header +
  // Origin/Referer matching Host), or with the master key / an admin session.
  router.post('/auth/reset', (req, res) => {
    const reqUser = auth.resolveRequestUser(req);
    const bodyMaster = req.body?.masterKey;
    const masterValid = Boolean(bodyMaster && auth.authenticateCredentials({ masterKey: bodyMaster }));
    const adminSession = Boolean(reqUser && reqUser.role === 'admin');
    const sameOriginUi =
      req.headers['x-requested-with'] === 'LiteRoute' && matchesRequestOrigin(req);
    const canReset = !isSetupCompleted() || sameOriginUi || masterValid || adminSession;

    if (!canReset) {
      return res.status(403).json({
        error: {
          code: 'csrf_check_failed',
          message: 'درخواست نامعتبر است. لطفاً از طریق دکمه‌ی ریست در صفحه اقدام کنید.',
        },
      });
    }
    const rl = auth.checkRateLimit(`reset:${req.ip || 'unknown'}`, { max: 6, windowMs: 15 * 60 * 1000 });
    if (!rl.ok) {
      return res.status(429).json({
        error: { code: 'rate_limited', message: `درخواست‌های ریست بیش از حد مجاز است. ${rl.retryAfterSec} ثانیه دیگر تلاش کنید.` },
      });
    }

    storage.resetAll();
    auth.sessions.clear();
    res.setHeader('Set-Cookie', auth.buildSetCookieHeader(req, '', true));
    monitor.emit({
      type: 'system_reset',
      level: 'warning',
      message: 'تنظیمات و حساب‌ها به حالت راه‌اندازی اولیه ریست شدند.',
    });
    return res.json({ ok: true });
  });

  router.post('/auth/login', (req, res) => {
    const { username, password, masterKey } = req.body || {};
    const bucket = `login:${req.ip || 'unknown'}`;
    const user = auth.authenticateCredentials({ username, password, masterKey });
    if (!user) {
      const rl = auth.checkRateLimit(bucket, { max: 8, windowMs: 15 * 60 * 1000 });
      if (!rl.ok) {
        return res.status(429).json({
          error: {
            code: 'rate_limited',
            message: `تلاش‌های ورود ناموفق بیش از حد مجاز است. لطفاً ${Math.max(1, Math.ceil(rl.retryAfterSec / 60))} دقیقه دیگر تلاش کنید.`,
          },
        });
      }
      return res.status(401).json({
        error: { code: 'invalid_credentials', message: 'نام کاربری، رمز عبور یا کلید Master نادرست است.' },
      });
    }
    auth.resetRateLimit(bucket);
    const token = auth.createSession(user);
    res.setHeader('Set-Cookie', auth.buildSetCookieHeader(req, token));
    return res.json({ ok: true, user: { username: user.username, role: user.role } });
  });

  router.post('/auth/logout', (req, res) => {
    const user = auth.resolveRequestUser(req);
    if (user && user.token) {
      auth.destroySession(user.token);
    }
    res.setHeader('Set-Cookie', auth.buildSetCookieHeader(req, '', true));
    return res.json({ ok: true });
  });

  // --- All routes below require authenticated session or master key ---
  router.use(auth.requireAuth());

  function buildStateResponse(req) {
    const config = storage.getConfig();
    const isViewer = req.user.role !== 'admin';
    const analytics = usage.getAnalytics(30, config);
    const catalog = buildModelCatalog(config.providers);
    const assistantCandidate = selectAssistantModel(config);

    const keysWithUsage = config.keys.map((k) => {
      const budget = analytics.keyBudgets.find((b) => b.keyId === k.id) || {
        todayTokens: 0,
        totalTokens: 0,
        totalCostUsd: 0,
        costPct: 0,
        tokensPct: 0,
        budgetAlert: false,
      };
      return {
        ...k,
        ...(isViewer ? { token: maskVirtualToken(k.token) } : {}),
        usage: budget,
      };
    });

    return {
      version: getAppVersion(),
      user: { username: req.user.username, role: req.user.role },
      masterKeyMasked: auth.getMaskedMasterKey(),
      masterKey: req.user.role === 'admin' ? auth.getMasterKey() : null,
      presets: PROVIDER_PRESETS,
      providers: config.providers.map(sanitizeProviderForApi),
      keys: keysWithUsage,
      curatedModels: (config.staticModels || []).map((m) => (isViewer ? maskModelRecordSecrets(m) : m)),
      staticHosts: config.staticHosts || [],
      strategies: (config.strategies || []).map((s) => ({
        ...s,
        ...(isViewer ? { strategy: maskStrategySecrets(s.strategy) } : {}),
        fallbackStrategyName: (config.strategies || []).find((x) => x.id === s.fallbackStrategyId)?.name || null,
        keys: config.keys
          .filter((k) => k.strategyId === s.id)
          .map((k) => (isViewer ? { ...k, token: maskVirtualToken(k.token) } : k)),
      })),
      settings: isViewer ? sanitizeSettingsForViewer(config.settings) : config.settings,
      defaultSettings: {
        publicUrl: '',
        assistantModel: '',
        circuitBreaker: { failureThreshold: 3, cooldownSeconds: 60 },
        defaultBudgetAlertPct: 80,
        retryPolicy: { ...DEFAULT_RETRY_POLICY },
        upstreamProxy: { enabled: false, url: '' },
      },
      effectiveAssistantModel: assistantCandidate ? assistantCandidate.fullId : null,
      catalog: catalog.map((c) => ({
        fullId: c.fullId,
        modelId: c.modelId,
        providerName: c.provider.name,
        isFree: c.isFree,
        pricingKnown: c.pricingKnown,
        unitCost: c.unitCost,
      })),
      circuits: circuitBreaker.getAllStates(config.providers),
      usageSummary: analytics.summary,
      analytics,
      recentEvents: monitor.getRecent(60),
      aiTraces: req.user.role === 'admin' ? monitor.getAiTraces(60) : [],
    };
  }

  router.get('/state', (req, res) => {
    return res.json(buildStateResponse(req));
  });

  // --- Providers ---
  router.get('/providers', (req, res) => {
    const config = storage.getConfig();
    return res.json({
      presets: PROVIDER_PRESETS,
      providers: config.providers.map(sanitizeProviderForApi),
    });
  });

  router.post('/providers', auth.requireAdmin(), ah(async (req, res) => {
    try {
      const {
        name,
        preset,
        baseUrl,
        apiKey,
        enabled,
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
      } = req.body || {};
      const config = storage.getConfig();
      if (config.providers.some((p) => p.name.toLowerCase() === String(name || '').trim().toLowerCase())) {
        return res.status(409).json({ error: { code: 'duplicate_provider', message: 'نام این provider تکراری است.' } });
      }
      const prov = createProviderRecord({
        name,
        preset,
        baseUrl,
        apiKey,
        enabled,
        primaryApiEnabled,
        supportsHostRouting,
        authType,
        siteUrl,
        appTitle,
        organization,
        extraHeaders,
        defaultParams,
        apiPool,
        providerStrategy,
        hostRouting,
        proxyMode,
        proxyUrl,
      });

      // Attempt immediate discovery
      const probe = await discoverProviderModels(prov, 7000, { publicUrl: config.settings?.publicUrl || '', settings: config.settings });
      prov.lastCheckedAt = new Date().toISOString();
      prov.lastLatencyMs = probe.latencyMs;
      if (probe.ok) {
        prov.lastStatus = 'online';
        prov.models = probe.models;
        prov.lastError = null;
      } else {
        prov.lastStatus = 'error';
        prov.lastError = probe.error;
      }

      config.providers.push(prov);
      storage.saveConfig(config);
      monitor.emit({
        type: 'provider_added',
        level: probe.ok ? 'success' : 'warning',
        provider: prov.name,
        latencyMs: probe.latencyMs,
        message: probe.ok
          ? `provider "${prov.name}" با ${prov.models.length} مدل متصل شد.`
          : `provider "${prov.name}" اضافه شد اما بررسی اولیه با خطا روبرو شد: ${probe.error}`,
      });

      return res.status(201).json({
        provider: sanitizeProviderForApi(prov),
        probeOk: probe.ok,
        probeError: probe.error || null,
        errorCode: probe.errorCode || null,
        needsReauth: Boolean(probe.needsReauth),
        testReport: buildProviderTestReport(prov, probe),
      });
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_provider', message: err.message } });
    }
  }));

  router.patch('/providers/:id', auth.requireAdmin(), ah(async (req, res) => {
    try {
      const config = storage.getConfig();
      const prov = config.providers.find((p) => p.id === req.params.id);
      if (!prov) {
        return res.status(404).json({ error: { code: 'not_found', message: 'provider یافت نشد.' } });
      }
      const {
        name,
        preset,
        baseUrl,
        apiKey,
        enabled,
        primaryApiEnabled,
        supportsHostRouting,
        authType,
        siteUrl,
        appTitle,
        organization,
        extraHeaders,
        defaultParams,
        providerStrategy,
        hostRouting,
        apiPool,
        retest,
        proxyMode,
        proxyUrl,
      } = req.body || {};

      let connectionChanged = false;

      if (name !== undefined && String(name).trim()) {
        const cleanName = String(name).trim();
        if (cleanName.length > 50 || /[/\\]/.test(cleanName)) {
          throw new Error('نام provider باید بین ۱ تا ۵۰ کاراکتر و بدون / یا \\ باشد.');
        }
        if (
          cleanName.toLowerCase() !== prov.name.toLowerCase() &&
          config.providers.some((p) => p.id !== prov.id && p.name.toLowerCase() === cleanName.toLowerCase())
        ) {
          return res.status(409).json({ error: { code: 'duplicate_provider', message: 'نام این provider تکراری است.' } });
        }
        prov.name = cleanName;
      }
      if (preset !== undefined && PROVIDER_PRESETS.some((p) => p.id === preset)) {
        if (prov.preset !== preset) connectionChanged = true;
        prov.preset = preset;
      }
      if (baseUrl !== undefined && String(baseUrl).trim()) {
        const nextUrl = validateProviderUrl(baseUrl);
        if (nextUrl !== prov.baseUrl) connectionChanged = true;
        prov.baseUrl = nextUrl;
      }
      if (apiKey !== undefined && String(apiKey).trim() !== '') {
        prov.apiKey = String(apiKey).trim();
        connectionChanged = true;
      }
      if (enabled !== undefined) prov.enabled = Boolean(enabled);
      if (primaryApiEnabled !== undefined) prov.primaryApiEnabled = Boolean(primaryApiEnabled);
      if (supportsHostRouting !== undefined) prov.supportsHostRouting = Boolean(supportsHostRouting);
      if (authType !== undefined) {
        const nextAuth = ALLOWED_AUTH_TYPES.includes(authType) ? authType : 'auto';
        if (nextAuth !== prov.authType) connectionChanged = true;
        prov.authType = nextAuth;
      }
      if (siteUrl !== undefined) {
        const nextSite = String(siteUrl || '').trim();
        if (nextSite !== (prov.siteUrl || '')) connectionChanged = true;
        prov.siteUrl = nextSite;
      }
      if (appTitle !== undefined) {
        const nextTitle = String(appTitle || '').trim();
        if (nextTitle !== (prov.appTitle || '')) connectionChanged = true;
        prov.appTitle = nextTitle;
      }
      if (organization !== undefined) {
        const nextOrg = String(organization || '').trim();
        if (nextOrg !== (prov.organization || '')) connectionChanged = true;
        prov.organization = nextOrg;
      }
      if (extraHeaders !== undefined) {
        prov.extraHeaders = normalizeExtraHeaders(extraHeaders);
        connectionChanged = true;
      }
      if (defaultParams !== undefined) {
        prov.defaultParams = normalizeDefaultParams(defaultParams);
      }
      if (proxyMode !== undefined || proxyUrl !== undefined) {
        const nextMode = proxyMode !== undefined ? String(proxyMode).trim() : (prov.proxyMode || 'inherit');
        if (!ALLOWED_PROXY_MODES.includes(nextMode)) {
          throw new Error('حالت پروکسی provider باید یکی از inherit، direct یا custom باشد.');
        }
        const nextUrl = proxyUrl !== undefined ? String(proxyUrl || '').trim() : (prov.proxyUrl || '');
        // A masked password round-tripped from the UI keeps the stored URL untouched
        const resolvedUrl = nextUrl.includes('••••') ? (prov.proxyUrl || '') : nextUrl;
        if (nextMode === 'custom') {
          if (!resolvedUrl) {
            throw new Error('برای حالت پروکسی سفارشی، آدرس پروکسی الزامی است.');
          }
          normalizeUpstreamProxyUrl(resolvedUrl);
        }
        if (nextMode !== (prov.proxyMode || 'inherit') || resolvedUrl !== (prov.proxyUrl || '')) {
          connectionChanged = true;
        }
        prov.proxyMode = nextMode;
        prov.proxyUrl = nextMode === 'custom' ? resolvedUrl : '';
      }
      if (providerStrategy !== undefined) {
        prov.providerStrategy = normalizeProviderStrategy(providerStrategy);
      }
      if (hostRouting !== undefined) {
        prov.hostRouting = mergeMaskedHostKeys(prov.hostRouting, normalizeHostRouting(hostRouting));
      }
      if (apiPool !== undefined) {
        const prevLen = Array.isArray(prov.apiPool) ? prov.apiPool.length : 0;
        prov.apiPool = normalizeApiPool(apiPool, prov.apiPool);
        if (!prov.apiKey && prevLen === 0 && prov.apiPool.length > 0 && (!prov.models || prov.models.length === 0)) {
          connectionChanged = true;
        }
      }

      if (connectionChanged || retest) {
        const probe = await discoverProviderModels(prov, 8000, { publicUrl: config.settings?.publicUrl || '', settings: config.settings });
        prov.lastCheckedAt = new Date().toISOString();
        prov.lastLatencyMs = probe.latencyMs;
        if (probe.ok) {
          prov.lastStatus = 'online';
          prov.models = probe.models;
          prov.lastError = null;
          circuitBreaker.recordSuccess(prov.id, prov.name);
        } else {
          prov.lastStatus = 'error';
          prov.lastError = probe.error;
        }
        storage.saveConfig(config);
        monitor.emit({
          type: 'provider_updated',
          level: probe.ok ? 'success' : 'warning',
          provider: prov.name,
          latencyMs: probe.latencyMs,
          message: probe.ok
            ? `تنظیمات "${prov.name}" ذخیره و اتصال با ${probe.models.length} مدل تأیید شد.`
            : `تنظیمات "${prov.name}" ذخیره شد اما تست اتصال ناموفق بود: ${probe.error}`,
        });
        return res.json({
          ok: probe.ok,
          latencyMs: probe.latencyMs,
          error: probe.error || null,
          errorCode: probe.errorCode || null,
          needsReauth: Boolean(probe.needsReauth),
          provider: sanitizeProviderForApi(prov),
          testReport: buildProviderTestReport(prov, probe),
        });
      }

      storage.saveConfig(config);
      return res.json({ ok: true, provider: sanitizeProviderForApi(prov) });
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_provider', message: err.message } });
    }
  }));

  router.delete('/providers/:id', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const prov = config.providers.find((p) => p.id === req.params.id);
    if (!prov) {
      return res.status(404).json({ error: { code: 'not_found', message: 'provider یافت نشد.' } });
    }
    config.providers = config.providers.filter((p) => p.id !== req.params.id);
    circuitBreaker.reset(req.params.id);
    storage.saveConfig(config);
    monitor.emit({
      type: 'provider_deleted',
      level: 'info',
      provider: prov.name,
      message: `provider "${prov.name}" حذف شد.`,
    });
    return res.json({ ok: true });
  });

  router.post('/providers/:id/test', auth.requireAdmin(), ah(async (req, res) => {
    const config = storage.getConfig();
    const prov = config.providers.find((p) => p.id === req.params.id);
    if (!prov) {
      return res.status(404).json({ error: { code: 'not_found', message: 'provider یافت نشد.' } });
    }
    const probe = await discoverProviderModels(prov, 8000, { publicUrl: config.settings?.publicUrl || '' });
    prov.lastCheckedAt = new Date().toISOString();
    prov.lastLatencyMs = probe.latencyMs;
    if (probe.ok) {
      prov.lastStatus = 'online';
      prov.models = probe.models;
      prov.lastError = null;
      circuitBreaker.recordSuccess(prov.id, prov.name);
    } else {
      prov.lastStatus = 'error';
      prov.lastError = probe.error;
    }
    storage.saveConfig(config);
    monitor.emit({
      type: 'provider_tested',
      level: probe.ok ? 'success' : 'error',
      provider: prov.name,
      latencyMs: probe.latencyMs,
      message: probe.ok
        ? `تست ${prov.name} موفق (${probe.models.length} مدل، ${probe.latencyMs}ms)`
        : `تست ${prov.name} ناموفق: ${probe.error}`,
    });
    return res.json({
      ok: probe.ok,
      latencyMs: probe.latencyMs,
      error: probe.error || null,
      errorCode: probe.errorCode || null,
      needsReauth: Boolean(probe.needsReauth),
      provider: sanitizeProviderForApi(prov),
      testReport: buildProviderTestReport(prov, probe),
    });
  }));

  // Discover LiteRoute providers & upstream hosts (e.g. OpenRouter endpoints) hosting a model
  router.get('/models/hosts', ah(async (req, res) => {
    const config = storage.getConfig();
    const rawModelId = String(req.query.modelId || '').trim();
    const providerId = String(req.query.providerId || '').trim();
    if (!rawModelId) {
      return res.status(400).json({ error: { code: 'missing_model', message: 'شناسه مدل (modelId) الزامی است.' } });
    }

    let cleanModelId = rawModelId;
    let hintedProvider = null;
    if (rawModelId.includes('/')) {
      const maybeProv = config.providers.find((p) => rawModelId.startsWith(`${p.name}/`));
      if (maybeProv) {
        hintedProvider = maybeProv;
        cleanModelId = rawModelId.slice(maybeProv.name.length + 1);
      }
    }

    const strippedReq = cleanModelId.replace(/:(?:free|beta|extended|thinking)$/i, '').toLowerCase();
    const tailReq = strippedReq.includes('/') ? strippedReq.split('/').pop() : strippedReq;

    const liteRouteProviders = [];
    for (const p of config.providers) {
      if (p.enabled === false) continue;
      const matchingModel = (p.models || []).find((m) => {
        const mid = String(m.id || '').toLowerCase();
        const midStripped = mid.replace(/:(?:free|beta|extended|thinking)$/i, '');
        const midTail = midStripped.includes('/') ? midStripped.split('/').pop() : midStripped;
        return mid === cleanModelId.toLowerCase() || midStripped === strippedReq || (tailReq && midTail === tailReq);
      });
      if (!matchingModel && (!hintedProvider || hintedProvider.id !== p.id) && p.id !== providerId) {
        continue;
      }
      const apis = getProviderEffectiveApis(p)
        .filter((a) => a.enabled !== false)
        .map((a) => ({
          id: a.id,
          label: a.label,
          priority: a.priority,
          weight: a.weight,
          rpm: a.rpm,
          hostRouting: a.hostRouting,
          hasKey: Boolean(a.apiKey),
          maskedKey: maskSecret(a.apiKey || ''),
        }));
      liteRouteProviders.push({
        providerId: p.id,
        providerName: p.name,
        preset: p.preset,
        supportsHostRouting: providerSupportsHostRouting(p),
        modelId: matchingModel?.id || cleanModelId,
        lastLatencyMs: p.lastLatencyMs ?? null,
        lastStatus: p.lastStatus || 'unknown',
        apis,
      });
    }

    const hostCapableProv =
      config.providers.find((p) => p.id === providerId && providerSupportsHostRouting(p)) ||
      (hintedProvider && providerSupportsHostRouting(hintedProvider) ? hintedProvider : null) ||
      config.providers.find((p) => p.enabled !== false && providerSupportsHostRouting(p)) ||
      hintedProvider ||
      config.providers.find((p) => p.enabled !== false && (p.models || []).some((m) => m.id === cleanModelId)) ||
      null;

    let upstreamHosts = [];
    let upstreamDiscovered = false;
    if (hostCapableProv && providerSupportsHostRouting(hostCapableProv)) {
      const discovery = await discoverModelHosts(hostCapableProv, cleanModelId, 6000, {
        publicUrl: config.settings?.publicUrl || '',
        settings: config.settings,
      });
      upstreamDiscovered = Boolean(discovery.ok);
      upstreamHosts = discovery.hosts || [];
    }

    return res.json({
      ok: true,
      modelId: cleanModelId,
      upstreamDiscovered,
      upstreamProviderName: hostCapableProv?.name || null,
      upstreamHosts,
      liteRouteProviders,
    });
  }));

  // --- Curated Static Models (first-class model catalog) ---
  router.get('/models', (req, res) => {
    const config = storage.getConfig();
    return res.json({ models: config.staticModels || [] });
  });

  router.post('/models', auth.requireAdmin(), ah(async (req, res) => {
    try {
      const body = req.body || {};
      const config = storage.getConfig();
      const hostRouting = { ...(body.hostRouting || {}) };
      if (body.apiKey !== undefined && hostRouting.modelApiKey === undefined) {
        hostRouting.modelApiKey = body.apiKey;
      }
      let autoProvider = null;
      if (!String(body.providerId || '').trim() && String(body.baseUrl || '').trim()) {
        autoProvider = await ensureProviderForBaseUrl(config, {
          baseUrl: body.baseUrl,
          providerName: body.providerName,
          apiKey: body.apiKey,
        });
      }
      const { record, discoveredHosts } = await curateStaticModel(config, {
        modelId: body.modelId,
        providerId: autoProvider ? autoProvider.id : body.providerId,
        provider: autoProvider,
        ownedBy: body.ownedBy,
        contextLength: body.contextLength,
        modality: body.modality,
        isFree: body.isFree,
        promptPricePerMillion: body.promptPricePerMillion,
        completionPricePerMillion: body.completionPricePerMillion,
        strategyType: body.strategyType,
        hostRouting,
        discoverHosts: body.discoverHosts !== false,
        publicUrl: config.settings?.publicUrl || '',
        source: 'manual',
      });
      storage.saveConfig(config);
      monitor.emit({
        type: 'model_curated',
        level: 'success',
        model: record.modelId,
        message: `مدل منتخب "${record.modelId}" به کاتالوگ اضافه شد (${discoveredHosts.length} میزبان بالادست کشف شد).`,
      });
      return res.status(201).json({
        ok: true,
        model: record,
        discoveredHosts,
        ...(autoProvider ? { provider: sanitizeProviderForApi(autoProvider) } : {}),
      });
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_model', message: err.message } });
    }
  }));

  router.patch('/models/:id', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const model = (config.staticModels || []).find((m) => m.id === req.params.id);
    if (!model) {
      return res.status(404).json({ error: { code: 'not_found', message: 'مدل منتخب یافت نشد.' } });
    }
    const body = req.body || {};
    if (body.ownedBy !== undefined) model.ownedBy = String(body.ownedBy || '').trim();
    if (body.contextLength !== undefined) model.contextLength = Number(body.contextLength) || 128000;
    if (body.modality !== undefined) model.modality = String(body.modality || 'text->text');
    if (body.isFree !== undefined) model.isFree = Boolean(body.isFree);
    if (body.promptPricePerMillion !== undefined) model.promptPricePerMillion = Number(body.promptPricePerMillion) || 0;
    if (body.completionPricePerMillion !== undefined) model.completionPricePerMillion = Number(body.completionPricePerMillion) || 0;
    if (body.strategyType !== undefined) model.strategyType = String(body.strategyType || 'ordered');
    if (body.apiKey !== undefined) {
      const prevKey = String(model.apiKey || '');
      model.apiKey = resolveMaskedValue(body.apiKey, prevKey);
    }
    if (body.hostRouting !== undefined) {
      const incoming = { ...(body.hostRouting || {}) };
      const prevKeys = (model.hostRouting && typeof model.hostRouting.hostKeys === 'object') ? model.hostRouting.hostKeys : {};
      const inKeys = incoming.hostKeys && typeof incoming.hostKeys === 'object' ? incoming.hostKeys : null;
      if (inKeys) {
        const merged = { ...prevKeys };
        for (const [host, val] of Object.entries(inKeys)) {
          merged[host] = resolveMaskedValue(val, prevKeys[host]);
        }
        incoming.hostKeys = merged;
      } else {
        incoming.hostKeys = prevKeys;
      }
      if (incoming.modelApiKey !== undefined) {
        model.apiKey = resolveMaskedValue(incoming.modelApiKey, model.apiKey || '');
        incoming.modelApiKey = model.apiKey;
      } else if (model.apiKey !== undefined) {
        incoming.modelApiKey = model.apiKey;
      }
      model.hostRouting = { ...model.hostRouting, ...incoming };
    }
    storage.saveConfig(config);
    return res.json({ ok: true, model });
  });

  router.post('/models/:id/discover-hosts', auth.requireAdmin(), ah(async (req, res) => {
    const config = storage.getConfig();
    const model = (config.staticModels || []).find((m) => m.id === req.params.id);
    if (!model) {
      return res.status(404).json({ error: { code: 'not_found', message: 'مدل منتخب یافت نشد.' } });
    }
    const prov = config.providers.find((p) => p.id === model.providerId) || null;
    const { record, discoveredHosts } = await curateStaticModel(config, {
      modelId: model.modelId,
      provider: prov,
      ownedBy: model.ownedBy,
      contextLength: model.contextLength,
      modality: model.modality,
      isFree: model.isFree,
      promptPricePerMillion: model.promptPricePerMillion,
      completionPricePerMillion: model.completionPricePerMillion,
      strategyType: model.strategyType,
      hostRouting: model.hostRouting,
      discoverHosts: true,
      publicUrl: config.settings?.publicUrl || '',
      source: 'manual',
    });
    storage.saveConfig(config);
    return res.json({ ok: true, model: record, discoveredHosts });
  }));

  router.delete('/models/:id', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const before = (config.staticModels || []).length;
    config.staticModels = (config.staticModels || []).filter((m) => m.id !== req.params.id);
    if (config.staticModels.length === before) {
      return res.status(404).json({ error: { code: 'not_found', message: 'مدل منتخب یافت نشد.' } });
    }
    storage.saveConfig(config);
    return res.json({ ok: true });
  });

  // --- Static Upstream Hosts (e.g. DeepInfra / Fireworks hosting a model) ---
  router.get('/hosts', (req, res) => {
    const config = storage.getConfig();
    return res.json({ hosts: config.staticHosts || [] });
  });

  // Hosts are derived records (discovered from a provider's upstream catalogue);
  // they are only edited for display, statistics and filtering.
  router.post('/hosts/sync', auth.requireAdmin(), ah(async (req, res) => {
    const config = storage.getConfig();
    const publicUrl = config.settings?.publicUrl || '';
    let synced = 0;
    for (const model of config.staticModels || []) {
      const prov = config.providers.find((p) => p.id === model.providerId) || null;
      if (!prov) continue;
      const discovery = await discoverModelHosts(prov, model.modelId, 6000, { publicUrl, settings: config.settings });
      if (!discovery.ok || !Array.isArray(discovery.hosts)) continue;
      for (const ep of discovery.hosts) {
        const name = String(ep?.provider_name || ep?.providerName || ep?.name || '').trim();
        if (!name) continue;
        upsertStaticHost(config, {
          name,
          preset: prov.preset,
          latencyMs: ep.latencyMs ?? null,
          modelId: model.modelId,
          source: 'discovered',
        });
        synced += 1;
      }
    }
    storage.saveConfig(config);
    monitor.emit({
      type: 'hosts_synced',
      level: 'success',
      message: `همگام‌سازی میزبان‌های بالادست انجام شد (${synced} میزبان از ${(config.staticModels || []).length} مدل منتخب).`,
    });
    return res.json({ ok: true, count: synced, hostsCount: (config.staticHosts || []).length });
  }));

  router.patch('/hosts/:id', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const host = (config.staticHosts || []).find((h) => h.id === req.params.id);
    if (!host) {
      return res.status(404).json({ error: { code: 'not_found', message: 'خدمات‌دهنده یافت نشد.' } });
    }
    const body = req.body || {};
    if (body.name !== undefined && String(body.name).trim()) host.name = String(body.name).trim();
    if (body.preset !== undefined) host.preset = String(body.preset || '').trim();
    if (body.baseLatencyMs !== undefined) host.baseLatencyMs = Number(body.baseLatencyMs) || 150;
    if (body.uptimePct !== undefined) host.uptimePct = Number(body.uptimePct) || 99.5;
    if (body.preferred !== undefined) host.preferred = Boolean(body.preferred);
    if (body.blocked !== undefined) host.blocked = Boolean(body.blocked);
    if (body.supportedModels !== undefined) {
      host.supportedModels = Array.isArray(body.supportedModels)
        ? body.supportedModels.map((s) => String(s).trim()).filter(Boolean)
        : [];
    }
    storage.saveConfig(config);
    return res.json({ ok: true, host });
  });

  router.delete('/hosts/:id', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const before = (config.staticHosts || []).length;
    config.staticHosts = (config.staticHosts || []).filter((h) => h.id !== req.params.id);
    if (config.staticHosts.length === before) {
      return res.status(404).json({ error: { code: 'not_found', message: 'خدمات‌دهنده یافت نشد.' } });
    }
    storage.saveConfig(config);
    return res.json({ ok: true });
  });

  // --- First-Class Strategies (customer keys are issued against these) ---
  router.get('/strategies', (req, res) => {
    const config = storage.getConfig();
    const isViewer = req.user.role !== 'admin';
    const list = (config.strategies || []).map((s) => ({
      ...s,
      ...(isViewer ? { strategy: maskStrategySecrets(s.strategy) } : {}),
      fallbackStrategyName: (config.strategies || []).find((x) => x.id === s.fallbackStrategyId)?.name || null,
      keys: config.keys
        .filter((k) => k.strategyId === s.id)
        .map((k) => (isViewer ? { ...k, token: maskVirtualToken(k.token) } : k)),
    }));
    return res.json({ strategies: list });
  });

  router.post('/strategies', auth.requireAdmin(), (req, res) => {
    try {
      const config = storage.getConfig();
      const record = normalizeStrategyRecord(req.body || {});
      if (record.fallbackStrategyId && !(config.strategies || []).some((s) => s.id === record.fallbackStrategyId)) {
        return res.status(400).json({ error: { code: 'invalid_fallback', message: 'استراتژی جایگزین یافت نشد.' } });
      }
      config.strategies = [...(config.strategies || []), record];
      storage.saveConfig(config);
      monitor.emit({
        type: 'strategy_created',
        level: 'success',
        message: `استراتژی "${record.name}" ایجاد شد (${record.strategy.type}).`,
      });
      return res.status(201).json({ ok: true, strategy: record });
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_strategy', message: err.message } });
    }
  });

  router.patch('/strategies/:id', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const strat = (config.strategies || []).find((s) => s.id === req.params.id);
    if (!strat) {
      return res.status(404).json({ error: { code: 'not_found', message: 'استراتژی یافت نشد.' } });
    }
    const body = req.body || {};
    if (body.name !== undefined && String(body.name).trim()) {
      // Header-safe name: strip control chars (CRLF injection into response headers)
      strat.name = String(body.name).trim().replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').slice(0, 80);
    }
    if (body.enabled !== undefined) strat.enabled = Boolean(body.enabled);
    if (body.sourceType !== undefined) strat.sourceType = String(body.sourceType || 'custom');
    if (body.strategy !== undefined) {
      const mergedStrategy = mergeMaskedStrategySecrets(strat.strategy, { ...strat.strategy, ...body.strategy });
      strat.strategy = normalizeStrategyInput(mergedStrategy, config.settings.defaultBudgetAlertPct);
    }
    if (body.schedule !== undefined) strat.schedule = normalizeSchedule(body.schedule);
    if (body.fallbackStrategyId !== undefined) {
      const fb = body.fallbackStrategyId ? String(body.fallbackStrategyId).trim() : null;
      if (fb) {
        if (fb === strat.id) {
          return res.status(400).json({ error: { code: 'invalid_fallback', message: 'استراتژی نمی‌تواند جایگزین خودش باشد.' } });
        }
        if (!(config.strategies || []).some((s) => s.id === fb)) {
          return res.status(400).json({ error: { code: 'invalid_fallback', message: 'استراتژی جایگزین یافت نشد.' } });
        }
      }
      strat.fallbackStrategyId = fb;
    }
    storage.saveConfig(config);
    return res.json({ ok: true, strategy: strat });
  });

  router.delete('/strategies/:id', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const before = (config.strategies || []).length;
    config.strategies = (config.strategies || []).filter((s) => s.id !== req.params.id);
    if (config.strategies.length === before) {
      return res.status(404).json({ error: { code: 'not_found', message: 'استراتژی یافت نشد.' } });
    }
    // Detach keys referencing the deleted strategy; their embedded snapshot keeps them working
    for (const k of config.keys) {
      if (k.strategyId === req.params.id) k.strategyId = null;
    }
    for (const s of config.strategies) {
      if (s.fallbackStrategyId === req.params.id) s.fallbackStrategyId = null;
    }
    storage.saveConfig(config);
    return res.json({ ok: true });
  });

  // --- Multi-Axis API Call Reporting ---
  function buildAxisReport(query) {
    return usage.getAxisReport({
      groupBy: query.groupBy,
      days: query.days,
      keyId: query.keyId,
      strategyId: query.strategyId,
      model: query.model,
      provider: query.provider,
      host: query.host,
      consumer: query.consumer,
      machine: query.machine,
      status: query.status,
    });
  }

  router.get('/usage/report', (req, res) => {
    const report = buildAxisReport(req.query);
    // Top-level fields for API consumers + nested `report` for the dashboard
    return res.json({ ok: true, ...report, report });
  });

  router.get('/usage/report/csv', (req, res) => {
    const report = buildAxisReport(req.query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="literoute-axis-report-${report.groupBy}.csv"`);
    return res.send(usage.axisReportCsv(report));
  });

  // --- Virtual Keys ---
  router.get('/keys', (req, res) => {
    const config = storage.getConfig();
    const isViewer = req.user.role !== 'admin';
    const analytics = usage.getAnalytics(30, config);
    const keys = config.keys.map((k) => ({
      ...k,
      ...(isViewer ? { token: maskVirtualToken(k.token) } : {}),
      usage: analytics.keyBudgets.find((b) => b.keyId === k.id) || null,
    }));
    return res.json({ keys });
  });

  router.post('/keys', auth.requireAdmin(), ah(async (req, res) => {
    try {
      const body = req.body || {};
      if (body.proposal) {
        const result = await applyConfigProposal({
          proposal: body.proposal,
          storage,
          monitor,
          circuitBreaker,
        });
        return res.status(201).json({ ok: true, key: result.createdKey || result.updatedKey || null, result });
      }

      const name = String(body.name || '').trim();
      if (!name) {
        return res.status(400).json({ error: { code: 'invalid_input', message: 'نام کلید مجازی الزامی است.' } });
      }
      const config = storage.getConfig();
      const strategyId = String(body.strategyId || '').trim();
      const strategyEntity = strategyId ? (config.strategies || []).find((s) => s.id === strategyId) : null;
      if (strategyId && !strategyEntity) {
        return res.status(400).json({ error: { code: 'invalid_strategy', message: 'استراتژی مورد نظر یافت نشد.' } });
      }
      const strategy = strategyEntity
        ? normalizeStrategyInput({ ...strategyEntity.strategy, ...(body.strategy || {}) }, config.settings.defaultBudgetAlertPct)
        : normalizeStrategyInput(body.strategy || body, config.settings.defaultBudgetAlertPct);
      const newKey = {
        id: `key_${crypto.randomBytes(6).toString('hex')}`,
        name,
        token: `sk-lr-${crypto.randomBytes(18).toString('hex')}`,
        enabled: body.enabled !== false,
        strategy,
        ...(strategyEntity ? { strategyId: strategyEntity.id, strategySnapshot: strategyEntity.strategy } : {}),
        customerName: String(body.customerName || '').trim(),
        createdAt: new Date().toISOString(),
      };
      config.keys.push(newKey);
      storage.saveConfig(config);
      monitor.emit({
        type: 'key_created',
        level: 'success',
        keyName: newKey.name,
        message: `کلید مجازی "${newKey.name}" با استراتژی ${strategyEntity ? `"${strategyEntity.name}"` : strategy.type} ایجاد شد.`,
      });
      return res.status(201).json({ key: newKey });
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_key', message: err.message } });
    }
  }));

  router.patch('/keys/:id', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const key = config.keys.find((k) => k.id === req.params.id);
    if (!key) {
      return res.status(404).json({ error: { code: 'not_found', message: 'کلید مجازی یافت نشد.' } });
    }
    const body = req.body || {};
    if (body.name !== undefined && String(body.name).trim()) {
      key.name = String(body.name).trim().replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').slice(0, 80);
    }
    if (body.enabled !== undefined) key.enabled = Boolean(body.enabled);
    if (body.customerName !== undefined) key.customerName = String(body.customerName || '').trim();
    if (body.strategy) {
      key.strategy = normalizeStrategyInput(
        mergeMaskedStrategySecrets(key.strategy, { ...key.strategy, ...body.strategy }),
        config.settings.defaultBudgetAlertPct
      );
    }
    storage.saveConfig(config);
    monitor.emit({
      type: 'key_updated',
      level: 'info',
      keyName: key.name,
      message: `کلید "${key.name}" به‌روزرسانی شد (${key.enabled ? 'فعال' : 'غیرفعال'}).`,
    });
    return res.json({ key });
  });

  router.delete('/keys/:id', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const key = config.keys.find((k) => k.id === req.params.id);
    if (!key) {
      return res.status(404).json({ error: { code: 'not_found', message: 'کلید مجازی یافت نشد.' } });
    }
    config.keys = config.keys.filter((k) => k.id !== req.params.id);
    storage.saveConfig(config);
    monitor.emit({
      type: 'key_deleted',
      level: 'info',
      keyName: key.name,
      message: `کلید مجازی "${key.name}" حذف شد.`,
    });
    return res.json({ ok: true });
  });

  router.post('/keys/:id/test', auth.requireAdmin(), ah(async (req, res) => {
    const config = storage.getConfig();
    const key = config.keys.find((k) => k.id === req.params.id);
    if (!key) {
      return res.status(404).json({ error: { code: 'not_found', message: 'کلید مجازی یافت نشد.' } });
    }
    if (key.enabled === false) {
      return res.status(400).json({ error: { code: 'key_disabled', message: 'کلید غیرفعال است.' } });
    }
    const testBody = {
      model: key.strategy.ignore_client_model ? 'auto' : key.strategy.models?.[0] || 'auto',
      messages: [{ role: 'user', content: 'سلام! فقط بگو تست موفق بود.' }],
      max_tokens: 32,
    };
    const result = await proxy.executeCompletion({ key, config, body: testBody, endpointType: 'chat' });
    if (result.error) {
      return res.status(result.status || 502).json({ ok: false, error: result.error });
    }
    return res.json({
      ok: true,
      meta: result.meta,
      reply: result.data?.choices?.[0]?.message?.content || '',
    });
  }));

  // --- Playground: end-to-end test of a single routing level ---
  // A probe key is assembled for the requested level (virtual key, strategy
  // entity, curated model, provider or upstream host) and run through the real
  // proxy path, so the answer shows exactly what that level resolves to.
  const PLAYGROUND_LEVELS = ['key', 'strategy', 'model', 'provider', 'host'];
  const PROBE_BILLING = { id: 'probe_local', name: 'آزمایش داخلی (Playground)', customerName: '' };

  function sanitizeProbeMessages(rawMessages) {
    const roles = new Set(['system', 'user', 'assistant']);
    const out = [];
    for (const m of Array.isArray(rawMessages) ? rawMessages : []) {
      if (!m || typeof m !== 'object') continue;
      const role = String(m.role || '');
      const content = String(m.content ?? '').trim();
      if (!roles.has(role) || !content) continue;
      out.push({ role, content: content.slice(0, 20_000) });
      if (out.length >= 20) break;
    }
    return out;
  }

  function buildProbeStrategy({ config, level, targetId, model }) {
    const cleanModel = String(model || '').trim().slice(0, 200);
    const nameOf = (p) => String(p?.name || '').trim();

    if (level === 'strategy') {
      const entity = (config.strategies || []).find((s) => s.id === targetId);
      if (!entity) return { error: 'استراتژی انتخابی یافت نشد.' };
      return {
        probe: { ...PROBE_BILLING, strategyId: entity.id, strategy: entity.strategy || {} },
        label: `استراتژی «${entity.name}»`,
      };
    }

    if (level === 'model') {
      const record = (config.staticModels || []).find((m) => m.id === targetId || m.modelId === targetId);
      if (!record) return { error: 'مدل منتخب یافت نشد.' };
      const prov = config.providers.find((p) => p.id === record.providerId) || null;
      // Provider-qualified spec guarantees the candidate resolves even when the
      // model is not (yet) in the provider catalog snapshot.
      const spec = prov ? `${nameOf(prov)}/${record.modelId}` : record.modelId;
      return {
        probe: {
          ...PROBE_BILLING,
          strategyId: null,
          strategy: {
            type: record.strategyType || 'ordered',
            models: [spec],
            providerIds: prov ? [prov.id] : [],
            hostRouting: record.hostRouting || {},
            ignore_client_model: true,
          },
        },
        label: `مدل «${record.modelId}»`,
      };
    }

    if (level === 'provider') {
      const prov = config.providers.find((p) => p.id === targetId || nameOf(p) === targetId);
      if (!prov) return { error: 'Provider انتخابی یافت نشد.' };
      const spec = cleanModel
        ? (cleanModel.includes('/') ? cleanModel : `${nameOf(prov)}/${cleanModel}`)
        : '';
      return {
        probe: {
          ...PROBE_BILLING,
          strategyId: null,
          strategy: {
            type: 'ordered',
            models: spec ? [spec] : [],
            providerIds: [prov.id],
            ignore_client_model: Boolean(spec),
          },
        },
        label: `Provider «${nameOf(prov)}»`,
      };
    }

    if (level === 'host') {
      const host = (config.staticHosts || []).find((h) => h.id === targetId || h.name === targetId);
      if (!host) return { error: 'خدمات‌دهنده (میزبان) انتخابی یافت نشد.' };
      if (host.blocked) return { error: `میزبان «${host.name}» مسدود است؛ ابتدا مسدودی را بردارید.` };
      const provs = config.providers.filter(
        (p) => p.enabled !== false && (!host.preset || p.preset === host.preset)
      );
      if (provs.length === 0) return { error: 'provider فعالی برای این میزبان پیدا نشد.' };
      const first = provs[0];
      const hostModel =
        cleanModel ||
        (host.supportedModels || []).find((m) => String(m).includes('/')) ||
        '';
      const spec = hostModel
        ? (hostModel.includes('/') && provs.some((p) => nameOf(p) === hostModel.split('/')[0])
            ? hostModel
            : `${nameOf(first)}/${hostModel}`)
        : '';
      return {
        probe: {
          ...PROBE_BILLING,
          strategyId: null,
          strategy: {
            type: 'ordered',
            models: spec ? [spec] : [],
            providerIds: provs.map((p) => p.id),
            hostRouting: {
              mode: 'only',
              hosts: [host.name],
              ignore: [],
              sort: 'price',
              allowFallbacks: false,
              hostKeys: {},
            },
            ignore_client_model: Boolean(spec),
          },
        },
        label: `میزبان «${host.name}»`,
      };
    }

    // level === 'key'
    const key = config.keys.find((k) => k.id === targetId);
    if (!key) return { error: 'کلید مجازی انتخابی یافت نشد.' };
    if (key.enabled === false) return { error: 'این کلید مجازی غیرفعال است.' };
    return { probe: key, label: `کلید «${key.name}»`, useRealKey: true };
  }

  router.post('/playground/run', auth.requireAdmin(), ah(async (req, res) => {
    const config = storage.getConfig();
    const body = req.body || {};
    const level = PLAYGROUND_LEVELS.includes(body.level) ? body.level : 'key';
    const targetId = String(body.targetId || '').trim();
    if (!targetId) {
      return res.status(400).json({ error: { code: 'missing_target', message: 'برای این سطح باید هدف انتخاب شود.' } });
    }
    const messages = sanitizeProbeMessages(body.messages);
    if (messages.length === 0) {
      return res.status(400).json({ error: { code: 'empty_messages', message: 'متن پیام خالی است.' } });
    }

    const built = buildProbeStrategy({ config, level, targetId, model: body.model });
    if (built.error) {
      return res.status(400).json({ ok: false, error: { code: 'probe_invalid', message: built.error } });
    }

    const resolution = resolveEffectiveStrategy(config, built.probe);
    const cleanModel = String(body.model || '').trim().slice(0, 200);
    const probeKey = {
      ...built.probe,
      strategyId: resolution.strategyId,
      // A probe never consumes customer budgets: the real limits of the selected
      // key are kept for level "key", otherwise they are lifted.
      strategy: normalizeStrategyInput(
        {
          ...resolution.effectiveStrategy,
          ...(built.useRealKey ? {} : { max_cost: 0, max_tokens_daily: 0, rpm: 0 }),
        },
        config.settings?.defaultBudgetAlertPct || 80
      ),
    };

    const testBody = {
      model: cleanModel || 'auto',
      messages,
      stream: false,
    };
    const maxTokens = Number(body.maxTokens);
    if (Number.isFinite(maxTokens) && maxTokens > 0) testBody.max_tokens = Math.min(8192, Math.floor(maxTokens));
    const temperature = Number(body.temperature);
    if (Number.isFinite(temperature)) testBody.temperature = temperature;

    const started = Date.now();
    const result = await proxy.executeCompletion({ key: probeKey, config, body: testBody, endpointType: 'chat' });
    monitor.emit({
      type: 'playground_run',
      level: result.error ? 'error' : 'success',
      keyName: probeKey.name,
      provider: result.meta?.provider || '',
      model: result.meta?.model || cleanModel || 'auto',
      message: result.error
        ? `آزمایش سطح «${level}» (${built.label}) ناموفق: ${result.error.message || 'خطا'}`
        : `آزمایش سطح «${level}» (${built.label}) موفق بود از ${result.meta?.provider}/${result.meta?.model}.`,
      meta: { level, targetId, latencyMs: Date.now() - started },
    });
    if (result.error) {
      return res.status(result.status || 502).json({
        ok: false,
        level,
        target: built.label,
        error: result.error,
        meta: result.meta || null,
      });
    }
    return res.json({
      ok: true,
      level,
      target: built.label,
      strategyName: resolution.strategyName || null,
      fallbackFrom: resolution.fallbackFrom || null,
      meta: result.meta,
      reply: result.data?.choices?.[0]?.message?.content || JSON.stringify(result.data?.choices?.[0] || result.data, null, 2),
      usage: result.data?.usage || null,
    });
  }));

  // --- Config Assistant ---
  router.post('/chatconfig', auth.requireAdmin(), ah(async (req, res) => {
    const { message, history, model } = req.body || {};
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: { code: 'empty_message', message: 'متن درخواست خالی است.' } });
    }
    const result = await runConfigAssistant({ storage, message, history, requestedModel: model, monitor, circuitBreaker });
    return res.json(result);
  }));

  router.post('/chatconfig/apply', auth.requireAdmin(), async (req, res) => {
    try {
      const { proposal } = req.body || {};
      const result = await applyConfigProposal({ proposal, storage, monitor, circuitBreaker });
      return res.json({ ok: true, ...result });
    } catch (err) {
      return res.status(400).json({
        error: { code: 'proposal_invalid', message: err.message, details: err.validationErrors || [] },
      });
    }
  });

  router.post('/chatconfig/complete-input', auth.requireAdmin(), async (req, res) => {
    try {
      const result = await completeChatInputRequest({
        input: req.body || {},
        storage,
        monitor,
        circuitBreaker,
      });
      if (!result.ok) {
        const safeStatus = result.status === 401 ? 422 : (result.status || 400);
        return res.status(safeStatus).json({
          ok: false,
          error: {
            code: result.errorCode || 'input_failed',
            needsReauth: Boolean(result.needsReauth),
            providerSaved: Boolean(result.providerSaved),
            message: result.error || 'خطا در تکمیل اطلاعات و تست اتصال.',
          },
        });
      }
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_input', message: err.message } });
    }
  });

  // --- Command wizard (منوی فرمان‌ها): deterministic free-text → intent + fields ---
  router.post('/commands/parse', auth.requireAdmin(), ah(async (req, res) => {
    const config = storage.getConfig();
    const text = String(req.body?.text || '');
    if (!text.trim()) {
      return res.status(400).json({ error: { code: 'empty_message', message: 'متن درخواست خالی است.' } });
    }
    const result = parseCommand(text, {
      providers: (config.providers || []).map((p) => ({ id: p.id, name: p.name, preset: p.preset, baseUrl: p.baseUrl, enabled: p.enabled !== false })),
      modelCatalog: buildModelCatalog(config.providers || []),
    });

    // When the request references a model page (e.g. openrouter.ai/author/slug),
    // resolve the full profile (identity, context, per-provider pricing) so the
    // overview is complete before the user submits. AI guidance is fetched
    // separately (POST /commands/guidance) to keep this response fast.
    if (result.intent === 'model' && result.modelPageUrl) {
      const profile = await resolveModelProfile({ url: result.modelPageUrl, config });
      if (profile.ok) {
        applyProfilePrefill(result.fields, profile);
        result.profile = profile.summary;
        const split =
          profile.recommendations.freeCount > 0 && profile.recommendations.paidCount > 0
            ? ` از این میان ${profile.recommendations.freeCount} میزبان رایگان و ${profile.recommendations.paidCount} میزبان پولی است.`
            : profile.recommendations.freeCount > 0
              ? ` همهٔ ${profile.recommendations.freeCount} میزبان رایگان‌اند.`
              : '';
        result.summary = `مدل «${profile.displayName}» روی ${profile.endpoints.length} سرویس‌دهنده شناسایی شد؛${split} کمترین قیمت ورودی ${formatPrice(Math.min(...profile.endpoints.map((e) => e.promptPerMillion ?? Infinity)))} و خروجی ${formatPrice(Math.min(...profile.endpoints.map((e) => e.completionPerMillion ?? Infinity)))} به ازای هر میلیون توکن.`;
      } else {
        result.profileError = profile.error;
      }
    }

    result.context = {
      providers: (config.providers || []).map((p) => ({ id: p.id, name: p.name })),
      strategies: (config.strategies || []).map((s) => ({ id: s.id, name: s.name })),
    };
    return res.json(result);
  }));

  // Optional AI guidance for a resolved model profile — called by the wizard UI
  // after the overview renders, so a slow free assistant model never delays it.
  router.post('/commands/guidance', auth.requireAdmin(), ah(async (req, res) => {
    const body = req.body || {};
    const profile = body.profile || null;
    const url = String(body.url || profile?.url || '');
    if (!profile && !url) {
      return res.status(400).json({ error: { code: 'missing_context', message: 'اطلاعات مدل برای تولید دستورالعمل لازم است.' } });
    }
    try {
      const g = await runWizardGuidance({
        storage,
        profile: profile ? { ...profile, endpoints: profile.endpoints || [] } : null,
        url,
        message: String(body.message || ''),
        monitor,
      });
      return res.json(g);
    } catch (err) {
      return res.json({ ok: false, error: err?.message || 'تولید دستورالعمل ناموفق بود.' });
    }
  }));

  // --- Model directory: similar models of the same family from other vendors ---
  router.get('/models/:id/related', ah(async (req, res) => {
    const config = storage.getConfig();
    const model = (config.staticModels || []).find((m) => m.id === req.params.id);
    if (!model) {
      return res.status(404).json({ error: { code: 'not_found', message: 'مدل منتخب یافت نشد.' } });
    }
    const prov = config.providers.find((p) => p.id === model.providerId) || null;
    let related = [];
    let source = 'offline';
    let discoveryError = '';
    if (prov && prov.enabled !== false) {
      const discovery = await discoverProviderModels(prov, 8000, {
        publicUrl: config.settings?.publicUrl || '',
        settings: config.settings,
      });
      if (discovery.ok && Array.isArray(discovery.models)) {
        source = 'discovery';
        related = filterRelatedModels(discovery.models, model.modelId);
      } else {
        discoveryError = discovery.error || 'کشف کاتالوگ سرویس‌دهنده ناموفق بود.';
      }
    }
    if (related.length === 0) {
      // Offline fallback: families from other curated models and host catalogs
      const offlinePool = [
        ...(config.staticModels || []).map((m) => ({ id: m.modelId, ownedBy: m.ownedBy, isFree: m.isFree, context_length: m.contextLength })),
        ...(config.staticHosts || []).flatMap((h) => (h.supportedModels || []).map((id) => ({ id }))),
      ];
      related = filterRelatedModels(offlinePool, model.modelId);
    }
    return res.json({
      ok: true,
      modelId: model.modelId,
      family: extractModelFamily(model.modelId),
      source,
      discoveryError,
      related,
    });
  }));

  // --- Snippets ---
  router.get('/snippets', (req, res) => {
    const config = storage.getConfig();
    const isViewer = req.user.role !== 'admin';
    const keyId = req.query.keyId;
    const key = config.keys.find((k) => k.id === keyId) || config.keys[0] || null;
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:8787').split(',')[0].trim();
    const baseUrl = config.settings.publicUrl || `${proto}://${host}`;
    const snippets = generateSnippets({
      baseUrl,
      // Viewers never receive the real virtual-key token
      virtualKeyToken: key && !isViewer ? key.token : 'sk-lr-YOUR_VIRTUAL_KEY',
      model: key?.strategy?.ignore_client_model ? 'auto' : key?.strategy?.models?.[0] || 'auto',
    });
    return res.json({ snippets, keyId: key?.id || null });
  });

  // --- Usage Analytics & CSV ---
  router.get('/usage', (req, res) => {
    const config = storage.getConfig();
    const days = Number(req.query.days) || 30;
    const analytics = usage.getAnalytics(days, config);
    return res.json(analytics);
  });

  router.get('/usage/csv', (req, res) => {
    const config = storage.getConfig();
    const days = Number(req.query.days) || 30;
    const analytics = usage.getAnalytics(days, config);
    const csv = usage.toCsv(analytics.breakdown);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="literoute-usage-${days}d.csv"`);
    return res.send(csv);
  });

  // --- Settings ---
  router.post('/settings', auth.requireAdmin(), (req, res) => {
    try {
      const config = storage.getConfig();
      const body = req.body || {};
      if (body.publicUrl !== undefined) {
        const clean = String(body.publicUrl).trim();
        config.settings.publicUrl = clean ? validateProviderUrl(clean) : '';
      }
      if (body.assistantModel !== undefined) {
        config.settings.assistantModel = String(body.assistantModel).trim();
      }
      if (body.defaultBudgetAlertPct !== undefined) {
        const pct = Number(body.defaultBudgetAlertPct);
        if (!Number.isFinite(pct) || pct < 1 || pct > 100) {
          throw new Error('درصد هشدار بودجه باید بین ۱ تا ۱۰۰ باشد.');
        }
        config.settings.defaultBudgetAlertPct = pct;
      }
      if (body.circuitBreaker) {
        const ft = Number(body.circuitBreaker.failureThreshold);
        const cd = Number(body.circuitBreaker.cooldownSeconds);
        if (body.circuitBreaker.failureThreshold !== undefined) {
          if (!Number.isInteger(ft) || ft < 1 || ft > 50) {
            throw new Error('آستانه شکست مدارشکن باید عدد صحیح بین ۱ تا ۵۰ باشد.');
          }
          config.settings.circuitBreaker.failureThreshold = ft;
        }
        if (body.circuitBreaker.cooldownSeconds !== undefined) {
          if (!Number.isFinite(cd) || cd < 5 || cd > 3600) {
            throw new Error('زمان خنک‌سازی مدارشکن باید بین ۵ تا ۳۶۰۰ ثانیه باشد.');
          }
          config.settings.circuitBreaker.cooldownSeconds = cd;
        }
      }
      if (body.retryPolicy !== undefined) {
        config.settings.retryPolicy = normalizeRetryPolicy(body.retryPolicy, config.settings.retryPolicy);
      }
      if (body.upstreamProxy !== undefined) {
        config.settings.upstreamProxy = sanitizeUpstreamProxyInput(body.upstreamProxy);
      }
      storage.saveConfig(config);
      monitor.emit({
        type: 'settings_updated',
        level: 'info',
        message: 'تنظیمات سیستم ذخیره شد.',
      });
      return res.json({ ok: true, settings: config.settings });
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_settings', message: err.message } });
    }
  });

  // --- Users (RBAC Admin only) ---
  router.get('/users', auth.requireAdmin(), (req, res) => {
    return res.json({ users: auth.listUsersSafe() });
  });

  router.post('/users', auth.requireAdmin(), (req, res) => {
    try {
      const { username, password, role } = req.body || {};
      const user = auth.createUser({ username, password, role: role || 'viewer' });
      return res.status(201).json({ user });
    } catch (err) {
      return res.status(400).json({ error: { code: 'invalid_user', message: err.message } });
    }
  });

  router.delete('/users/:username', auth.requireAdmin(), (req, res) => {
    try {
      auth.deleteUser(req.params.username, req.user.username);
      return res.json({ ok: true });
    } catch (err) {
      return res.status(400).json({ error: { code: 'delete_failed', message: err.message } });
    }
  });

  // --- Monitor ---
  router.get('/monitor/recent', (req, res) => {
    const config = storage.getConfig();
    const limit = Number(req.query.limit) || 300;
    return res.json({
      events: monitor.getRecent(limit),
      circuits: circuitBreaker.getAllStates(config.providers),
    });
  });

  router.get('/monitor/ai-console', auth.requireAdmin(), (req, res) => {
    const limit = Number(req.query.limit) || 60;
    return res.json({ traces: monitor.getAiTraces(limit) });
  });

  router.get('/monitor/ai-console/download', auth.requireAdmin(), (req, res) => {
    const config = storage.getConfig();
    const analytics = usage.getAnalytics(7, config);
    const payload = redactSecretsDeep({
      exportedAt: new Date().toISOString(),
      service: 'LiteRoute',
      effectiveAssistantModel: selectAssistantModel(config)?.fullId || null,
      settings: {
        publicUrl: config.settings?.publicUrl || '',
        assistantModel: config.settings?.assistantModel || '',
        circuitBreaker: config.settings?.circuitBreaker || {},
        retryPolicy: config.settings?.retryPolicy || {},
        defaultBudgetAlertPct: config.settings?.defaultBudgetAlertPct || 80,
      },
      providers: config.providers.map((p) => {
        const safe = sanitizeProviderForApi(p);
        return {
          id: safe.id,
          name: safe.name,
          preset: safe.preset,
          baseUrl: safe.baseUrl,
          enabled: safe.enabled,
          authType: safe.authType,
          siteUrl: safe.siteUrl,
          appTitle: safe.appTitle,
          organization: safe.organization,
          extraHeaders: safe.extraHeaders,
          defaultParams: safe.defaultParams,
          maskedKey: safe.maskedKey,
          apiPoolCount: safe.apiPool?.length || 0,
          providerStrategy: safe.providerStrategy,
          hostRouting: safe.hostRouting,
          lastStatus: safe.lastStatus,
          lastLatencyMs: safe.lastLatencyMs,
          lastError: safe.lastError,
          modelsCount: Array.isArray(p.models) ? p.models.length : 0,
          freeModelsCount: Array.isArray(p.models) ? p.models.filter((m) => m.isFree).length : 0,
          modelsSample: (p.models || []).slice(0, 20).map((m) => m.id),
        };
      }),
      keysSummary: config.keys.map((k) => ({
        id: k.id,
        name: k.name,
        enabled: k.enabled !== false,
        strategy: k.strategy,
        tokenMasked: k.token ? `${k.token.slice(0, 8)}...••••${k.token.slice(-4)}` : '',
      })),
      circuits: circuitBreaker.getAllStates(config.providers),
      usageSummary: analytics.summary,
      aiTraces: monitor.getAiTraces(60),
      monitorEvents: monitor.getRecent(150),
    });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="literoute-ai-traffic-${stamp}.json"`);
    return res.send(JSON.stringify(payload, null, 2));
  });

  router.delete('/monitor/ai-console', auth.requireAdmin(), (req, res) => {
    monitor.clearAiTraces();
    return res.json({ ok: true });
  });

  router.get('/monitor/stream', monitor.sseHandler());

  // Central error handler for the admin API (catches rejected async handlers)
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    console.error(`[admin-api] ${req.method} ${req.originalUrl}:`, err);
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err?.status) && err.status >= 400 ? err.status : 400;
    return res.status(status).json({
      error: { code: err?.code || 'server_error', message: err?.message || 'خطای داخلی در پردازش درخواست.' },
    });
  });

  return router;
}
