import crypto from 'node:crypto';
import {
  ALLOWED_AUTH_TYPES,
  ALLOWED_HOST_MODES,
  PROVIDER_PRESETS,
  buildProviderHeaders,
  createProviderRecord,
  discoverProviderModels,
  formatProviderHttpError,
  getPreset,
  normalizeApiPool,
  normalizeDefaultParams,
  normalizeExtraHeaders,
  normalizeHostRouting,
  normalizeProviderStrategy,
  pickRecommendedFreeModel,
  resolveEffectiveAuthType,
  sanitizeProviderForApi,
  validateProviderUrl,
} from './providers.js';
import { normalizeUpstreamProxyUrl, upstreamFetch, describeUpstreamFailure } from './upstream.js';
import { STRATEGY_TYPES, buildModelCatalog, normalizeStrategyInput } from './strategies.js';
import { curateStaticModel, normalizeStrategyRecord } from './registry.js';
import { extractRequestedModel, looksLikeWebAddress, providerNameFromUrl, stripEndpointPath } from './model-resolver.js';
import {
  DEFAULT_RETRY_POLICY,
  computeRetryDelayMs,
  isRetryableFailure,
  normalizeRetryPolicy,
  sleep,
} from './retry.js';

export const ALLOWED_ASSISTANT_ACTIONS = [
  'reply',
  'ask_input',
  'setup_agent',
  'create_key',
  'update_key',
  'delete_key',
  'add_provider',
  'update_provider',
  'remove_provider',
  'update_settings',
  'test_provider',
  'diagnostics_report',
];

export const ASSISTANT_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['session_title_fa', 'action', 'payload', 'explanation_fa'],
  properties: {
    session_title_fa: {
      type: 'string',
      description: 'عنوان کوتاه فارسی (۲ تا ۶ کلمه) برای خلاصه موضوع این گفتگو',
    },
    action: {
      type: 'string',
      enum: ALLOWED_ASSISTANT_ACTIONS,
    },
    payload: {
      type: 'object',
      description: 'پارامترهای ساختاریافته عملیات انتخاب‌شده',
      properties: {
        message: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        preset: { type: 'string' },
        providerId: { type: 'string' },
        providerName: { type: 'string' },
        name: { type: 'string' },
        baseUrl: { type: 'string' },
        apiKey: { type: 'string' },
        targetModel: { type: 'string' },
        keyId: { type: 'string' },
        keyName: { type: 'string' },
        type: { type: 'string' },
        models: { type: 'array', items: { type: 'string' } },
        providerIds: { type: 'array', items: { type: 'string' } },
        apiSelections: { type: 'array', items: { type: 'object' } },
        hostRouting: { type: 'object' },
        modelStrategies: { type: 'array', items: { type: 'object' } },
        apiPool: { type: 'array', items: { type: 'object' } },
        providerStrategy: { type: 'object' },
        max_cost: { type: 'number' },
        max_tokens_daily: { type: 'number' },
        rpm: { type: 'number' },
        budget_alert_pct: { type: 'number' },
        fallback_free: { type: 'boolean' },
        ignore_client_model: { type: 'boolean' },
        enabled: { type: 'boolean' },
        provider: { type: 'object' },
        key: { type: 'object' },
        assistantModel: { type: 'string' },
        publicUrl: { type: 'string' },
        defaultBudgetAlertPct: { type: 'number' },
        circuitBreaker: { type: 'object' },
        retryPolicy: { type: 'object' },
        upstreamProxy: { type: 'object' },
      },
      additionalProperties: true,
    },
    explanation_fa: {
      type: 'string',
      description: 'توضیح کوتاه، شفاف و کاربردی به زبان فارسی برای کاربر',
    },
  },
};

export function buildProviderTestReport(prov, probe = null) {
  if (!prov) return null;
  const models = Array.isArray(prov.models) ? prov.models : [];
  const freeModels = models.filter((m) => m.isFree);
  const rec = pickRecommendedFreeModel(models);
  const ok = probe ? Boolean(probe.ok) : prov.lastStatus === 'online';
  return {
    providerId: prov.id,
    providerName: prov.name,
    preset: prov.preset || 'custom',
    baseUrl: prov.baseUrl || '',
    ok,
    status: prov.lastStatus || (ok ? 'online' : 'error'),
    latencyMs: Number(probe?.latencyMs ?? prov.lastLatencyMs ?? 0),
    modelsCount: models.length,
    freeModelsCount: freeModels.length,
    recommendedModel: rec.recommended?.id || models[0]?.id || '',
    sampleModels: models.slice(0, 6).map((m) => ({
      id: m.id,
      isFree: Boolean(m.isFree),
      contextLength: m.contextLength || 0,
    })),
    error: probe?.error ?? prov.lastError ?? null,
    errorCode: probe?.errorCode || null,
    needsReauth: Boolean(probe?.needsReauth),
    checkedAt: prov.lastCheckedAt || new Date().toISOString(),
  };
}

export function deriveSessionTitle(message = '', proposal = null) {
  const fromModel = String(proposal?.session_title_fa || '').trim();
  if (fromModel && fromModel.length >= 2) {
    return fromModel.slice(0, 48);
  }
  const action = proposal?.action;
  if (action === 'setup_agent') return `ساخت Agent ${proposal?.payload?.key?.name || ''}`.trim();
  if (action === 'add_provider') return `افزودن ${proposal?.payload?.name || 'Provider'}`.trim();
  if (action === 'update_provider') return `بروزرسانی ${proposal?.payload?.providerName || proposal?.payload?.name || 'Provider'}`.trim();
  if (action === 'create_key') return `کلید ${proposal?.payload?.name || 'مجازی'}`.trim();
  if (action === 'update_key') return `ویرایش ${proposal?.payload?.keyName || proposal?.payload?.name || 'کلید'}`.trim();
  if (action === 'test_provider') return `تست اتصال ${proposal?.payload?.providerName || 'سرویس‌ها'}`.trim();
  if (action === 'diagnostics_report') return 'گزارش خطایابی و سلامت';
  if (action === 'update_settings') return 'تنظیمات سیستم';
  if (action === 'ask_input') return `اتصال ${proposal?.payload?.providerName || proposal?.payload?.preset || 'سرویس جدید'}`.trim();

  const text = String(message || '').trim();
  if (/openrouter|@openrouter\/sdk/i.test(text)) return 'اتصال OpenRouter و ساخت Agent';
  if (/تست|بررسی اتصال|پینگ/i.test(text)) return 'تست اتصال سرویس‌دهنده‌ها';
  if (/گزارش|مصرف|بودجه|هزینه/i.test(text)) return 'گزارش مصرف و بودجه';
  if (/خطا|عیب|مشکل|مدارشکن|سلامت/i.test(text)) return 'خطایابی و بررسی سلامت';
  if (/agent|ایجنت|کلید/i.test(text)) return 'مدیریت Agent و کلید مجازی';
  if (/تنظیمات|retry|تلاش مجدد/i.test(text)) return 'پیکربندی تنظیمات';
  const cleaned = text.replace(/https?:\/\/\S+/g, '').replace(/(?:sk-|gsk_|AIza)\S+/g, '').trim();
  if (!cleaned) return 'گفتگوی جدید';
  const words = cleaned.split(/\s+/).slice(0, 5).join(' ');
  return words.length > 36 ? `${words.slice(0, 34)}…` : words;
}

export function selectAssistantModel(config, requestedModel = '') {
  const catalog = buildModelCatalog(config.providers || []);
  const target = String(requestedModel || config.settings?.assistantModel || '').trim();
  if (target) {
    const found = catalog.find((c) => c.fullId === target || c.modelId === target);
    if (found) return found;
  }
  const freeModels = catalog.filter((c) => c.isFree);
  if (freeModels.length > 0) {
    const { recommended } = pickRecommendedFreeModel(
      freeModels.map((c) => ({ id: c.fullId, isFree: true, contextLength: c.model?.contextLength || 0 }))
    );
    if (recommended) {
      const match = freeModels.find((c) => c.fullId === recommended.id);
      if (match) return match;
    }
    return freeModels[0];
  }
  return catalog[0] || null;
}

function buildFallbackAssistantCandidates(config, primaryCand, limit = 4) {
  const catalog = buildModelCatalog(config.providers || []);
  const seen = new Set();
  const list = [];
  if (primaryCand) {
    list.push(primaryCand);
    seen.add(primaryCand.fullId);
  }
  const freePool = catalog.filter((c) => c.isFree && !seen.has(c.fullId));
  const scoredFree = pickRecommendedFreeModel(
    freePool.map((c) => ({ id: c.fullId, isFree: true, contextLength: c.model?.contextLength || 0 }))
  ).freeModels;
  for (const m of scoredFree) {
    if (list.length >= limit) break;
    const found = freePool.find((c) => c.fullId === m.id);
    if (found && !seen.has(found.fullId)) {
      list.push(found);
      seen.add(found.fullId);
    }
  }
  for (const c of catalog) {
    if (list.length >= limit) break;
    if (!seen.has(c.fullId)) {
      list.push(c);
      seen.add(c.fullId);
    }
  }
  return list;
}

export function extractJsonFromModelText(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('پاسخ مدل خالی است.');
  // Try direct JSON parse first
  try {
    return JSON.parse(text);
  } catch {
    // Look for fenced ```json ... ``` or first {...} block
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence && fence[1]) {
      return JSON.parse(fence[1].trim());
    }
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(text.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('ساختار JSON معتبر در پاسخ مدل یافت نشد.');
  }
}

// A model spec may carry a provider prefix (`deploy/api-sf1-cdn.deploy.com/api`);
// the part after the prefix is what has to be a real model slug.
function specIsWebAddress(spec) {
  const text = String(spec || '').trim();
  if (!text) return false;
  if (looksLikeWebAddress(text)) return true;
  const slash = text.indexOf('/');
  return slash > 0 && looksLikeWebAddress(text.slice(slash + 1));
}

// The base model sometimes answers with the request URL's host/path as the model
// id (`api-sf1-cdn.deploy.com/api`). Since the user's own input names the real
// model, replace such values before validation instead of trusting the model.
function repairProposalModelIds(proposal, message) {
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) return proposal;
  const payload = proposal.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return proposal;
  const explicit = extractRequestedModel(message);
  if (!explicit) return proposal;
  const fixId = (value) => {
    const text = String(value ?? '').trim();
    if (!text || !specIsWebAddress(text)) return value;
    const slash = text.indexOf('/');
    return slash > 0 && !looksLikeWebAddress(text) ? `${text.slice(0, slash)}/${explicit}` : explicit;
  };
  const fixModels = (owner) => {
    if (!owner || typeof owner !== 'object' || !Array.isArray(owner.models)) return;
    owner.models = owner.models.map((m) => {
      const spec = String(m || '').trim();
      if (!spec || !specIsWebAddress(spec)) return m;
      const slash = spec.indexOf('/');
      return slash > 0 && !looksLikeWebAddress(spec) ? `${spec.slice(0, slash)}/${explicit}` : explicit;
    });
  };
  if (payload.targetModel !== undefined) payload.targetModel = fixId(payload.targetModel);
  if (payload.model !== undefined) payload.model = fixId(payload.model);
  for (const owner of [payload, payload.key, payload.strategy, payload.provider]) fixModels(owner);
  if (payload.key && typeof payload.key === 'object' && payload.key.targetModel !== undefined) {
    payload.key.targetModel = fixId(payload.key.targetModel);
  }
  return proposal;
}

