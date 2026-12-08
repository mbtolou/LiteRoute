// Command wizard (منوی فرمان‌ها): deterministic free-text → intent + pre-filled fields
// + missing-field list. No LLM involved, so parsing always works offline.
// The wizard UI shows an identity-bearing overview page built from this result and
// submits to the real REST endpoints (providers/models/strategies/settings).

import { PROVIDER_PRESETS } from './providers.js';
import { STRATEGY_TYPES } from './strategies.js';
import {
  extractRequestedModel as extractExplicitModelField,
  parseModelPageUrl,
  providerNameFromUrl as hostLabelForUrl,
  stripEndpointPath as stripEndpointSuffix,
  urlHostname as urlHost,
} from './model-resolver.js';

const PRESET_ALIASES = [
  { id: 'openrouter', words: ['openrouter', 'اوپن روتر', 'اوپن‌روتر'] },
  { id: 'openai', words: ['openai', 'اوپن ای‌آی', 'اوپن‌ای‌آی'] },
  { id: 'anthropic', words: ['anthropic', 'کلاد', 'claude'] },
  { id: 'gemini', words: ['gemini', 'گوگل', 'google'] },
  { id: 'deepseek', words: ['deepseek', 'دیپ‌سیک', 'دیپ سیک'] },
  { id: 'groq', words: ['groq', 'گراک'] },
  { id: 'mistral', words: ['mistral', 'میسترال'] },
  { id: 'xai', words: ['xai', 'grok', 'گراک-ایکس', 'ایکس‌ای‌آی'] },
  { id: 'together', words: ['together', 'تاگثر', 'تاگِذر'] },
  { id: 'fireworks', words: ['fireworks', 'فایروورکس'] },
  { id: 'cerebras', words: ['cerebras', 'سربراس'] },
  { id: 'zai', words: ['z-ai', 'z.ai', 'zai', 'زد-ای‌آی'] },
  { id: 'perplexity', words: ['perplexity', 'پرپلکسیتی'] },
  { id: 'ollama', words: ['ollama', 'اولاما'] },
  { id: 'lmstudio', words: ['lmstudio', 'lm studio', 'ال‌ام استودیو'] },
];

const STRATEGY_TYPE_ALIASES = [
  { type: 'free_first', words: ['رایگان', 'free first', 'free_first', 'فقط free'] },
  { type: 'cheapest', words: ['ارزون', 'ارزان', 'cheap', 'کم‌هزینه', 'کم هزینه'] },
  { type: 'latency_first', words: ['سریع', 'تند', 'latency', 'کم‌تأخیر'] },
  { type: 'quality_first', words: ['کیفیت', 'قوی', 'quality'] },
  { type: 'round_robin', words: ['چرخشی', 'round robin', 'round_robin'] },
  { type: 'fallback_chain', words: ['زنجیره', 'fallback', 'پشتیبان‌محور'] },
  { type: 'budget_aware', words: ['بودجه', 'budget'] },
  { type: 'ordered', words: ['ترتیبی', 'به ترتیب', 'ordered'] },
];

function detectPreset(text) {
  const lower = text.toLowerCase();
  for (const { id, words } of PRESET_ALIASES) {
    if (words.some((w) => lower.includes(w))) return id;
  }
  return '';
}

function detectStrategyType(text) {
  const lower = text.toLowerCase();
  for (const { type, words } of STRATEGY_TYPE_ALIASES) {
    if (words.some((w) => lower.includes(w))) return type;
  }
  return '';
}

// A typed URL decides the preset. Words elsewhere in the text — including the
// model id (deepseek-ai/...) in a curl body — must not label the provider.
function presetIdForUrl(rawUrl) {
  const host = urlHost(rawUrl);
  if (!host) return '';
  const preset = PROVIDER_PRESETS.find((p) => {
    if (!p.baseUrl || p.id === 'custom') return false;
    return urlHost(stripEndpointSuffix(p.baseUrl)) === host;
  });
  return preset?.id || 'custom';
}

function extractQuotedName(text) {
  const patterns = [/«([^»]{2,60})»/, /"([^"]{2,60})"/, /'([^']{2,60})'/, /به اسم\s+([^\s،.]{2,60})/i, /به نام\s+([^\s،.]{2,60})/i, /با نام\s+([^\s،.]{2,60})/i];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) return m[1].trim();
  }
  return '';
}

function extractModelId(text, modelCatalog = []) {
  const source = String(text || '');
  // 0) An explicit model field wins over anything found in the text.
  const explicit = extractExplicitModelField(source);
  if (explicit) return explicit;
  // URLs are addresses, not model identifiers: strip them so their host/path
  // segments cannot match the "org/model" pattern (api-sf1-cdn.deploy.com/api).
  const withoutUrls = source.replace(/https?:\/\/\S+/gi, ' ');
  // 1) exact/partial match against the live provider catalog (most reliable)
  const lower = withoutUrls.toLowerCase();
  for (const entry of modelCatalog) {
    const fullId = String(entry.fullId || '').toLowerCase();
    const modelId = String(entry.modelId || '').toLowerCase();
    if (fullId && lower.includes(fullId)) return entry.modelId;
    if (modelId && modelId.includes('/') && lower.includes(modelId)) return entry.modelId;
    if (modelId && !modelId.includes('/') && new RegExp(`\\b${escapeRegex(modelId)}\\b`).test(lower)) return entry.modelId;
  }
  // 2) org/model pattern in the text itself (e.g. z-ai/glm-5.3-flash)
  const m = /\b([a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9._:-]*(?::(?:free|beta|extended|thinking))?)\b/i.exec(withoutUrls);
  if (m) return m[1];
  // 3) bare model-looking token with a hyphen+digit (e.g. glm-5.3-flash)
  const bare = /\b([a-z][a-z0-9]*(?:-[a-z0-9.]+)+)\b/i.exec(withoutUrls);
  if (bare && /\d/.test(bare[1]) && !/^http/i.test(bare[1])) return bare[1];
  return '';
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectIntent(text) {
  const lower = text.toLowerCase();
  if (/(پروکسی|proxy|فیلترشکن|فیلتر شکن|تحریم)/i.test(lower) && /(خروجی|outbound|تنظیم|بذار|بگذار|روی|از طریق)/i.test(lower)) return 'proxy';
  if (/(استراتژی|strategy)/i.test(lower)) return 'strategy';
  if (/(مدل|model)/i.test(lower)) return 'model';
  if (/(provider|سرویس[‌ ]?دهنده|پرووایدر|پروایدر|سرویس جدید|api)/i.test(lower)) return 'provider';
  return 'unknown';
}

function presetDefaults(presetId) {
  const preset = PROVIDER_PRESETS.find((p) => p.id === presetId);
  if (!preset) return { baseUrl: '', name: '', authType: 'auto' };
  return { baseUrl: preset.baseUrl || '', name: preset.name || presetId, authType: preset.authType || 'auto' };
}

export function parseCommand(text, context = {}) {
  const raw = String(text || '').trim();
  const providers = Array.isArray(context.providers) ? context.providers : [];
  const modelCatalog = Array.isArray(context.modelCatalog) ? context.modelCatalog : [];
  const pageUrl = parseModelPageUrl(raw.match(/https?:\/\/[^\s"'«»،]+/i)?.[0] || '');
  const intent = pageUrl ? 'model' : detectIntent(raw);
  const baseUrlMatch = /(https?:\/\/[^\s"'«»،]+)/i.exec(raw);
  // A pasted curl URL carries the endpoint path; only its base is stored.
  const pastedBaseUrl = baseUrlMatch ? stripEndpointSuffix(baseUrlMatch[1]) : '';
  const presetId = pastedBaseUrl ? presetIdForUrl(pastedBaseUrl) || 'custom' : detectPreset(raw);
  const preset = presetDefaults(presetId);
  const apiKeyMatch = /\b(sk-[A-Za-z0-9_-]{8,}|[A-Za-z0-9_-]{24,})\b/.exec(raw.replace(/^https?:\/\/\S+/, ''));
  // Base64-ish keys ("+KTLZg...==") have no recognizable prefix, so a labeled
  // line (`api-key: ...` / `authorization: Bearer ...`) is accepted too.
  const labeledKeyMatch = /(?:api[-_]?key|x-api-key|authorization|access[-_]?token|token)\s*[:=]\s*(?:bearer\s+)?["']?([A-Za-z0-9+/_.=-]{12,})["']?/i.exec(raw);
  const labeledKey =
    labeledKeyMatch && !/YOUR|SAMPLE|SECRET|PLACEHOLDER|<[^>]*>/i.test(labeledKeyMatch[1]) ? labeledKeyMatch[1] : '';
  const apiKey = apiKeyMatch ? apiKeyMatch[1] : labeledKey;
  const quotedName = extractQuotedName(raw);
  const proxyUrlMatch = /(https?:\/\/[^\s"'«»،@]+(?::\d{2,5})?(?:\/[^\s"'«»،]*)?)/i.exec(raw);
  const isFree = /(رایگان|:free|free tier)/i.test(raw);
  const strategyType = detectStrategyType(raw);
  const budgetMatch = /بودجه[^0-9]{0,12}(\d+(?:[.,]\d+)?)/i.exec(raw);
  const rpmMatch = /(?:rpm[^0-9]{0,6}|ساعت[^0-9]{0,6})(\d{1,4})/i.exec(raw) || /(\d{1,4})\s*rpm/i.exec(raw);
  const modelId = extractModelId(raw, modelCatalog);

  if (intent === 'proxy') {
    const url = proxyUrlMatch ? proxyUrlMatch[1] : '';
    return {
      ok: true,
      intent,
      title: 'تنظیم پروکسی خروجی',
      icon: '🛡️',
      summary: 'همهٔ درخواست‌های خروجی LiteRoute به سرویس‌دهنده‌ها از این پروکسی HTTP عبور می‌کنند (برای دورزدن ۴۰۳/فیلترینگ).',
      identity: { label: 'پروکسی خروجی', value: url || 'آدرس پروکسی وارد نشده' },
      fields: [
        { key: 'enabled', label: 'فعال‌سازی پروکسی خروجی', type: 'bool', required: true, value: true, hint: 'با خاموش‌کردن، اتصال مستقیم برمی‌گردد.' },
        { key: 'url', label: 'آدرس پروکسی', type: 'text', required: true, value: url, placeholder: 'http://127.0.0.1:7890 یا http://user:pass@host:port', hint: 'پروکسی محلی معمولاً http:// است نه https:// — نمونه: Clash پورت 7890، v2rayN پورت 10809.' },
      ],
      missing: url ? [] : ['url'],
    };
  }

  if (intent === 'strategy') {
    const name = quotedName || '';
    const fields = [
      { key: 'name', label: 'نام استراتژی', type: 'text', required: true, value: name, placeholder: 'مثلاً economic یا enterprise' },
      { key: 'type', label: 'نوع استراتژی', type: 'select', required: true, value: strategyType || 'cheapest', options: STRATEGY_TYPES.map((t) => ({ value: t, label: { cheapest: 'ارزان‌ترین', free_first: 'اول رایگان‌ها', ordered: 'ترتیبی', round_robin: 'چرخشی', budget_aware: 'مبتنی بر بودجه', quality_first: 'اولویت کیفیت', fallback_chain: 'زنجیرهٔ جایگزین', latency_first: 'کم‌ترین تأخیر' }[t] || t })) },
      { key: 'models', label: 'مدل‌های مجاز', type: 'multiselect', required: false, value: modelId ? [modelId] : [], options: modelCatalog.slice(0, 400).map((c) => ({ value: c.fullId, label: c.fullId + (c.isFree ? ' (رایگان)' : '') })), hint: 'خالی بماند = همهٔ مدل‌های کاتالوگ.' },
      { key: 'max_cost', label: 'سقف هزینه (دلار)', type: 'number', advanced: true, value: budgetMatch ? Number(budgetMatch[1].replace(',', '.')) : 0 },
      { key: 'rpm', label: 'محدودیت RPM', type: 'number', advanced: true, value: rpmMatch ? Number(rpmMatch[1]) : 0 },
      { key: 'max_tokens_daily', label: 'سقف توکن روزانه', type: 'number', advanced: true, value: 0 },
      { key: 'budget_alert_pct', label: 'هشدار بودجه (٪)', type: 'number', advanced: true, value: 80 },
      { key: 'priority', label: 'اولویت', type: 'number', advanced: true, value: 1 },
      { key: 'fallback_free', label: 'جایگزین با مدل رایگان', type: 'bool', advanced: true, value: strategyType === 'fallback_chain' },
    ];
    return {
      ok: true,
      intent,
      title: 'ایجاد استراتژی جدید',
      icon: '🎯',
      summary: 'استراتژی تعیین می‌کند کلیدهای مشتری چطور بین مدل‌ها و سرویس‌دهنده‌ها انتخاب و محدود شوند؛ بعداً کلیدها را به این استراتژی وصل کنید.',
      identity: { label: 'استراتژی جدید', value: name || 'بدون نام' },
      fields,
      missing: name ? [] : ['name'],
    };
  }

  if (intent === 'model') {
    // Pre-pick provider: the host of a pasted URL wins, then the matched preset
    // or a provider named in the text. Without a URL a lone provider is assumed —
    // with one, an unrelated provider must not be chosen silently.
    let providerId = '';
    const providerMatch = providers.find((p) => presetId && p.preset === presetId);
    const byName = providers.find((p) => p.name && raw.toLowerCase().includes(p.name.toLowerCase()));
    if (pastedBaseUrl) {
      const host = urlHost(pastedBaseUrl);
      const byHost = providers.find((p) => p.baseUrl && urlHost(stripEndpointSuffix(p.baseUrl)) === host);
      const byPreset = presetId !== 'custom' ? providerMatch : null;
      providerId = byHost?.id || byPreset?.id || '';
    } else {
      providerId = providerMatch?.id || byName?.id || (providers.length === 1 ? providers[0].id : '');
    }

    // A pasted model-page URL (e.g. openrouter.ai/author/slug) carries the model id directly
    const openRouterProvider = providers.find((p) => p.preset === 'openrouter');
    if (pageUrl && !providerId && openRouterProvider) providerId = openRouterProvider.id;
    const resolvedModelId = pageUrl?.modelId || modelId;

    // A pasted request URL (curl, SDK sample) may point at a host no provider
    // covers yet (e.g. api-sf1-cdn.deploy.com). Instead of asking the user to
    // build that provider first, submitting the model creates it automatically
    // from the pasted base URL and key.
    const autoProvider = Boolean(pastedBaseUrl) && !providerId;
    const autoProviderName = autoProvider ? hostLabelForUrl(pastedBaseUrl) : '';
    const fields = [
      { key: 'modelId', label: 'شناسه مدل', type: 'text', required: true, value: resolvedModelId, placeholder: 'مثلاً z-ai/glm-5.3-flash یا openai/gpt-4o-mini', hint: 'همان شناسه‌ای که در سرویس‌دهنده شناخته می‌شود؛ بعد از ثبت، میزبان‌های بالادست کشف می‌شوند.' },
      // With a pasted URL from an unknown host the provider is built by the server,
      // so the select is locked: picking an unrelated provider (e.g. openrouter)
      // would send the request with the wrong credentials and model id.
      { key: 'providerId', label: 'سرویس‌دهنده', type: 'select', required: !autoProvider, value: providerId, locked: autoProvider, emptyLabel: autoProvider ? `خودکار — «${autoProviderName}» ساخته می‌شود` : undefined, options: providers.map((p) => ({ value: p.id, label: p.name })), hint: autoProvider ? `قفل است: سرویس‌دهندهٔ «${autoProviderName}» با همین درخواست ساخته و انتخاب می‌شود.` : '' },
      ...(autoProvider
        ? [
            { key: 'baseUrl', label: 'Base URL سرویس‌دهندهٔ جدید', type: 'text', value: pastedBaseUrl, hint: `سرویس‌دهندهٔ «${autoProviderName}» با این آدرس ساخته و مدل به آن وصل می‌شود.` },
            { key: 'providerName', label: 'نام سرویس‌دهندهٔ جدید', type: 'text', value: autoProviderName },
            { key: 'apiKey', label: 'کلید API سرویس‌دهنده', type: 'password', value: apiKey, hint: 'اگر در متن درخواست هدر Authorization وجود داشته باشد، خودکار پر می‌شود.' },
          ]
        : []),
      { key: 'ownedBy', label: 'سازنده (owned_by)', type: 'text', required: false, value: resolvedModelId.includes('/') ? resolvedModelId.split('/')[0] : '' },
      { key: 'isFree', label: 'مدل رایگان', type: 'bool', required: false, value: isFree || resolvedModelId.toLowerCase().endsWith(':free') },
      { key: 'contextLength', label: 'طول کانتکست', type: 'number', required: false, value: 128000, advanced: true },
      { key: 'promptPricePerMillion', label: 'قیمت ورودی در هر میلیون توکن', type: 'number', advanced: true, value: 0 },
      { key: 'completionPricePerMillion', label: 'قیمت خروجی در هر میلیون توکن', type: 'number', advanced: true, value: 0 },
      { key: 'modality', label: 'مدالیته', type: 'text', advanced: true, value: 'text->text' },
      { key: 'strategyType', label: 'استراتژی انتخاب میزبان (سطح Provider)', type: 'select', advanced: true, value: '', options: [
        { value: '', label: 'خودکار (پیش‌فرض سرویس‌دهنده)' },
        { value: 'cheapest', label: 'ارزان‌ترین' },
        { value: 'free_first', label: 'اول رایگان‌ها' },
        { value: 'latency_first', label: 'کم‌ترین تأخیر' },
        { value: 'quality_first', label: 'پایدارترین' },
        { value: 'ordered', label: 'اولویت ثابت (ترتیب جدول)' },
      ] },
      { key: 'discoverHosts', label: 'کشف خودکار میزبان‌های بالادست', type: 'bool', advanced: true, value: true },
    ];
    const missing = [];
    if (!resolvedModelId) missing.push('modelId');
    if (!providerId && !autoProvider) missing.push('providerId');
    return {
      ok: true,
      intent,
      title: pageUrl ? 'شناسایی مدل از روی صفحهٔ سرویس‌دهنده' : 'ثبت مدل منتخب',
      icon: '🧠',
      summary: pageUrl
        ? 'آدرس صفحهٔ مدل شناسایی شد؛ مشخصات کامل مدل و همهٔ سرویس‌دهنده‌ها و قیمت‌ها از سرویس‌دهنده گرفته می‌شود.'
        : 'مدل به کاتالوگ اضافه می‌شود و LiteRoute میزبان‌های بالادست آن (مثل DeepInfra/Fireworks) را کشف می‌کند؛ سپس از تب خدمات‌دهنده‌ها قابل مدیریت است.',
      identity: { label: 'مدل جدید', value: resolvedModelId || 'شناسه مدل وارد نشده' },
      modelPageUrl: pageUrl?.url || '',
      fields,
      missing,
      hint: autoProvider
        ? `آدرس «${urlHost(pastedBaseUrl)}» با هیچ سرویس‌دهنده‌ای مطابقت ندارد؛ با ثبت مدل، سرویس‌دهندهٔ «${autoProviderName}» خودکار ساخته و مدل به آن وصل می‌شود.`
        : !providerId
          ? 'هنوز هیچ سرویس‌دهنده‌ای ثبت نشده؛ اول یک provider اضافه کنید.'
          : '',
    };
  }

  if (intent === 'provider') {
    const name =
      quotedName || (presetId === 'custom' && pastedBaseUrl ? hostLabelForUrl(pastedBaseUrl) : preset.name) || '';
    const baseUrl = pastedBaseUrl || preset.baseUrl;
    const fields = [
      { key: 'name', label: 'نام سرویس‌دهنده', type: 'text', required: true, value: name, placeholder: 'مثلاً OpenRouter یا منبع اصلی' },
      { key: 'preset', label: 'پیش‌تنظیم', type: 'select', required: true, value: presetId || 'custom', options: PROVIDER_PRESETS.map((p) => ({ value: p.id, label: p.name })) },
      { key: 'baseUrl', label: 'Base URL', type: 'text', required: true, value: baseUrl, placeholder: 'https://.../v1', hint: 'با تغییر پیش‌تنظیم، آدرس پیش‌فرض پر می‌شود.' },
      { key: 'apiKey', label: 'کلید API', type: 'password', required: true, value: apiKey },
      { key: 'authType', label: 'نوع احراز هویت', type: 'select', required: false, value: 'auto', options: [{ value: 'auto', label: 'خودکار' }, { value: 'bearer', label: 'Bearer' }, { value: 'anthropic', label: 'Anthropic' }, { value: 'none', label: 'بدون احراز' }] },
      { key: 'siteUrl', label: 'HTTP-Referer (OpenRouter)', type: 'text', advanced: true, value: '' },
      { key: 'appTitle', label: 'X-Title (OpenRouter)', type: 'text', advanced: true, value: '' },
      { key: 'organization', label: 'OpenAI-Organization', type: 'text', advanced: true, value: '' },
      { key: 'proxyMode', label: 'پروکسی خروجی', type: 'select', advanced: true, value: 'inherit', options: [{ value: 'inherit', label: 'طبق تنظیمات سراسری' }, { value: 'direct', label: 'اتصال مستقیم' }, { value: 'custom', label: 'پروکسی اختصاصی' }] },
      { key: 'proxyUrl', label: 'آدرس پروکسی اختصاصی', type: 'text', advanced: true, value: '' },
    ];
    const missing = [];
    if (!name) missing.push('name');
    if (!baseUrl) missing.push('baseUrl');
    if (!apiKey) missing.push('apiKey');
    return {
      ok: true,
      intent,
      title: 'افزودن سرویس‌دهنده',
      icon: '🔌',
      summary: 'سرویس‌دهنده ثبت و تست می‌شود؛ مدل‌هایش در فرم همان صفحه قابل انتخاب است و برای OpenRouter هدرهای Referer/X-Title در بخش پیشرفته در دسترس‌اند.',
      identity: { label: 'سرویس‌دهنده جدید', value: name || presetId || 'بدون نام' },
      fields,
      missing,
    };
  }

  return {
    ok: true,
    intent: 'unknown',
    title: 'درخواست قابل تشخیص نبود',
    icon: '❓',
    summary: 'درخواست را دقیق‌تر بنویسید یا یکی از نمونه‌های زیر را انتخاب کنید. فرمان‌های پشتیبانی‌شده: ثبت سرویس‌دهنده، ثبت مدل منتخب، ایجاد استراتژی، تنظیم پروکسی خروجی.',
    identity: { label: 'نامشخص', value: raw.slice(0, 80) },
    fields: [],
    missing: [],
  };
}