export function validateProposal(proposal, config) {
  const errors = [];
  const warnings = [];

  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
    return { valid: false, errors: ['پیشنهاد باید یک آبجکت JSON معتبر باشد.'], warnings };
  }

  const { action, payload, explanation_fa } = proposal;
  if (!ALLOWED_ASSISTANT_ACTIONS.includes(action)) {
    errors.push(`عملیات "${action}" معتبر نیست. عملیات مجاز: ${ALLOWED_ASSISTANT_ACTIONS.join(', ')}`);
    return { valid: false, errors, warnings };
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    errors.push('فیلد payload باید یک آبجکت معتبر باشد.');
    return { valid: false, errors, warnings };
  }

  if (!explanation_fa || typeof explanation_fa !== 'string') {
    warnings.push('توضیح فارسی (explanation_fa) در پیشنهاد وجود ندارد.');
  }

  const catalog = buildModelCatalog(config.providers || []);
  const checkModelsExist = (models) => {
    if (!Array.isArray(models)) {
      errors.push('فیلد models باید آرایه‌ای از نام مدل‌ها باشد.');
      return;
    }
    for (const m of models) {
      const spec = String(m || '').trim();
      if (specIsWebAddress(spec)) {
        errors.push(`«${spec}» یک آدرس وب است، نه شناسهٔ مدل؛ شناسهٔ مدل را از فیلد model ورودی بردارید.`);
        continue;
      }
      const exists = catalog.some((c) => c.fullId === spec || c.modelId === spec);
      if (!exists) {
        errors.push(`مدل "${spec}" در هیچ provider فعالی یافت نشد.`);
      }
    }
  };

  if (action === 'reply') {
    if (!payload.message && !explanation_fa) {
      errors.push('پاسخ دستیار خالی است.');
    }
    return { valid: errors.length === 0, errors, warnings };
  }

  if (action === 'test_provider') {
    if (payload.providerId || payload.providerName || payload.name) {
      const match = (config.providers || []).find(
        (p) => p.id === payload.providerId || p.name === payload.providerName || p.name === payload.name
      );
      if (!match) {
        errors.push('سرویس‌دهنده مورد نظر برای تست یافت نشد.');
      }
    }
    return { valid: errors.length === 0, errors, warnings };
  }

  if (action === 'diagnostics_report') {
    return { valid: errors.length === 0, errors, warnings };
  }

  if (action === 'ask_input') {
    if (!payload.title && !explanation_fa && !payload.message) {
      errors.push('متن درخواست اطلاعات (ask_input) خالی است.');
    }
    return { valid: errors.length === 0, errors, warnings };
  }

  if (action === 'create_key' || action === 'update_key') {
    if (action === 'create_key' && (!payload.name || !String(payload.name).trim())) {
      errors.push('نام کلید مجازی (name) برای ساخت کلید الزامی است.');
    }
    if (action === 'update_key') {
      const match = (config.keys || []).find(
        (k) => k.id === payload.keyId || k.name === payload.keyName || k.name === payload.name
      );
      if (!match) {
        if ((config.keys || []).length === 1 && !payload.keyId && !payload.keyName) {
          warnings.push(`کلید "${config.keys[0].name}" به عنوان کلید فعلی انتخاب شد.`);
        } else {
          errors.push('کلید مجازی هدف برای ویرایش مشخص نیست یا یافت نشد.');
        }
      }
    }

    const st = payload.strategy && typeof payload.strategy === 'object' ? payload.strategy : payload;
    if (st.type !== undefined && !STRATEGY_TYPES.includes(st.type)) {
      errors.push(`استراتژی "${st.type}" معتبر نیست. مقادیر مجاز: ${STRATEGY_TYPES.join(', ')}`);
    }
    if (st.models !== undefined) {
      checkModelsExist(st.models);
    }
    if (st.hostRouting?.mode !== undefined && !ALLOWED_HOST_MODES.includes(st.hostRouting.mode)) {
      errors.push(`حالت میزبان "${st.hostRouting.mode}" معتبر نیست.`);
    }
    if (st.rpm !== undefined && (Number(st.rpm) < 0 || Number(st.rpm) > 100000 || !Number.isFinite(Number(st.rpm)))) {
      errors.push('مقدار rpm باید عددی بین ۰ تا ۱۰۰٬۰۰۰ باشد.');
    }
    if (st.max_cost !== undefined && (Number(st.max_cost) < 0 || Number(st.max_cost) > 1000000 || !Number.isFinite(Number(st.max_cost)))) {
      errors.push('مقدار max_cost باید عددی نامنفی و معتبر باشد.');
    }
    if (
      st.max_tokens_daily !== undefined &&
      (Number(st.max_tokens_daily) < 0 || !Number.isFinite(Number(st.max_tokens_daily)))
    ) {
      errors.push('مقدار max_tokens_daily باید عددی نامنفی باشد.');
    }
    if (
      st.budget_alert_pct !== undefined &&
      (Number(st.budget_alert_pct) < 1 || Number(st.budget_alert_pct) > 100 || !Number.isFinite(Number(st.budget_alert_pct)))
    ) {
      errors.push('درصد هشدار بودجه (budget_alert_pct) باید بین ۱ تا ۱۰۰ باشد.');
    }
  } else if (action === 'delete_key') {
    const match = (config.keys || []).find(
      (k) => k.id === payload.keyId || k.name === payload.keyName || k.name === payload.name
    );
    if (!match) {
      errors.push('کلید مجازی مورد نظر برای حذف یافت نشد.');
    }
  } else if (action === 'add_provider') {
    if (!payload.name || !String(payload.name).trim()) {
      errors.push('نام provider الزامی است.');
    }
    const presetId = payload.preset || 'custom';
    if (!PROVIDER_PRESETS.some((p) => p.id === presetId)) {
      errors.push(`preset "${presetId}" معتبر نیست.`);
    }
    const presetObj = getPreset(presetId);
    const urlToCheck = payload.baseUrl || presetObj.baseUrl;
    if (!urlToCheck) {
      errors.push('آدرس baseUrl برای این provider الزامی است.');
    } else {
      try {
        validateProviderUrl(urlToCheck);
      } catch (e) {
        errors.push(e.message);
      }
    }
    if (!presetObj.isLocal && !payload.apiKey) {
      warnings.push('کلید API برای این provider وارد نشده است؛ پس از اعمال می‌توانید کلید را در تنظیمات provider ثبت کنید.');
    }
    if (payload.authType !== undefined && !ALLOWED_AUTH_TYPES.includes(payload.authType)) {
      errors.push(`نوع احراز هویت "${payload.authType}" معتبر نیست.`);
    }
    if (payload.extraHeaders !== undefined) {
      try {
        normalizeExtraHeaders(payload.extraHeaders);
      } catch (e) {
        errors.push(e.message);
      }
    }
    if (payload.defaultParams !== undefined) {
      try {
        normalizeDefaultParams(payload.defaultParams);
      } catch (e) {
        errors.push(e.message);
      }
    }
  } else if (action === 'update_provider' || action === 'remove_provider') {
    const match = (config.providers || []).find(
      (p) => p.id === payload.providerId || p.name === payload.providerName || p.name === payload.name
    );
    if (!match) {
      errors.push('provider مورد نظر یافت نشد.');
    }
    if (action === 'update_provider') {
      if (payload.baseUrl) {
        try {
          validateProviderUrl(payload.baseUrl);
        } catch (e) {
          errors.push(e.message);
        }
      }
      if (payload.authType !== undefined && !ALLOWED_AUTH_TYPES.includes(payload.authType)) {
        errors.push(`نوع احراز هویت "${payload.authType}" معتبر نیست.`);
      }
      if (payload.extraHeaders !== undefined) {
        try {
          normalizeExtraHeaders(payload.extraHeaders);
        } catch (e) {
          errors.push(e.message);
        }
      }
      if (payload.defaultParams !== undefined) {
        try {
          normalizeDefaultParams(payload.defaultParams);
        } catch (e) {
          errors.push(e.message);
        }
      }
    }
  } else if (action === 'setup_agent') {
    const prov = payload.provider;
    const key = payload.key;
    if (!prov || typeof prov !== 'object') {
      errors.push('فیلد payload.provider برای ساخت agent الزامی است.');
    } else {
      if (!prov.name || !String(prov.name).trim()) {
        errors.push('نام provider در payload.provider الزامی است.');
      } else if ((config.providers || []).some((p) => p.name.toLowerCase() === String(prov.name).trim().toLowerCase())) {
        errors.push(`نام provider "${prov.name}" تکراری است.`);
      }
      const presetId = prov.preset || 'custom';
      if (!PROVIDER_PRESETS.some((p) => p.id === presetId)) {
        errors.push(`preset "${presetId}" معتبر نیست.`);
      }
      const presetObj = getPreset(presetId);
      const urlToCheck = prov.baseUrl || presetObj.baseUrl;
      if (!urlToCheck) {
        errors.push('آدرس baseUrl برای provider الزامی است.');
      } else {
        try {
          validateProviderUrl(urlToCheck);
        } catch (e) {
          errors.push(e.message);
        }
      }
      if (!presetObj.isLocal && !prov.apiKey) {
        warnings.push('کلید API برای این provider وارد نشده است.');
      }
      // A pasted endpoint (host/path) is not the model to register.
      const targetSpec = String(payload.targetModel || '').trim();
      if (targetSpec && specIsWebAddress(targetSpec)) {
        errors.push(`مدل هدف «${targetSpec}» یک آدرس وب است، نه شناسهٔ مدل؛ فیلد model ورودی را بردارید.`);
      }
    }
    if (!key || typeof key !== 'object') {
      errors.push('فیلد payload.key برای ساخت کلید مجازی agent الزامی است.');
    } else {
      if (!key.name || !String(key.name).trim()) {
        errors.push('نام کلید مجازی (payload.key.name) الزامی است.');
      }
      const st = key.strategy && typeof key.strategy === 'object' ? key.strategy : key;
      if (st.type !== undefined && !STRATEGY_TYPES.includes(st.type)) {
        errors.push(`استراتژی "${st.type}" معتبر نیست. مقادیر مجاز: ${STRATEGY_TYPES.join(', ')}`);
      }
      if (Array.isArray(st.models) && st.models.length > 0) {
        const newProvName = String(prov?.name || '').trim();
        for (const m of st.models) {
          const spec = String(m || '').trim();
          if (specIsWebAddress(spec)) {
            errors.push(`«${spec}» یک آدرس وب است، نه شناسهٔ مدل؛ شناسهٔ مدل را از فیلد model ورودی بردارید.`);
            continue;
          }
          const existsInCatalog = catalog.some((c) => c.fullId === spec || c.modelId === spec);
          const belongsToNewProv = newProvName && spec.startsWith(`${newProvName}/`);
          if (!existsInCatalog && !belongsToNewProv) {
            errors.push(`مدل "${spec}" در هیچ provider فعالی یافت نشد.`);
          }
        }
      }
      if (st.rpm !== undefined && (Number(st.rpm) < 0 || Number(st.rpm) > 100000 || !Number.isFinite(Number(st.rpm)))) {
        errors.push('مقدار rpm باید عددی بین ۰ تا ۱۰۰٬۰۰۰ باشد.');
      }
      if (st.max_cost !== undefined && (Number(st.max_cost) < 0 || Number(st.max_cost) > 1000000 || !Number.isFinite(Number(st.max_cost)))) {
        errors.push('مقدار max_cost باید عددی نامنفی و معتبر باشد.');
      }
    }
  } else if (action === 'update_settings') {
    if (payload.circuitBreaker) {
      const ft = payload.circuitBreaker.failureThreshold;
      const cd = payload.circuitBreaker.cooldownSeconds;
      if (ft !== undefined && (Number(ft) < 1 || Number(ft) > 50 || !Number.isInteger(Number(ft)))) {
        errors.push('آستانه شکست مدارشکن (failureThreshold) باید عدد صحیح بین ۱ تا ۵۰ باشد.');
      }
      if (cd !== undefined && (Number(cd) < 5 || Number(cd) > 3600 || !Number.isFinite(Number(cd)))) {
        errors.push('زمان خنک‌سازی مدارشکن (cooldownSeconds) باید بین ۵ تا ۳۶۰۰ ثانیه باشد.');
      }
    }
    if (payload.assistantModel !== undefined && payload.assistantModel !== '') {
      const exists = catalog.some((c) => c.fullId === payload.assistantModel || c.modelId === payload.assistantModel);
      if (!exists) {
        errors.push(`مدل دستیار "${payload.assistantModel}" در مدل‌های فعال یافت نشد.`);
      }
    }
    if (payload.publicUrl !== undefined && payload.publicUrl !== '') {
      try {
        validateProviderUrl(payload.publicUrl);
      } catch (e) {
        errors.push(`آدرس عمومی معتبر نیست: ${e.message}`);
      }
    }
    if (
      payload.defaultBudgetAlertPct !== undefined &&
      (Number(payload.defaultBudgetAlertPct) < 1 || Number(payload.defaultBudgetAlertPct) > 100)
    ) {
      errors.push('درصد پیش‌فرض هشدار بودجه باید بین ۱ تا ۱۰۰ باشد.');
    }
    if (payload.retryPolicy !== undefined) {
      try {
        normalizeRetryPolicy(payload.retryPolicy, config.settings?.retryPolicy || DEFAULT_RETRY_POLICY);
      } catch (e) {
        errors.push(e.message);
      }
    }
    if (payload.upstreamProxy !== undefined) {
      const up = payload.upstreamProxy || {};
      const url = String(up.url || '').trim();
      if (Boolean(up.enabled) && !url) {
        errors.push('برای فعال‌سازی پروکسی خروجی، آدرس پروکسی الزامی است.');
      }
      if (url) {
        try {
          normalizeUpstreamProxyUrl(url);
        } catch (e) {
          errors.push(e.message);
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

function buildSystemPrompt(config, userMessage = '') {
  const catalog = buildModelCatalog(config.providers || []);
  const lowerMsg = String(userMessage || '').toLowerCase();
  const prioritized = [];
  const seen = new Set();

  const pushCand = (c) => {
    if (!c || seen.has(c.fullId)) return;
    seen.add(c.fullId);
    prioritized.push({ fullId: c.fullId, isFree: c.isFree });
  };

  // 1. Assistant active model & models referenced in keys or mentioned in user message
  const active = selectAssistantModel(config);
  pushCand(active);
  for (const k of config.keys || []) {
    for (const mSpec of k.strategy?.models || []) {
      pushCand(catalog.find((c) => c.fullId === mSpec || c.modelId === mSpec));
    }
  }
  if (lowerMsg) {
    for (const c of catalog) {
      if (prioritized.length >= 45) break;
      const mid = c.modelId.toLowerCase();
      if (lowerMsg.includes(mid) || lowerMsg.includes(c.fullId.toLowerCase())) {
        pushCand(c);
      }
    }
  }
  // 2. Top free models, then remaining up to 45 max so prompt stays compact (~2-3KB)
  const freeCands = catalog.filter((c) => c.isFree && !seen.has(c.fullId));
  const scoredFree = pickRecommendedFreeModel(
    freePoolOrEmpty(freeCands)
  ).freeModels;
  for (const m of scoredFree) {
    if (prioritized.length >= 45) break;
    pushCand(freeCands.find((c) => c.fullId === m.id));
  }
  for (const c of catalog) {
    if (prioritized.length >= 45) break;
    pushCand(c);
  }

  const keysList = (config.keys || []).map((k) => ({
    id: k.id,
    name: k.name,
    enabled: k.enabled,
    type: k.strategy?.type,
    models: (k.strategy?.models || []).slice(0, 6),
  }));
  const providersList = (config.providers || []).map((p) => ({
    id: p.id,
    name: p.name,
    preset: p.preset,
    baseUrl: p.baseUrl,
    enabled: p.enabled,
    apiPoolCount: Array.isArray(p.apiPool) ? p.apiPool.length : 0,
    providerStrategy: p.providerStrategy?.type || 'ordered',
    lastStatus: p.lastStatus,
  }));

  return [
    'You are the LiteRoute configuration assistant. Help the user manage providers, multi-API pools, 3-level routing strategies, virtual keys, budgets, and routing settings in Persian.',
    'If the user says requests to the provider are blocked (403/geo/network) or asks for a proxy, use action "update_settings" with payload { "upstreamProxy": { "enabled": true, "url": "http://127.0.0.1:7890" } } (HTTP/HTTPS proxy for all upstream calls; per-provider override is possible via provider.proxyMode = inherit|direct|custom + provider.proxyUrl).',
    'Output ONLY a single valid JSON object (no markdown fences) adhering strictly to the JSON schema:',
    '{ "session_title_fa": "عنوان کوتاه ۲ تا ۵ کلمه‌ای فارسی", "action": "...", "payload": { ... }, "explanation_fa": "پاسخ یا توضیح کوتاه فارسی" }',
    '',
    `Allowed actions: ${ALLOWED_ASSISTANT_ACTIONS.join(', ')}`,
    'If the user greets you or asks a general question, use action "reply" with payload: { "message": "..." }.',
    'If the user wants to test provider connectivity or models, use action "test_provider" with payload: { "providerName": "..." } (or {} to test all).',
    'If the user asks for health diagnostics, errors, or circuit status, use action "diagnostics_report" with payload: {}.',
    'If the user wants to connect a service/API/code snippet without providing a real API key (or uses placeholders like <OPENROUTER_API_KEY>), use action "ask_input" with payload: { "title": "...", "preset": "...", "baseUrl": "...", "targetModel": "...", "missing": ["apiKey"] }.',
    'When the user gives a site/URL + API key and asks to create an agent or virtual key, use action "setup_agent" with payload: { "provider": { "name": "...", "preset": "custom", "baseUrl": "https://...", "apiKey": "..." }, "key": { "name": "...", "type": "cheapest", "models": [], "max_cost": 0, "rpm": 60, "fallback_free": true, "ignore_client_model": true } }.',
    'Virtual key strategies support 3 levels: Level 1 (providerIds, apiSelections, provider apiPool), Level 2 (type across models: cheapest, free_first, latency_first, ordered, round_robin, budget_aware, quality_first, fallback_chain), Level 3 (modelStrategies per model pattern + OpenRouter hostRouting { mode: auto|only|order, hosts, ignore, sort, allowFallbacks }).',
    `Allowed strategy types: ${STRATEGY_TYPES.join(', ')}`,
    `Allowed provider presets: ${PROVIDER_PRESETS.map((p) => p.id).join(', ')}`,
    '',
    'Current providers:',
    JSON.stringify(providersList),
    `Sample available models (${prioritized.length} of ${catalog.length} total):`,
    JSON.stringify(prioritized),
    'Current virtual keys:',
    JSON.stringify(keysList),
    // Only a non-sensitive subset — raw settings may contain the upstream proxy URL
    // with embedded credentials and must never reach the LLM prompt.
    'Current settings (sanitized):',
    JSON.stringify({
      publicUrlSet: Boolean(config.settings?.publicUrl),
      assistantModel: config.settings?.assistantModel || '',
      circuitBreaker: config.settings?.circuitBreaker || {},
      retryPolicy: config.settings?.retryPolicy || {},
      upstreamProxyEnabled: Boolean(config.settings?.upstreamProxy?.enabled),
      defaultBudgetAlertPct: config.settings?.defaultBudgetAlertPct || 80,
    }),
  ].join('\n');
}

function freePoolOrEmpty(freeCands) {
  return freeCands.map((c) => ({ id: c.fullId, isFree: true, contextLength: c.model?.contextLength || 0 }));
}

async function invokeAssistantModel(candidate, messages, attempt = 1, monitor = null, publicUrl = '', timeoutMs = 25000, settings = null) {
  const prov = candidate.provider;
  const baseUrl = validateProviderUrl(prov.baseUrl);
  const headers = buildProviderHeaders(prov, publicUrl);
  const controller = new AbortController();
  const safeTimeoutMs = Math.max(2000, Number(timeoutMs) || 25000);
  const timer = setTimeout(() => controller.abort(), safeTimeoutMs);
  const started = Date.now();
  const isAnthropic = resolveEffectiveAuthType(prov) === 'anthropic';
  const endpoint = isAnthropic ? `${baseUrl}/messages` : `${baseUrl}/chat/completions`;
  const sys = isAnthropic ? messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n') : '';
  const rest = isAnthropic ? messages.filter((m) => m.role !== 'system') : messages;
  let safeDefaults = {};
  try {
    safeDefaults = normalizeDefaultParams(prov.defaultParams);
  } catch {
    safeDefaults = {};
  }
  const reqBody = isAnthropic
    ? { ...safeDefaults, model: candidate.modelId, max_tokens: safeDefaults.max_tokens || 1024, system: sys, messages: rest, temperature: safeDefaults.temperature ?? 0.1 }
    : {
        ...safeDefaults,
        model: candidate.modelId,
        messages,
        temperature: safeDefaults.temperature ?? 0.1,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'literoute_config_assistant',
            strict: false,
            schema: ASSISTANT_RESPONSE_JSON_SCHEMA,
          },
        },
      };

  const makeTraceReqBody = (bodyObj) => ({
    ...bodyObj,
    messages: (bodyObj.messages || []).map((m) =>
      m.role === 'system' && String(m.content || '').length > 600
        ? { role: 'system', content: `${String(m.content).slice(0, 500)}\n... [system prompt truncated: ${String(m.content).length} chars]` }
        : m
    ),
  });
  let activeReqBody = reqBody;
  let traceReqBody = makeTraceReqBody(activeReqBody);

  try {
    let res = await upstreamFetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(activeReqBody),
    }, { provider: prov, settings });

    // If an OpenAI-compatible provider rejects response_format json_schema with 400/422, seamlessly retry once without response_format
    if (!isAnthropic && (res.status === 400 || res.status === 422) && activeReqBody.response_format) {
      const errPreview = await res.clone().text().catch(() => '');
      if (/response_format|json_schema|structured|schema/i.test(errPreview)) {
        const { response_format: _removed, ...fallbackBody } = activeReqBody;
        activeReqBody = fallbackBody;
        traceReqBody = makeTraceReqBody(activeReqBody);
        res = await upstreamFetch(endpoint, {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify(activeReqBody),
        }, { provider: prov, settings });
      }
    }

    const latencyMs = Date.now() - started;

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const formatted = formatProviderHttpError(res.status, errText, prov);
      const trace = {
        source: 'assistant',
        provider: prov.name,
        model: candidate.modelId,
        endpoint,
        attempt,
        status: res.status,
        ok: false,
        latencyMs,
        requestPayload: traceReqBody,
        responsePayload: { errorBody: errText.slice(0, 1200) },
        error: formatted.message,
      };
      monitor?.emitAiTrace?.(trace);
      const err = new Error(formatted.message);
      err.httpStatus = res.status;
      err.errorCode = formatted.code;
      err.needsReauth = formatted.needsReauth;
      err.retryAfterHeader = res.headers?.get?.('retry-after') || '';
      err.isTimeout = res.status === 408;
      err.nonRetryable = [401, 402, 403, 404].includes(res.status);
      err.aiTrace = trace;
      throw err;
    }

    const data = await res.json();
    if (isAnthropic) {
      const text = (data.content || []).map((c) => c.text || '').join('');
      const trace = monitor?.emitAiTrace?.({
        source: 'assistant',
        provider: prov.name,
        model: candidate.modelId,
        endpoint,
        attempt,
        status: res.status,
        ok: true,
        latencyMs,
        usage: data.usage || null,
        requestPayload: traceReqBody,
        responsePayload: { content: text, usage: data.usage || null },
      });
      return { text: text.trim(), trace };
    }

    const msg = data.choices?.[0]?.message;
    const text = String(msg?.content || msg?.reasoning || '').trim();
    const trace = monitor?.emitAiTrace?.({
      source: 'assistant',
      provider: prov.name,
      model: candidate.modelId,
      endpoint,
      attempt,
      status: res.status,
      ok: true,
      latencyMs,
      usage: data.usage || null,
      requestPayload: traceReqBody,
      responsePayload: {
        content: msg?.content || '',
        ...(msg?.reasoning ? { reasoning: msg.reasoning } : {}),
        finish_reason: data.choices?.[0]?.finish_reason || null,
        usage: data.usage || null,
      },
    }) || {
      source: 'assistant',
      provider: prov.name,
      model: candidate.modelId,
      endpoint,
      attempt,
      status: res.status,
      ok: true,
      latencyMs,
      usage: data.usage || null,
      requestPayload: traceReqBody,
      responsePayload: { content: msg?.content || '' },
    };
    return { text, trace };
  } catch (err) {
    if (!err.aiTrace) {
      err.isTransportError = true;
      err.isTimeout = err?.name === 'AbortError';
      const latencyMs = Date.now() - started;
      const timeoutSec = Math.max(1, Math.round(safeTimeoutMs / 1000));
      const cause = describeUpstreamFailure(err);
      const errMsg =
        err?.name === 'AbortError'
          ? `زمان انتظار پاسخ از سرویس‌دهنده به پایان رسید (Timeout ${timeoutSec}s).`
          : `${err?.message || 'خطای شبکه'}${cause ? ` (${cause})` : ''}`;
      const trace = monitor?.emitAiTrace?.({
        source: 'assistant',
        provider: prov.name,
        model: candidate.modelId,
        endpoint,
        attempt,
        status: 0,
        ok: false,
        latencyMs,
        requestPayload: traceReqBody,
        responsePayload: null,
        error: errMsg,
      }) || null;
      err.aiTrace = trace;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function analyzeSetupIntent(rawMessage, config) {
  const text = String(rawMessage || '').trim();
  if (!text) return null;

  const urlMatch = text.match(/https?:\/\/[^\s"'<>`)]+/i);
  // Users paste full endpoint URLs (e.g. http://host/api/v1/chat/completions);
  // LiteRoute appends the endpoint path itself, so only the base is kept.
  let baseUrl = urlMatch ? stripEndpointPath(urlMatch[0]) : '';

  // Detect SDK / service mentions even when user pastes SDK code without raw URL
  let detectedPreset = null;
  if (baseUrl) {
    detectedPreset = PROVIDER_PRESETS.find((p) => p.baseUrl && baseUrl.toLowerCase().startsWith(p.baseUrl.toLowerCase())) || null;
  }
  // A pasted URL decides the preset. Words elsewhere in the same message — the
  // model id (deepseek-ai/...) or a key prefix — must not label the provider.
  if (!baseUrl) {
    if (/@openrouter\/sdk|new\s+OpenRouter|openrouter\.ai/i.test(text)) {
      detectedPreset = getPreset('openrouter');
    } else if (/@anthropic-ai\/sdk|new\s+Anthropic|api\.anthropic\.com/i.test(text)) {
      detectedPreset = getPreset('anthropic');
    } else if (/new\s+OpenAI|from\s+openai\s+import|api\.openai\.com/i.test(text)) {
      detectedPreset = getPreset('openai');
    } else if (/api\.groq\.com|\bgroq\b/i.test(text)) {
      detectedPreset = getPreset('groq');
    } else if (/api\.deepseek\.com|\bdeepseek\b/i.test(text)) {
      detectedPreset = getPreset('deepseek');
    } else if (/generativelanguage\.googleapis\.com/i.test(text)) {
      detectedPreset = getPreset('gemini');
    }
  }
  if (!baseUrl && detectedPreset?.baseUrl) {
    baseUrl = detectedPreset.baseUrl;
  }

  // Extract the explicit model field (e.g., "model": "z-ai/glm-5.3-flash"); a
  // request URL's own host/path must never be read as the model.
  const targetModel = extractRequestedModel(text);

  // Detect placeholders (e.g. <OPENROUTER_API_KEY>, YOUR_API_KEY, MY_API_KEY)
  const placeholderMatch = text.match(/<([A-Z0-9_]*KEY[A-Z0-9_]*)>|["'](YOUR_[A-Z0-9_]+|MY_[A-Z0-9_]+|<[^>]+>)["']/i);
  const hasPlaceholderKey = Boolean(placeholderMatch);

  // Detect real API keys (ignoring placeholder text)
  const keyMatch = text.match(/(?:sk-or-v1-[a-zA-Z0-9_-]{8,}|sk-[a-zA-Z0-9_-]{6,}|gsk_[a-zA-Z0-9_-]{6,}|AIza[a-zA-Z0-9_-]{10,})/);
  let apiKey = keyMatch && !keyMatch[0].includes('YOUR') && !keyMatch[0].includes('SAMPLE') ? keyMatch[0] : '';
  if (!apiKey) {
    // Labeled keys in pasted curl/headers: `api-key: xxx`, `authorization: Bearer xxx`.
    // Covers providers whose keys carry no recognizable prefix (e.g. "+KTLZg...").
    const labeledMatch =
      text.match(/\bbearer\s+([A-Za-z0-9+/_=-]{12,})/i) ||
      text.match(/(?:api[-_]?key|access[-_]?token|token)\s*[:=]\s*["']?([A-Za-z0-9+/_=-]{12,})["']?/i);
    const labeled = labeledMatch ? labeledMatch[1] : '';
    if (labeled && !/YOUR|SAMPLE|SECRET|PLACEHOLDER|<[^>]*>/i.test(labeled)) {
      apiKey = labeled;
    }
  }

  const isCodeSnippet =
    /\b(?:import\s+[\w{},\s*]+\s+from|const\s+\w+\s*=\s*new\s+|await\s+\w+\.|curl\s+-|from\s+openai\s+import)/i.test(text) ||
    Boolean(targetModel && (baseUrl || hasPlaceholderKey));

  const wantsSetupAction =
    isCodeSnippet ||
    hasPlaceholderKey ||
    Boolean(urlMatch) ||
    /(?:اضافه\s*کن|متصل\s*کن|ساخت\s*کلید|کلید\s*بساز|بساز|پیکربندی)/i.test(text);

  if (!wantsSetupAction || (!baseUrl && !detectedPreset && !hasPlaceholderKey)) {
    return null;
  }

  const presetId = detectedPreset?.id || 'custom';
  // Name from the TLD label (api-sf1-cdn.deploy.com -> deploy), same rule as the wizard.
  const hostLabel = detectedPreset && detectedPreset.id !== 'custom' ? detectedPreset.id : providerNameFromUrl(baseUrl);

  // Check if an enabled/configured provider already matches this preset or URL
  const existingProvider = (config.providers || []).find(
    (p) =>
      (presetId !== 'custom' && p.preset === presetId) ||
      (baseUrl && p.baseUrl.toLowerCase().replace(/\/+$/, '') === baseUrl.toLowerCase().replace(/\/+$/, ''))
  ) || null;

  let uniqueName = hostLabel;
  let suffix = 2;
  while ((config.providers || []).some((p) => p.name.toLowerCase() === uniqueName.toLowerCase())) {
    uniqueName = `${hostLabel}-${suffix++}`;
  }

  const modelShortSlug = targetModel
    ? targetModel.split('/').pop().replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 18)
    : 'agent';
  const suggestedKeyName = `${existingProvider?.name || uniqueName}-${modelShortSlug}`.replace(/-+/g, '-');

  // Everything needed for a full setup was pasted (endpoint + real key + model):
  // build the deterministic setup_agent proposal without involving the LLM.
  if (apiKey && baseUrl && targetModel) {
    const proposal = {
      action: 'setup_agent',
      payload: {
        provider: {
          name: uniqueName,
          preset: presetId,
          baseUrl,
          apiKey,
        },
        key: {
          name: suggestedKeyName,
          type: 'ordered',
          models: [`${uniqueName}/${targetModel}`],
          rpm: 60,
          max_cost: 0,
          fallback_free: true,
          ignore_client_model: true,
        },
        targetModel,
      },
      explanation_fa: `ثبت سرویس‌دهنده "${uniqueName}" و ساخت کلید مجازی "${suggestedKeyName}" برای مدل ${targetModel} آماده اعمال است.`,
    };
    const v = validateProposal(proposal, config);
    return {
      kind: 'proposal',
      result: {
        ok: v.valid,
        attempts: 1,
        repaired: false,
        modelUsed: 'local-intent-extractor',
        sessionTitle: deriveSessionTitle(text, proposal),
        proposal,
        errors: v.errors,
        warnings: v.warnings,
      },
    };
  }

  // If SDK snippet / placeholder key OR missing key -> return interactive InputRequest box
  if (!apiKey && (hasPlaceholderKey || isCodeSnippet || (detectedPreset?.requiresKey && !urlMatch))) {
    const options = [];
    if (existingProvider) {
      options.push({
        id: 'use_existing',
        label: `استفاده از "${existingProvider.name}" موجود و ساخت کلید مجازی${targetModel ? ` برای ${targetModel}` : ''}`,
        style: 'primary',
      });
    }
    options.push({
      id: 'new_key_agent',
      label: existingProvider
        ? `ثبت کلید جدید برای ${existingProvider.name} و ساخت کلید مجازی`
        : 'ثبت کلید جدید و ساخت Agent (کلید مجازی)',
      style: existingProvider ? 'secondary' : 'primary',
    });
    options.push({
      id: 'save_provider_only',
      label: existingProvider ? 'فقط بروزرسانی کلید سرویس فعلی' : 'فقط ذخیره سرویس‌دهنده (بدون ساخت کلید مجازی)',
      style: 'secondary',
    });

    const parts = [];
    if (detectedPreset || baseUrl) parts.push(`سرویس شناسایی‌شده: ${detectedPreset?.name || baseUrl}`);
    if (targetModel) parts.push(`مدل هدف: ${targetModel}`);
    if (hasPlaceholderKey) parts.push(`کلید نمونه (${placeholderMatch[0]}) نیاز به جایگزینی با کلید واقعی دارد`);

    return {
      kind: 'needs_input',
      inputRequest: {
        kind: 'provider_key_setup',
        title: `تکمیل اطلاعات ${detectedPreset?.name || uniqueName} و ادامه`,
        summary: parts.join(' · '),
        preset: presetId,
        providerName: existingProvider?.name || uniqueName,
        baseUrl: baseUrl || existingProvider?.baseUrl || '',
        targetModel,
        keyName: suggestedKeyName,
        existingProvider: existingProvider ? sanitizeProviderForApi(existingProvider) : null,
        hasPlaceholderKey,
        options,
      },
      message:
        `اطلاعات درخواست شما استخراج شد (${parts.join('، ')}). می‌توانید یکی از گزینه‌های زیر را انتخاب کنید یا کلید API واقعی خود را در باکس زیر وارد کرده و ادامه دهید:`,
    };
  }

  return null;
}

function buildInputRequestFromProposal(proposal, config) {
  const p = proposal.payload || {};
  const presetId = p.preset || 'custom';
  const presetObj = getPreset(presetId);
  const baseUrl = p.baseUrl || presetObj.baseUrl || '';
  const targetModel = p.targetModel || p.model || '';
  const existingProvider = (config.providers || []).find(
    (x) =>
      (presetId !== 'custom' && x.preset === presetId) ||
      (baseUrl && x.baseUrl.toLowerCase().replace(/\/+$/, '') === baseUrl.toLowerCase().replace(/\/+$/, ''))
  ) || null;
  const providerName = p.providerName || existingProvider?.name || (presetId !== 'custom' ? presetId : 'custom-api');
  const options = [];
  if (existingProvider) {
    options.push({
      id: 'use_existing',
      label: `استفاده از "${existingProvider.name}" موجود و ساخت کلید مجازی`,
      style: 'primary',
    });
  }
  options.push({
    id: 'new_key_agent',
    label: 'ثبت کلید جدید و ساخت Agent (کلید مجازی)',
    style: existingProvider ? 'secondary' : 'primary',
  });
  options.push({
    id: 'save_provider_only',
    label: 'فقط ذخیره / بروزرسانی کلید سرویس‌دهنده',
    style: 'secondary',
  });

  return {
    kind: 'provider_key_setup',
    title: p.title || `تکمیل اطلاعات ${presetObj.name || providerName}`,
    summary: p.summary || (targetModel ? `مدل هدف: ${targetModel}` : ''),
    preset: presetId,
    providerName,
    baseUrl,
    targetModel,
    keyName: p.keyName || `${providerName}-agent`,
    existingProvider: existingProvider ? sanitizeProviderForApi(existingProvider) : null,
    options,
  };
}

function tryBootstrapSetupFromMessage(rawMessage, config) {
  const text = String(rawMessage || '').trim();
  const urlMatch = text.match(/https?:\/\/[^\s"'<>`)]+/i);
  if (!urlMatch) return null;
  const baseUrl = stripEndpointPath(urlMatch[0]);
  const keyMatch = text.match(/(?:sk-[a-zA-Z0-9_-]{4,}|gsk_[a-zA-Z0-9_-]{4,}|AIza[a-zA-Z0-9_-]{8,})/);
  const apiKey = keyMatch ? keyMatch[0] : '';
  const hostLabel = providerNameFromUrl(baseUrl);
  let name = hostLabel;
  let suffix = 2;
  while ((config.providers || []).some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    name = `${hostLabel}-${suffix++}`;
  }
  const matchedPreset = PROVIDER_PRESETS.find((p) => p.baseUrl && baseUrl.startsWith(p.baseUrl));
  const requestedModel = extractRequestedModel(text);
  const wantsAgent = /agent|ایجنت|کلید|سقف|بودجه|ارزان|rpm|محدودیت/i.test(text);
  if (wantsAgent) {
    const costMatch = text.match(/(?:سقف|بودجه|max_cost)[^\d]{0,12}(\d+(?:\.\d+)?)/i);
    const rpmMatch = text.match(/(\d+)\s*(?:درخواست|rpm)/i);
    const proposal = {
      action: 'setup_agent',
      payload: {
        provider: {
          name,
          preset: matchedPreset ? matchedPreset.id : 'custom',
          baseUrl,
          apiKey,
        },
        key: {
          name: `${name}-agent`,
          type: 'cheapest',
          models: requestedModel ? [`${name}/${requestedModel}`] : [],
          max_cost: costMatch ? Number(costMatch[1]) : 0,
          rpm: rpmMatch ? Number(rpmMatch[1]) : 60,
          fallback_free: true,
          ignore_client_model: true,
        },
      },
      explanation_fa: `ساخت سرویس‌دهنده "${name}" و کلید مجازی "${name}-agent" آماده اعمال است.`,
    };
    const v = validateProposal(proposal, config);
    return {
      ok: v.valid,
      attempts: 1,
      repaired: false,
      modelUsed: 'local-bootstrap',
      proposal,
      errors: v.errors,
      warnings: v.warnings,
    };
  }
  const proposal = {
    action: 'add_provider',
    payload: {
      name,
      preset: matchedPreset ? matchedPreset.id : 'custom',
      baseUrl,
      apiKey,
    },
    explanation_fa: `افزودن سرویس‌دهنده "${name}" آماده اعمال است.`,
  };
  const v = validateProposal(proposal, config);
  return {
    ok: v.valid,
    attempts: 1,
    repaired: false,
    modelUsed: 'local-bootstrap',
    proposal,
    errors: v.errors,
    warnings: v.warnings,
  };
}

export async function completeChatInputRequest({ input, storage, monitor, circuitBreaker }) {
  const config = storage.getConfig();
  const mode = String(input?.mode || 'new_key_agent');
  const existingProviderId = String(input?.existingProviderId || '').trim();
  const presetId = String(input?.preset || 'custom').trim();
  const targetModel = String(input?.targetModel || '').trim();
  const keyName = String(input?.keyName || '').trim() || `${String(input?.providerName || 'agent').trim()}-key`;
  const publicUrl = config.settings?.publicUrl || '';

  if (mode === 'use_existing') {
    const prov = config.providers.find((p) => p.id === existingProviderId);
    if (!prov) {
      return { ok: false, status: 404, error: 'سرویس‌دهنده انتخاب‌شده یافت نشد.' };
    }
    const modelSpec = targetModel
      ? (targetModel.startsWith(`${prov.name}/`) ? targetModel : `${prov.name}/${targetModel}`)
      : '';
    const models = [];
    if (modelSpec) models.push(modelSpec);
    for (const m of prov.models || []) {
      const fullId = `${prov.name}/${m.id}`;
      if (m.isFree && !models.includes(fullId) && models.length < 4) {
        models.push(fullId);
      }
    }
    const strategy = normalizeStrategyInput(
      {
        type: 'ordered',
        models,
        max_cost: Number(input?.maxCost) || 0,
        rpm: Number(input?.rpm) || 60,
        fallback_free: true,
        ignore_client_model: true,
      },
      config.settings.defaultBudgetAlertPct
    );
    const newKey = {
      id: `key_${crypto.randomBytes(6).toString('hex')}`,
      name: keyName,
      token: `sk-lr-${crypto.randomBytes(18).toString('hex')}`,
      enabled: true,
      strategy,
      customerName: String(input?.customerName || '').trim(),
      createdAt: new Date().toISOString(),
    };
    config.keys.push(newKey);
    storage.saveConfig(config);
    monitor.emit({
      type: 'config_applied',
      level: 'success',
      provider: prov.name,
      keyName: newKey.name,
      message: `کلید مجازی "${newKey.name}" با استفاده از "${prov.name}" ساخته شد.`,
    });
    return {
      ok: true,
      provider: sanitizeProviderForApi(prov),
      createdKey: newKey,
      message: `کلید مجازی "${newKey.name}" روی سرویس "${prov.name}" ساخته شد و آماده استفاده است.`,
    };
  }

  // Modes that save/update a provider key & verify connectivity before committing
  const existingProv = existingProviderId
    ? config.providers.find((p) => p.id === existingProviderId)
    : null;
  const apiKey = String(input?.apiKey || '').trim();
  if (!apiKey && (!existingProv || !existingProv.apiKey)) {
    const presetObj = getPreset(presetId);
    if (presetObj.requiresKey && String(input?.authType || 'auto') !== 'none') {
      return {
        ok: false,
        status: 400,
        needsReauth: true,
        error: 'لطفاً کلید API معتبر خود را وارد کنید.',
      };
    }
  }

  let prov;
  let isNew = false;
  if (existingProv) {
    prov = existingProv;
    if (input?.baseUrl && String(input.baseUrl).trim()) prov.baseUrl = validateProviderUrl(input.baseUrl);
    if (apiKey) prov.apiKey = apiKey;
    if (input?.authType && ALLOWED_AUTH_TYPES.includes(input.authType)) prov.authType = input.authType;
    if (input?.siteUrl !== undefined) prov.siteUrl = String(input.siteUrl || '').trim();
    if (input?.appTitle !== undefined) prov.appTitle = String(input.appTitle || '').trim();
    if (input?.organization !== undefined) prov.organization = String(input.organization || '').trim();
    if (input?.extraHeaders !== undefined && String(input.extraHeaders || '').trim()) {
      prov.extraHeaders = normalizeExtraHeaders(input.extraHeaders);
    }
    prov.enabled = true;
  } else {
    isNew = true;
    let provName = String(input?.providerName || presetId || 'custom').trim();
    let suffix = 2;
    const baseName = provName;
    while (config.providers.some((p) => p.name.toLowerCase() === provName.toLowerCase())) {
      provName = `${baseName}-${suffix++}`;
    }
    prov = createProviderRecord({
      name: provName,
      preset: presetId,
      baseUrl: input?.baseUrl,
      apiKey,
      enabled: true,
      authType: input?.authType || 'auto',
      siteUrl: input?.siteUrl || '',
      appTitle: input?.appTitle || '',
      organization: input?.organization || '',
      extraHeaders: input?.extraHeaders || '',
    });
  }

  const probe = await discoverProviderModels(prov, 9000, { publicUrl, settings: config.settings });
  prov.lastCheckedAt = new Date().toISOString();
  prov.lastLatencyMs = probe.latencyMs;
  if (!probe.ok) {
    prov.lastStatus = 'error';
    prov.lastError = probe.error;
    const unreachable = probe.errorStatus === 0 || probe.errorCode === 'network_error';
    if (!isNew) {
      storage.saveConfig(config);
    } else if (unreachable) {
      // The site itself could not be reached (DNS/firewall/missing proxy) — the
      // credentials were never tested. Keep the provider so the user only has to
      // fix access (e.g. upstream proxy) and re-test, instead of losing the entry.
      config.providers.push(prov);
      storage.saveConfig(config);
      monitor.emit({
        type: 'config_applied',
        level: 'warning',
        provider: prov.name,
        message: `سرویس‌دهنده "${prov.name}" بدون تأیید اتصال ذخیره شد.`,
      });
      return {
        ok: false,
        status: 422,
        needsReauth: false,
        errorCode: probe.errorCode || 'network_error',
        providerSaved: true,
        provider: sanitizeProviderForApi(prov),
        error: `${probe.error} — با این حال سرویس‌دهنده "${prov.name}" ذخیره شد؛ دسترسی را اصلاح کنید (مثلاً پروکسی بالادست در تنظیمات) و دوباره «تست اتصال» را بزنید.`,
      };
    }
    return {
      ok: false,
      status: 422,
      needsReauth: Boolean(probe.needsReauth),
      errorCode: probe.errorCode || 'probe_failed',
      error: probe.error || 'تست اتصال با این کلید ناموفق بود.',
    };
  }

  prov.lastStatus = 'online';
  prov.models = probe.models;
  prov.lastError = null;
  if (circuitBreaker) circuitBreaker.recordSuccess(prov.id, prov.name);
  if (isNew) {
    config.providers.push(prov);
  }

  let createdKey = null;
  if (mode !== 'save_provider_only') {
    const models = [];
    if (targetModel) {
      models.push(targetModel.startsWith(`${prov.name}/`) ? targetModel : `${prov.name}/${targetModel}`);
    }
    for (const m of prov.models || []) {
      const fullId = `${prov.name}/${m.id}`;
      if (m.isFree && !models.includes(fullId) && models.length < 4) {
        models.push(fullId);
      }
    }
    const strategy = normalizeStrategyInput(
      {
        type: 'ordered',
        models,
        max_cost: Number(input?.maxCost) || 0,
        rpm: Number(input?.rpm) || 60,
        fallback_free: true,
        ignore_client_model: true,
      },
      config.settings.defaultBudgetAlertPct
    );
    createdKey = {
      id: `key_${crypto.randomBytes(6).toString('hex')}`,
      name: keyName,
      token: `sk-lr-${crypto.randomBytes(18).toString('hex')}`,
      enabled: true,
      strategy,
      customerName: String(input?.customerName || '').trim(),
      createdAt: new Date().toISOString(),
    };
    config.keys.push(createdKey);
  }

  // Auto-curate the target model into the static catalog (with upstream host discovery)
  let curatedModel = null;
  if (createdKey && targetModel) {
    try {
      const curated = await curateStaticModel(config, {
        modelId: targetModel.startsWith(`${prov.name}/`) ? targetModel.slice(prov.name.length + 1) : targetModel,
        provider: prov,
        ownedBy: targetModel.includes('/') ? targetModel.split('/')[0] : prov.name,
        strategyType: String(input?.strategyType || 'ordered'),
        discoverHosts: true,
        publicUrl,
        source: 'assistant',
      });
      curatedModel = curated.record;
    } catch {
      curatedModel = null;
    }

    // First-class strategy bound to this model; the customer key is issued against it
    try {
      const strategyRecord = normalizeStrategyRecord({
        name: createdKey.name,
        sourceType: 'model',
        enabled: true,
        strategy: {
          type: String(input?.strategyType || 'ordered'),
          models: [targetModel.startsWith(`${prov.name}/`) ? targetModel : `${prov.name}/${targetModel}`],
          fallback_free: true,
          ignore_client_model: true,
          rpm: Number(input?.rpm) || 60,
          max_cost: Number(input?.maxCost) || 0,
        },
        schedule: input?.schedule || {},
        fallbackStrategyId: input?.fallbackStrategyId || null,
      });
      config.strategies = [...(config.strategies || []), strategyRecord];
      createdKey.strategyId = strategyRecord.id;
      createdKey.strategySnapshot = strategyRecord.strategy;
    } catch {
      // strategy binding is best-effort; the key keeps its embedded strategy
    }
  }

  storage.saveConfig(config);
  monitor.emit({
    type: 'config_applied',
    level: 'success',
    provider: prov.name,
    ...(createdKey ? { keyName: createdKey.name } : {}),
    message: createdKey
      ? `سرویس "${prov.name}" متصل (${prov.models.length} مدل) و کلید مجازی "${createdKey.name}" ساخته شد.`
      : `سرویس "${prov.name}" با ${prov.models.length} مدل متصل و ذخیره شد.`,
  });

  return {
    ok: true,
    provider: sanitizeProviderForApi(prov),
    testReport: buildProviderTestReport(prov, probe),
    createdKey,
    ...(curatedModel ? { curatedModel } : {}),
    message: createdKey
      ? `اتصال به "${prov.name}" تأیید شد (${prov.models.length} مدل، ${probe.latencyMs}ms) و کلید مجازی "${createdKey.name}" آماده استفاده است:`
      : `اتصال به "${prov.name}" با موفقیت تأیید شد (${prov.models.length} مدل، ${probe.latencyMs}ms).`,
  };
}

export async function runConfigAssistant({ storage, message, history = [], requestedModel = '', monitor = null, circuitBreaker = null }) {
  const config = storage.getConfig();

  // 1. Check immediately for SDK code snippet / placeholder API key needing user input
  const intent = analyzeSetupIntent(message, config);
  if (intent?.kind === 'needs_input') {
    const tr = monitor?.emitAiTrace?.({
      source: 'assistant',
      provider: 'local',
      model: 'local-intent-extractor',
      endpoint: '/api/chatconfig',
      attempt: 1,
      status: 200,
      ok: true,
      latencyMs: 1,
      requestPayload: { message: String(message || '').slice(0, 600) },
      responsePayload: intent.inputRequest,
    });
    return {
      ok: true,
      isInputRequest: true,
      attempts: 0,
      repaired: false,
      modelUsed: 'local-intent-extractor',
      sessionTitle: deriveSessionTitle(message, { action: 'ask_input', payload: intent.inputRequest }),
      inputRequest: intent.inputRequest,
      proposal: null,
      errors: [],
      warnings: [],
      traces: tr ? [tr] : [],
      message: intent.message,
    };
  }
  if (intent?.kind === 'proposal') {
    const tr = monitor?.emitAiTrace?.({
      source: 'assistant',
      provider: 'local',
      model: 'local-intent-extractor',
      endpoint: '/api/chatconfig',
      attempt: 1,
      status: 200,
      ok: true,
      latencyMs: 1,
      requestPayload: { message: String(message || '').slice(0, 600) },
      responsePayload: intent.result.proposal,
    });
    return { ...intent.result, traces: tr ? [tr] : [] };
  }

  const modelCand = selectAssistantModel(config, requestedModel);
  if (!modelCand) {
    const bootstrapped = tryBootstrapSetupFromMessage(message, config);
    if (bootstrapped) {
      const tr = monitor?.emitAiTrace?.({
        source: 'assistant',
        provider: 'local',
        model: 'local-bootstrap',
        endpoint: '/api/chatconfig',
        attempt: 1,
        status: 200,
        ok: true,
        latencyMs: 1,
        requestPayload: { message },
        responsePayload: bootstrapped.proposal,
      });
      return { ...bootstrapped, traces: tr ? [tr] : [] };
    }
    return {
      ok: true,
      isReply: true,
      attempts: 0,
      modelUsed: null,
      proposal: null,
      errors: [],
      warnings: [],
      traces: [],
      message:
        'هنوز هیچ سرویس‌دهنده‌ای به پنل متصل نیست. می‌توانید همین‌جا آدرس سایت و کلید API را بفرستید (مثلاً https://api.groq.com/openai/v1 با کلید ...) تا سرویس‌دهنده و Agent برایتان ساخته شود، یا از سربرگ «اتصال Provider ها» یک سرویس اضافه کنید.',
    };
  }

  const trimmedHistory = Array.isArray(history)
    ? history
        .slice(-6)
        .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
        .map((h) => ({ role: h.role, content: h.content.slice(0, 2000) }))
    : [];

  const systemPrompt = buildSystemPrompt(config, message);
  const candidateQueue = buildFallbackAssistantCandidates(config, modelCand, 4);
  const traces = [];
  const publicUrl = config.settings?.publicUrl || '';
  const triedModelIds = new Set();
  const failedAuthProviderIds = new Set();

  let retryPolicy;
  try {
    retryPolicy = normalizeRetryPolicy(config.settings?.retryPolicy || {}, DEFAULT_RETRY_POLICY);
  } catch {
    retryPolicy = { ...DEFAULT_RETRY_POLICY };
  }
  const maxNetRetries = retryPolicy.enabled && retryPolicy.retryAssistant ? retryPolicy.maxRetries : 0;
  const assistantTimeoutMs = retryPolicy.assistantTimeoutMs || 25000;

  let lastRaw = '';
  let lastErrors = [];
  let lastWarnings = [];
  let parsedProposal = null;
  let attemptsDone = 0;
  let lastFatalErr = null;
  let lastCandUsed = modelCand;

  for (let cIdx = 0; cIdx < candidateQueue.length; cIdx++) {
    const cand = candidateQueue[cIdx];
    if (failedAuthProviderIds.has(cand.provider.id)) continue;
    lastCandUsed = cand;
    triedModelIds.add(cand.fullId);

    let messages = [
      { role: 'system', content: systemPrompt },
      ...trimmedHistory,
      { role: 'user', content: String(message || '').trim() },
    ];

    let moveToNextModel = false;
    let netRetriesUsed = 0;
    let jsonAttempt = 1;

    while (jsonAttempt <= 2) {
      attemptsDone += 1;
      try {
        const invoked = await invokeAssistantModel(cand, messages, attemptsDone, monitor, publicUrl, assistantTimeoutMs, config.settings);
        lastRaw = invoked.text;
        lastFatalErr = null;
        if (invoked.trace) traces.push(invoked.trace);

        if (!lastRaw.includes('{') && jsonAttempt === 2 && lastRaw.trim()) {
          return {
            ok: true,
            isReply: true,
            attempts: attemptsDone,
            repaired: false,
            modelUsed: cand.fullId,
            sessionTitle: deriveSessionTitle(message, null),
            proposal: null,
            errors: [],
            warnings: [],
            traces,
            message: lastRaw.trim(),
          };
        }
        parsedProposal = repairProposalModelIds(extractJsonFromModelText(lastRaw), message);
        const validation = validateProposal(parsedProposal, config);
        lastErrors = validation.errors;
        lastWarnings = validation.warnings;

        if (validation.valid) {
          const sessionTitle = deriveSessionTitle(message, parsedProposal);
          if (parsedProposal.action === 'reply') {
            return {
              ok: true,
              isReply: true,
              attempts: attemptsDone,
              repaired: jsonAttempt > 1,
              modelUsed: cand.fullId,
              sessionTitle,
              proposal: null,
              errors: [],
              warnings: lastWarnings,
              traces,
              message: parsedProposal.payload?.message || parsedProposal.explanation_fa || '',
            };
          }
          if (parsedProposal.action === 'test_provider') {
            const pTarget = parsedProposal.payload || {};
            const targets = (config.providers || []).filter((p) =>
              pTarget.providerId || pTarget.providerName || pTarget.name
                ? p.id === pTarget.providerId || p.name === pTarget.providerName || p.name === pTarget.name
                : p.enabled !== false
            );
            const reports = [];
            for (const prov of targets) {
              const probe = await discoverProviderModels(prov, 8000, { publicUrl, settings: config.settings });
              prov.lastCheckedAt = new Date().toISOString();
              prov.lastLatencyMs = probe.latencyMs;
              if (probe.ok) {
                prov.lastStatus = 'online';
                prov.models = probe.models;
                prov.lastError = null;
                if (circuitBreaker) circuitBreaker.recordSuccess(prov.id, prov.name);
              } else {
                prov.lastStatus = 'error';
                prov.lastError = probe.error;
              }
              reports.push(buildProviderTestReport(prov, probe));
            }
            storage.saveConfig(config);
            return {
              ok: true,
              isReply: true,
              attempts: attemptsDone,
              repaired: jsonAttempt > 1,
              modelUsed: cand.fullId,
              sessionTitle,
              testReports: reports,
              proposal: null,
              errors: [],
              warnings: lastWarnings,
              traces,
              message:
                reports.length === 0
                  ? 'هیچ سرویس‌دهنده فعالی برای تست یافت نشد.'
                  : parsedProposal.explanation_fa || `تست ${reports.length} سرویس‌دهنده انجام شد.`,
            };
          }
          if (parsedProposal.action === 'diagnostics_report') {
            const offline = (config.providers || []).filter((p) => p.lastStatus === 'error').map((p) => p.name);
            const openCircuits = circuitBreaker
              ? circuitBreaker.getAllStates(config.providers).filter((c) => c.state !== 'closed')
              : [];
            const lines = [
              `سرویس‌دهنده‌ها: ${(config.providers || []).length} عدد (${offline.length ? `خطا در: ${offline.join('، ')}` : 'همه سالم'})`,
              `کلیدهای مجازی: ${(config.keys || []).length} عدد`,
              `مدارشکن‌های باز: ${openCircuits.length ? openCircuits.map((c) => c.providerName).join('، ') : 'ندارد'}`,
            ];
            return {
              ok: true,
              isReply: true,
              attempts: attemptsDone,
              repaired: jsonAttempt > 1,
              modelUsed: cand.fullId,
              sessionTitle,
              proposal: null,
              errors: [],
              warnings: lastWarnings,
              traces,
              message: `${parsedProposal.explanation_fa ? parsedProposal.explanation_fa + '\n' : ''}${lines.join('\n')}`,
            };
          }
          if (parsedProposal.action === 'ask_input') {
            return {
              ok: true,
              isInputRequest: true,
              attempts: attemptsDone,
              repaired: jsonAttempt > 1,
              modelUsed: cand.fullId,
              sessionTitle,
              inputRequest: buildInputRequestFromProposal(parsedProposal, config),
              proposal: null,
              errors: [],
              warnings: lastWarnings,
              traces,
              message: parsedProposal.explanation_fa || parsedProposal.payload?.message || 'لطفاً اطلاعات زیر را تکمیل کنید:',
            };
          }
          return {
            ok: true,
            attempts: attemptsDone,
            repaired: jsonAttempt > 1,
            modelUsed: cand.fullId,
            sessionTitle,
            proposal: parsedProposal,
            errors: [],
            warnings: lastWarnings,
            traces,
          };
        }

        // JSON parsed or schema validation failed -> allow 1 JSON-repair retry on same model
        if (jsonAttempt === 1) {
          messages = [
            ...messages,
            { role: 'assistant', content: lastRaw || '{}' },
            {
              role: 'user',
              content: `Your previous JSON was invalid or failed validation with these errors:\n${lastErrors.join('\n')}\nFix the errors and return ONLY a valid JSON object.`,
            },
          ];
          jsonAttempt = 2;
          continue;
        }
        break;
      } catch (err) {
        if (err?.aiTrace && !traces.includes(err.aiTrace)) traces.push(err.aiTrace);
        lastErrors = [err?.message || 'خطا در تحلیل خروجی مدل'];

        // HTTP / upstream / transport errors MUST NOT send fake JSON repair prompts to the same model!
        if (err?.httpStatus !== undefined || err?.isTransportError) {
          lastFatalErr = err;
          const failureInfo = {
            status: err.httpStatus || 0,
            isTimeout: Boolean(err.isTimeout),
            isNetworkError: Boolean(err.isTransportError),
            isStreamError: false,
          };
          if (!err.needsReauth && netRetriesUsed < maxNetRetries && isRetryableFailure(failureInfo, retryPolicy)) {
            netRetriesUsed += 1;
            const delayMs = computeRetryDelayMs(netRetriesUsed - 1, retryPolicy, err.retryAfterHeader || '');
            monitor?.emit?.({
              type: 'request_retried',
              level: 'warning',
              provider: cand.provider.name,
              model: cand.modelId,
              message: `تلاش مجدد دستیار (${netRetriesUsed}/${maxNetRetries}) برای ${cand.fullId} پس از ${delayMs}ms: ${err.message}`,
            });
            await sleep(delayMs);
            continue;
          }

          // 401/403 on a provider won't fix on another model from the SAME provider
          if (err.needsReauth) {
            failedAuthProviderIds.add(cand.provider.id);
          }
          // Exhausted retries or non-retryable HTTP error -> try next eligible model in candidateQueue
          moveToNextModel = true;
          break;
        }

        // JSON syntax parse failure -> retry once with repair prompt on same model
        if (jsonAttempt === 1) {
          messages = [
            ...messages,
            { role: 'assistant', content: lastRaw || '{}' },
            {
              role: 'user',
              content: `Your previous output could not be parsed as valid JSON (${lastErrors.join(', ')}). Return ONLY a valid JSON object matching { "action": "...", "payload": { ... }, "explanation_fa": "..." }.`,
            },
          ];
          jsonAttempt = 2;
          continue;
        }
        break;
      }
    }

    if (!moveToNextModel) {
      break;
    }
  }

  if (lastFatalErr) {
    if (lastFatalErr.needsReauth || lastFatalErr.httpStatus === 429) {
      const bootstrapped = tryBootstrapSetupFromMessage(message, config);
      if (bootstrapped && bootstrapped.ok) {
        return {
          ...bootstrapped,
          sessionTitle: deriveSessionTitle(message, bootstrapped.proposal),
          traces,
          warnings: [
            ...(bootstrapped.warnings || []),
            `توجه: درخواست به "${lastCandUsed.provider.name}" با خطا روبرو شد؛ پیشنهاد پیکربندی به‌صورت محلی از پیام شما ساخته شد.`,
          ],
        };
      }
    }
    const allCatalog = buildModelCatalog(config.providers || []);
    const alternativeModels = allCatalog
      .filter((c) => !triedModelIds.has(c.fullId))
      .sort((a, b) => Number(b.isFree) - Number(a.isFree))
      .slice(0, 6)
      .map((c) => ({ fullId: c.fullId, isFree: c.isFree, providerName: c.provider.name }));

    return {
      ok: false,
      attempts: attemptsDone,
      repaired: false,
      modelUsed: lastCandUsed.fullId,
      sessionTitle: deriveSessionTitle(message, null),
      needsReauth: Boolean(lastFatalErr.needsReauth),
      rateLimited: lastFatalErr.httpStatus === 429,
      errorCode: lastFatalErr.errorCode || null,
      failedProviderId: lastCandUsed.provider.id,
      failedProviderName: lastCandUsed.provider.name,
      alternativeModels,
      proposal: null,
      errors: lastErrors,
      warnings: lastWarnings,
      traces,
      message: lastFatalErr.message,
    };
  }

  return {
    ok: false,
    attempts: attemptsDone,
    repaired: false,
    modelUsed: lastCandUsed.fullId,
    proposal: parsedProposal,
    errors: lastErrors,
    warnings: lastWarnings,
    traces,
    message: `دستیار پس از ${attemptsDone} تلاش نتوانست پیشنهاد معتبری تولید کند: ${lastErrors.join(' | ')}`,
  };
}

export const WIZARD_GUIDANCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary_fa', 'recommended_strategy', 'steps', 'warnings_fa'],
  properties: {
    summary_fa: { type: 'string', description: 'جمع‌بندی کوتاه فارسی دربارهٔ مدل و تنوع سرویس‌دهنده‌ها' },
    recommended_strategy: { type: 'string', enum: STRATEGY_TYPES },
    ignore_client_model: { type: 'boolean' },
    fallback_free: { type: 'boolean' },
    preferred_providers: {
      type: 'array',
      description: 'نام سرویس‌دهنده‌های بالادست که به‌ترتیب اولویت پیشنهاد می‌شوند',
      items: { type: 'string' },
    },
    suggested_key_name: { type: 'string' },
    steps: {
      type: 'array',
      description: 'گام‌های اجرایی به‌ترتیب برای پیکربندی مسیر مدل',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title_fa', 'detail_fa'],
        properties: {
          title_fa: { type: 'string' },
          detail_fa: { type: 'string' },
          field_updates: { type: 'object' },
        },
      },
    },
    warnings_fa: { type: 'array', items: { type: 'string' } },
  },
};

// Small/free base models often ignore a custom schema and answer with their
// instinctive shape (e.g. an assistant proposal). Map any plausible shape into
// the guidance contract so the UI always gets { summary_fa, steps, ... }.
export function normalizeGuidance(raw, fallbackStrategy = 'ordered') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const payload = src.payload && typeof src.payload === 'object' ? src.payload : {};
  const pick = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== '');

  const strategyCandidates = [
    src.recommended_strategy,
    src.strategy,
    payload.providerStrategy?.type,
    payload.strategy,
    payload.modelStrategies?.[0]?.strategy,
  ];
  const recommended_strategy = strategyCandidates.find((s) => STRATEGY_TYPES.includes(s)) || fallbackStrategy;

  const rawSteps = Array.isArray(src.steps) ? src.steps : Array.isArray(payload.steps) ? payload.steps : [];
  const steps = rawSteps
    .map((s, i) => {
      if (typeof s === 'string') return { title_fa: `گام ${i + 1}`, detail_fa: s };
      if (!s || typeof s !== 'object') return null;
      const title = pick(s.title_fa, s.title, s.name, s.step);
      const detail = pick(s.detail_fa, s.detail, s.description, s.action_fa, s.action);
      if (!title && !detail) return null;
      return {
        title_fa: String(title || `گام ${i + 1}`),
        detail_fa: String(detail || title || ''),
        ...(s.field_updates && typeof s.field_updates === 'object' ? { field_updates: s.field_updates } : {}),
      };
    })
    .filter(Boolean);

  const preferred = Array.isArray(src.preferred_providers)
    ? src.preferred_providers
    : Array.isArray(payload.providerStrategy?.providers)
      ? payload.providerStrategy.providers
      : Array.isArray(payload.modelStrategies?.[0]?.fallbacks)
        ? [payload.modelStrategies[0].primary, ...payload.modelStrategies[0].fallbacks].filter(Boolean)
        : [];

  const summary = pick(src.summary_fa, src.explanation_fa, src.summary, payload.summary, src.session_title_fa);
  const warnings = Array.isArray(src.warnings_fa) ? src.warnings_fa : Array.isArray(src.warnings) ? src.warnings : [];

  return {
    summary_fa: String(summary || 'پیکربندی مسیر این مدل آماده است.'),
    recommended_strategy,
    ignore_client_model: src.ignore_client_model ?? payload.ignore_client_model,
    fallback_free: src.fallback_free ?? payload.fallback_free,
    preferred_providers: preferred.map(String).slice(0, 12),
    suggested_key_name: String(pick(src.suggested_key_name, payload.name, payload.key?.name) || ''),
    steps: steps.slice(0, 6),
    warnings_fa: warnings.map(String).slice(0, 6),
  };
}

// Ask the configured base model for a structured setup plan for a resolved
// model profile. Returns a graceful failure object when no model is reachable
// so the wizard panel still renders its deterministic content.
export async function runWizardGuidance({ storage, profile, url, message = '', monitor = null, requestedModel = '' }) {
  const config = storage.getConfig();
  const cand = selectAssistantModel(config, requestedModel);
  if (!cand) {
    return { ok: false, skipped: true, error: 'هیچ مدل پایه‌ای برای تولید دستورالعمل در دسترس نیست.' };
  }

  const context = {
    userMessage: String(message || '').slice(0, 800),
    url: String(url || '').slice(0, 400),
    model: profile
      ? {
          modelId: profile.modelId,
          displayName: profile.displayName,
          description: String(profile.description || '').slice(0, 400),
          modality: profile.modality,
          contextLength: profile.contextLength,
          isFree: profile.isFree,
          endpoints: (profile.endpoints || []).slice(0, 12).map((e) => ({
            provider: e.providerName,
            promptPerMillion: e.promptPerMillion,
            completionPerMillion: e.completionPerMillion,
            latencyMs: e.latencyMs,
            uptimePct: e.uptimePct,
            status: e.status,
          })),
        }
      : null,
    existingProviders: (config.providers || []).map((p) => ({ name: p.name, preset: p.preset })),
    strategyTypes: STRATEGY_TYPES,
  };

  const system = [
    'You are the LiteRoute setup planner. Given a resolved model profile (identity, pricing per upstream provider), produce a STRUCTURED setup plan in Persian.',
    'Recommend a routing strategy type based on the profile (free_first when the model has both free and paid providers or the requested variant is :free, cheapest when a clear price winner exists, latency_first when one provider is clearly fastest, fallback_chain when many comparable endpoints exist, otherwise ordered).',
    'Give 2-4 ordered, concrete steps. Every step must have a short Persian title_fa and a one-sentence Persian detail_fa. Do NOT invent providers that are not in the profile.',
    'Output ONLY a single JSON object matching the schema. No markdown fences.',
  ].join('\n');

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: `Profile:\n${JSON.stringify(context)}\n\nReturn the JSON plan.` },
  ];

  try {
    const invoked = await invokeAssistantModel(
      cand,
      messages,
      1,
      monitor,
      config.settings?.publicUrl || '',
      Math.min(20000, Number(config.settings?.retryPolicy?.assistantTimeoutMs) || 20000),
      config.settings
    );
    const parsed = extractJsonFromModelText(invoked.text || '{}');
    const rec = profile?.recommendations || {};
    const heuristic =
      profile?.requestedVariant === 'free' || (rec.freeCount > 0 && rec.paidCount > 0)
        ? 'free_first'
        : rec.cheapest
          ? 'cheapest'
          : 'ordered';
    return {
      ok: true,
      guidance: normalizeGuidance(parsed, heuristic),
      modelUsed: cand.fullId,
      trace: invoked.trace || null,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'تولید دستورالعمل ناموفق بود.', modelUsed: cand.fullId };
  }
}

export async function applyConfigProposal({ proposal, storage, monitor, circuitBreaker }) {
  const config = storage.getConfig();
  const validation = validateProposal(proposal, config);
  if (!validation.valid) {
    const err = new Error(`پیشنهاد نامعتبر است و قابل اعمال نیست: ${validation.errors.join(' | ')}`);
    err.validationErrors = validation.errors;
    throw err;
  }

  const { action, payload } = proposal;
  let summaryFa = proposal.explanation_fa || '';

  if (action === 'create_key') {
    const stRaw = payload.strategy && typeof payload.strategy === 'object' ? payload.strategy : payload;
    const newKey = {
      id: `key_${crypto.randomBytes(6).toString('hex')}`,
      name: String(payload.name).trim(),
      token: `sk-lr-${crypto.randomBytes(18).toString('hex')}`,
      enabled: payload.enabled !== false,
      strategy: normalizeStrategyInput(stRaw, config.settings.defaultBudgetAlertPct),
      createdAt: new Date().toISOString(),
    };
    config.keys.push(newKey);
    storage.saveConfig(config);
    monitor.emit({
      type: 'config_applied',
      level: 'success',
      keyName: newKey.name,
      message: `کلید مجازی "${newKey.name}" از طریق دستیار ساخته شد.`,
    });
    return { action, summaryFa, createdKey: newKey, config };
  }

  if (action === 'update_key') {
    let target = config.keys.find(
      (k) => k.id === payload.keyId || k.name === payload.keyName || k.name === payload.name
    );
    if (!target && config.keys.length === 1) {
      target = config.keys[0];
    }
    const stPatch = payload.strategy && typeof payload.strategy === 'object' ? payload.strategy : payload;
    if (payload.name && payload.keyId) target.name = String(payload.name).trim();
    if (payload.enabled !== undefined) target.enabled = Boolean(payload.enabled);
    target.strategy = normalizeStrategyInput(
      { ...target.strategy, ...stPatch },
      config.settings.defaultBudgetAlertPct
    );
    storage.saveConfig(config);
    monitor.emit({
      type: 'config_applied',
      level: 'success',
      keyName: target.name,
      message: `کلید مجازی "${target.name}" با دستیار به‌روزرسانی شد.`,
    });
    return { action, summaryFa, updatedKey: target, config };
  }

  if (action === 'delete_key') {
    const target = config.keys.find(
      (k) => k.id === payload.keyId || k.name === payload.keyName || k.name === payload.name
    );
    config.keys = config.keys.filter((k) => k.id !== target.id);
    storage.saveConfig(config);
    monitor.emit({
      type: 'config_applied',
      level: 'info',
      keyName: target.name,
      message: `کلید مجازی "${target.name}" حذف شد.`,
    });
    return { action, summaryFa, config };
  }

  if (action === 'add_provider') {
    const prov = createProviderRecord({
      name: payload.name,
      preset: payload.preset || 'custom',
      baseUrl: payload.baseUrl,
      apiKey: payload.apiKey || '',
      enabled: payload.enabled !== false,
      authType: payload.authType || 'auto',
      siteUrl: payload.siteUrl || '',
      appTitle: payload.appTitle || '',
      organization: payload.organization || '',
      extraHeaders: payload.extraHeaders || {},
      defaultParams: payload.defaultParams || {},
      apiPool: payload.apiPool || [],
      providerStrategy: payload.providerStrategy || {},
      hostRouting: payload.hostRouting || {},
    });
      const probe = await discoverProviderModels(prov, 6000, { publicUrl: config.settings?.publicUrl || '', settings: config.settings });
    prov.lastCheckedAt = new Date().toISOString();
    prov.lastLatencyMs = probe.latencyMs;
    if (probe.ok) {
      prov.lastStatus = 'online';
      prov.models = probe.models;
    } else {
      prov.lastStatus = 'error';
      prov.lastError = probe.error;
    }
    config.providers.push(prov);
    storage.saveConfig(config);
    monitor.emit({
      type: 'config_applied',
      level: 'success',
      provider: prov.name,
      message: `provider "${prov.name}" با دستیار اضافه شد.`,
    });
    return { action, summaryFa, testReport: buildProviderTestReport(prov, probe), provider: sanitizeProviderForApi(prov), config };
  }

  if (action === 'update_provider') {
    const prov = config.providers.find(
      (p) => p.id === payload.providerId || p.name === payload.providerName || p.name === payload.name
    );
    let connectionChanged = false;
    let lastProbe = null;
    if (payload.baseUrl) {
      prov.baseUrl = validateProviderUrl(payload.baseUrl);
      connectionChanged = true;
    }
    if (payload.apiKey !== undefined) {
      prov.apiKey = String(payload.apiKey).trim();
      connectionChanged = true;
    }
    if (payload.enabled !== undefined) prov.enabled = Boolean(payload.enabled);
    if (payload.authType !== undefined && ALLOWED_AUTH_TYPES.includes(payload.authType)) {
      prov.authType = payload.authType;
      connectionChanged = true;
    }
    if (payload.siteUrl !== undefined) {
      prov.siteUrl = String(payload.siteUrl || '').trim();
      connectionChanged = true;
    }
    if (payload.appTitle !== undefined) {
      prov.appTitle = String(payload.appTitle || '').trim();
      connectionChanged = true;
    }
    if (payload.organization !== undefined) {
      prov.organization = String(payload.organization || '').trim();
      connectionChanged = true;
    }
    if (payload.extraHeaders !== undefined) {
      prov.extraHeaders = normalizeExtraHeaders(payload.extraHeaders);
      connectionChanged = true;
    }
    if (payload.defaultParams !== undefined) {
      prov.defaultParams = normalizeDefaultParams(payload.defaultParams);
    }
    if (payload.providerStrategy !== undefined) {
      prov.providerStrategy = normalizeProviderStrategy(payload.providerStrategy);
    }
    if (payload.hostRouting !== undefined) {
      prov.hostRouting = normalizeHostRouting(payload.hostRouting);
    }
    if (payload.apiPool !== undefined) {
      prov.apiPool = normalizeApiPool(payload.apiPool, prov.apiPool);
    }
    if (connectionChanged) {
      const probe = await discoverProviderModels(prov, 7000, { publicUrl: config.settings?.publicUrl || '', settings: config.settings });
      lastProbe = probe;
      prov.lastCheckedAt = new Date().toISOString();
      prov.lastLatencyMs = probe.latencyMs;
      if (probe.ok) {
        prov.lastStatus = 'online';
        prov.models = probe.models;
        prov.lastError = null;
        if (circuitBreaker) circuitBreaker.recordSuccess(prov.id, prov.name);
      } else {
        prov.lastStatus = 'error';
        prov.lastError = probe.error;
      }
    }
    storage.saveConfig(config);
    monitor.emit({
      type: 'config_applied',
      level: 'success',
      provider: prov.name,
      message: `تنظیمات provider "${prov.name}" به‌روزرسانی شد.`,
    });
    return {
      action,
      summaryFa,
      ...(lastProbe ? { testReport: buildProviderTestReport(prov, lastProbe) } : {}),
      provider: sanitizeProviderForApi(prov),
      config,
    };
  }

  if (action === 'remove_provider') {
    const prov = config.providers.find(
      (p) => p.id === payload.providerId || p.name === payload.providerName || p.name === payload.name
    );
    config.providers = config.providers.filter((p) => p.id !== prov.id);
    if (circuitBreaker) circuitBreaker.reset(prov.id);
    storage.saveConfig(config);
    monitor.emit({
      type: 'config_applied',
      level: 'info',
      provider: prov.name,
      message: `provider "${prov.name}" حذف شد.`,
    });
    return { action, summaryFa, config };
  }

  if (action === 'update_settings') {
    if (payload.publicUrl !== undefined) config.settings.publicUrl = String(payload.publicUrl).trim();
    if (payload.assistantModel !== undefined) config.settings.assistantModel = String(payload.assistantModel).trim();
    if (payload.upstreamProxy !== undefined) {
      const up = payload.upstreamProxy || {};
      const nextUrl = String(up.url || '').trim();
      const nextEnabled = Boolean(up.enabled) && Boolean(nextUrl);
      if (nextEnabled) {
        config.settings.upstreamProxy = { enabled: true, url: normalizeUpstreamProxyUrl(nextUrl) };
      } else {
        config.settings.upstreamProxy = { enabled: false, url: nextUrl };
      }
    }
    if (payload.defaultBudgetAlertPct !== undefined) {
      config.settings.defaultBudgetAlertPct = Number(payload.defaultBudgetAlertPct);
    }
    if (payload.circuitBreaker) {
      config.settings.circuitBreaker = {
        ...config.settings.circuitBreaker,
        ...(payload.circuitBreaker.failureThreshold !== undefined
          ? { failureThreshold: Number(payload.circuitBreaker.failureThreshold) }
          : {}),
        ...(payload.circuitBreaker.cooldownSeconds !== undefined
          ? { cooldownSeconds: Number(payload.circuitBreaker.cooldownSeconds) }
          : {}),
      };
    }
    if (payload.retryPolicy) {
      config.settings.retryPolicy = normalizeRetryPolicy(
        payload.retryPolicy,
        config.settings?.retryPolicy || DEFAULT_RETRY_POLICY
      );
    }
    storage.saveConfig(config);
    monitor.emit({
      type: 'config_applied',
      level: 'success',
      message: 'تنظیمات سیستم با دستیار به‌روزرسانی شد.',
    });
    return { action, summaryFa, config };
  }

  if (action === 'setup_agent') {
    const provPayload = payload.provider;
    const keyPayload = payload.key;
    const prov = createProviderRecord({
      name: provPayload.name,
      preset: provPayload.preset || 'custom',
      baseUrl: provPayload.baseUrl,
      apiKey: provPayload.apiKey || '',
      enabled: provPayload.enabled !== false,
      authType: provPayload.authType || 'auto',
      siteUrl: provPayload.siteUrl || '',
      appTitle: provPayload.appTitle || '',
      organization: provPayload.organization || '',
      extraHeaders: provPayload.extraHeaders || {},
      defaultParams: provPayload.defaultParams || {},
    });
    const probe = await discoverProviderModels(prov, 8000, { publicUrl: config.settings?.publicUrl || '' });
    prov.lastCheckedAt = new Date().toISOString();
    prov.lastLatencyMs = probe.latencyMs;
    if (probe.ok) {
      prov.lastStatus = 'online';
      prov.models = probe.models;
    } else {
      prov.lastStatus = 'error';
      prov.lastError = probe.error;
    }
    config.providers.push(prov);

    const stRaw = keyPayload.strategy && typeof keyPayload.strategy === 'object' ? keyPayload.strategy : keyPayload;
    const strategy = normalizeStrategyInput(stRaw, config.settings.defaultBudgetAlertPct);
    if ((!strategy.models || strategy.models.length === 0) && prov.models.length > 0) {
      strategy.models = prov.models.map((m) => `${prov.name}/${m.id}`);
    }
    const newKey = {
      id: `key_${crypto.randomBytes(6).toString('hex')}`,
      name: String(keyPayload.name).trim(),
      token: `sk-lr-${crypto.randomBytes(18).toString('hex')}`,
      enabled: keyPayload.enabled !== false,
      strategy,
      createdAt: new Date().toISOString(),
    };

    // If a target model was included in the pasted info, curate it into the
    // static catalog and issue the key against a first-class strategy
    let curatedModel = null;
    const targetModel = String(keyPayload.targetModel || payload.targetModel || '').trim();
    if (targetModel) {
      try {
        const curated = await curateStaticModel(config, {
          modelId: targetModel.startsWith(`${prov.name}/`) ? targetModel.slice(prov.name.length + 1) : targetModel,
          provider: prov,
          ownedBy: targetModel.includes('/') ? targetModel.split('/')[0] : prov.name,
          discoverHosts: probe.ok,
          publicUrl: config.settings?.publicUrl || '',
          source: 'assistant',
        });
        curatedModel = curated.record;
        const strategyRecord = normalizeStrategyRecord({
          name: newKey.name,
          sourceType: 'model',
          enabled: true,
          strategy: {
            type: strategy.type,
            models:
              strategy.models && strategy.models.length > 0
                ? strategy.models
                : [targetModel.startsWith(`${prov.name}/`) ? targetModel : `${prov.name}/${targetModel}`],
            fallback_free: true,
            ignore_client_model: true,
            rpm: strategy.rpm,
            max_cost: strategy.max_cost,
          },
        });
        config.strategies = [...(config.strategies || []), strategyRecord];
        newKey.strategyId = strategyRecord.id;
        newKey.strategySnapshot = strategyRecord.strategy;
      } catch {
        curatedModel = null;
      }
    }

    config.keys.push(newKey);
    storage.saveConfig(config);
    monitor.emit({
      type: 'config_applied',
      level: 'success',
      provider: prov.name,
      keyName: newKey.name,
      message: `Agent "${newKey.name}" همراه با provider "${prov.name}" ساخته شد.`,
    });
    return {
      action,
      summaryFa,
      createdProvider: prov.name,
      provider: sanitizeProviderForApi(prov),
      testReport: buildProviderTestReport(prov, probe),
      createdKey: newKey,
      ...(curatedModel ? { curatedModel } : {}),
      config,
    };
  }

  return { action, summaryFa, config };
}
