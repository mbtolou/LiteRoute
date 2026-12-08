// Alpine writes any x-bind value that is not false/null straight to the
// attribute, so an unset flag renders as disabled="undefined" and the button
// it guards can never be clicked. Unset flags must therefore read as false.
function createFlagStore() {
  const flags = {};
  return new Proxy(flags, {
    get: (target, key) => (typeof key === 'string' && !(key in target) ? false : target[key]),
  });
}

function liteRouteApp() {
  return {
    loading: true,
    loadError: '',
    serverHealthy: true,
    activeTab: 'dashboard',
    sidebarOpen: false,
    searchQuery: '',
    user: null,
    masterKey: null,
    masterKeyMasked: '',
    presets: [],
    providers: [],
    keys: [],
    catalog: [],
    circuits: [],
    events: [],
    aiTraces: [],
    expandedTraceIds: {},
    consoleOpen: false,
    consoleFilter: 'all',
    addProviderOpen: false,
    addKeyOpen: false,
    users: [],
    effectiveAssistantModel: '',
    analytics: null,
    usageDays: 30,
    sortCol: 'day',
    sortAsc: false,
    sseConnected: false,
    _sseSource: null,
    _charts: {
      dashTrend: null,
      dashDonut: null,
      dashLatency: null,
      trend: null,
      model: null,
      provider: null,
    },

    busy: createFlagStore(),
    toasts: [],
    modal: { open: false, title: '', message: '', onConfirm: null },
    helpModalOpen: false,
    showSecrets: {
      provKey: false,
      editProvKey: false,
      modelApiKey: false,
      newProvKey: false,
      usrPass: false,
    },

    showAddAdvanced: false,
    providerForm: {
      preset: 'openai',
      name: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      authType: 'auto',
      siteUrl: '',
      appTitle: '',
      organization: '',
      extraHeadersText: '',
      defaultParamsText: '',
      proxyMode: 'inherit',
      proxyUrl: '',
    },
    editProviderModal: {
      open: false,
      activeTab: 'general',
      id: '',
      name: '',
      preset: 'custom',
      baseUrl: '',
      apiKey: '',
      maskedKey: '',
      primaryApiEnabled: true,
      supportsHostRouting: false,
      authType: 'auto',
      siteUrl: '',
      appTitle: '',
      organization: '',
      extraHeadersText: '',
      defaultParamsText: '',
      proxyMode: 'inherit',
      proxyUrl: '',
      providerStrategy: { type: 'ordered', rotateOn429: true, rotateOnAuthError: true },
      hostRouting: { mode: 'auto', hostsText: '', ignoreText: '', hostKeysText: '', sort: 'default', allowFallbacks: true },
      apiPool: [],
      error: '',
    },

    curatedModels: [],
    staticHosts: [],
    strategies: [],
    version: '',
    selectedModelIds: [],
    selectedHostIds: [],
    activeModelId: '',
    modelSearch: '',
    hostSearch: '',
    strategySearch: '',
    addModelOpen: false,
    hostFilter: 'all',
    hostSort: 'requests',

    modelForm: {
      modelId: '',
      providerId: '',
      ownedBy: '',
      contextLength: 128000,
      modality: 'text->text',
      isFree: false,
      promptPricePerMillion: 0,
      completionPricePerMillion: 0,
      hostRouting: { mode: 'auto', sort: 'default', hostsText: '', ignoreText: '', allowFallbacks: true },
      strategyType: 'ordered',
      apiKey: '',
      newProvider: { name: '', baseUrl: '', apiKey: '', authType: 'auto' },
      issueKey: false,
      keyName: '',
      keyCustomer: '',
    },
    editModelModal: {
      open: false,
      id: '',
      modelId: '',
      ownedBy: '',
      apiKey: '',
      contextLength: 128000,
      modality: 'text->text',
      isFree: false,
      promptPricePerMillion: 0,
      completionPricePerMillion: 0,
      hostRouting: { mode: 'auto', sort: 'default', hostsText: '', ignoreText: '', hostKeysText: '', allowFallbacks: true },
      strategyType: 'ordered',
      discoveredHosts: [],
      discovering: false,
      discoverMsg: '',
      busy: false,
    },
    editHostModal: {
      open: false,
      id: '',
      name: '',
      preset: 'openrouter',
      baseLatencyMs: 150,
      uptimePct: 99.5,
      preferred: false,
      blocked: false,
      supportedModelsText: '',
      busy: false,
    },
    strategyRecordModal: {
      open: false,
      id: '',
      name: '',
      sourceType: 'custom',
      enabled: true,
      strategy: {
        type: 'ordered',
        providerIds: [],
        apiSelections: [],
        models: [],
        hostRouting: { mode: 'auto', hostsText: '', ignoreText: '', sort: 'default', allowFallbacks: true },
        modelStrategies: [],
        max_cost: 0,
        max_tokens_daily: 0,
        rpm: 60,
        budget_alert_pct: 80,
        fallback_free: true,
        ignore_client_model: true,
      },
      schedule: {
        enabled: false,
        dailyStart: '08:00',
        dailyEnd: '20:00',
        startAt: '',
        endAt: '',
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
        tzOffsetMinutes: 0,
      },
      fallbackStrategyId: '',
      issueCustomerKey: false,
      customerName: '',
      keyName: '',
      busy: false,
    },
    issueKeyModal: {
      open: false,
      strategyId: '',
      strategyName: '',
      name: '',
      customerName: '',
      rpm: 60,
      max_cost: 0,
      busy: false,
    },
    smartSetupModal: {
      open: false,
      msgIdx: -1,
      title: 'اتصال سرویس‌دهنده و راه‌اندازی مدل',
      summary: '',
      mode: 'new_key_agent',
      existingProviderId: '',
      existingProvider: null,
      preset: 'openrouter',
      providerName: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: '',
      showApiKey: false,
      keyName: 'agent-key',
      customerName: '',
      targetModel: '',
      authType: 'auto',
      siteUrl: '',
      appTitle: '',
      organization: '',
      selectedHosts: [],
      hostSort: 'default',
      strategyType: 'ordered',
      rpm: 60,
      maxCost: 0,
      showAdvanced: false,
      busy: false,
      error: '',
      options: [],
    },
    reportFilters: {
      groupBy: 'machine',
      days: 30,
      keyId: '',
      strategyId: '',
      model: '',
      provider: '',
      host: '',
      consumer: '',
      machine: '',
      status: 'all',
    },
    axisReport: null,
    loadingAxisReport: false,

    keyForm: {
      name: '',
      type: 'cheapest',
      modelsText: '',
      max_cost: 0,
      max_tokens_daily: 0,
      rpm: 60,
      budget_alert_pct: 80,
      fallback_free: true,
      ignore_client_model: false,
    },

    selectedProviderIds: [],
    strategyModal: {
      open: false,
      editingKeyId: '',
      activeLevel: 'level1',
      name: '',
      type: 'cheapest',
      apiKey: '',
      providerIds: [],
      apiSelections: [],
      modelSearch: '',
      availableModels: [],
      selectedModels: [],
      hostRouting: { mode: 'auto', hostsText: '', ignoreText: '', hostKeysText: '', sort: 'default', allowFallbacks: true },
      modelStrategies: [],
      newRuleModel: '',
      max_cost: 0,
      max_tokens_daily: 0,
      rpm: 60,
      budget_alert_pct: 80,
      fallback_free: true,
      ignore_client_model: true,
    },

    sampleAgentPrompt:
      'این سایت را اضافه کن: https://api.groq.com/openai/v1 با کلید gsk_sample_key_001 و یک agent ارزان با سقف بودجه ۲ دلار و محدودیت ۳۰ درخواست در دقیقه بساز',
    assistantInput: '',
    assistantChat: [],
    chatSessions: [],
    activeSessionId: '',
    assistantResult: null,
    // Command wizard (منوی فرمان‌ها) — default mode of the assistant tab
    assistantMode: 'commands',
    cmd: {
      step: 'input', // input | overview
      text: '',
      parsed: null,
      form: {},
      showAdvanced: false,
      busy: false,
      error: '',
      success: null,
      profile: null,
      guidance: null,
      guidanceBusy: false,
      guidanceError: '',
      hostPlans: {},
      hostKeys: {},
      strategyPlan: '',
      freePreferred: false,
      genKey: false,
      genKeyName: '',
    },
    // Virtual key created by the wizard (shown with full token + copy)
    generatedKey: { open: false, token: '', name: '', hint: '' },
    // Model directory (دایرکتوری مدل): hosts + LiteRoute providers + similar models
    modelDir: {
      open: false,
      loading: false,
      error: '',
      model: null,
      hosts: null,
      related: null,
      quickAdd: {},
    },

    snippetKeyId: '',
    snippets: { python: '', javascript: '', curl: '', curlStream: '' },

    playground: {
      level: 'key',
      targetId: '',
      keyId: '',
      model: '',
      system: '',
      prompt: 'سلام! در یک جمله خودت را معرفی کن.',
      stream: false,
      maxTokens: 256,
      temperature: 0.7,
      busy: false,
      output: '',
      meta: '',
      error: '',
      via: '',
    },

    settingsSearch: '',
    settingsCategory: 'all',
    settingsOnlyModified: false,
    settingsJsonOpen: false,
    settingsJsonText: '',
    settingsJsonError: '',

    defaultSettings: {
      publicUrl: '',
      assistantModel: '',
      failureThreshold: 3,
      cooldownSeconds: 60,
      defaultBudgetAlertPct: 80,
      retryPolicy: {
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
      },
      upstreamProxy: {
        enabled: false,
        url: '',
      },
    },

    settingsForm: {
      publicUrl: '',
      assistantModel: '',
      failureThreshold: 3,
      cooldownSeconds: 60,
      defaultBudgetAlertPct: 80,
      retryPolicy: {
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
      },
      upstreamProxy: {
        enabled: false,
        url: '',
      },
    },

    userForm: {
      username: '',
      password: '',
      role: 'viewer',
    },

    get isAdmin() {
      return this.user && this.user.role === 'admin';
    },

    activeTabMeta() {
      const map = {
        dashboard: {
          title: 'داشبورد عملکرد هوش مصنوعی',
          subtitle: 'پایش زنده ترافیک، تأخیر پاسخ‌ها، وضعیت سرویس‌دهنده‌ها و توکن‌ها',
        },
        assistant: {
          title: 'چت و دستیار هوشمند LiteRoute',
          subtitle: 'ساخت Agent، افزودن سرویس‌دهنده با زبان طبیعی و کنسول زنده درخواست/پاسخ',
        },
        providers: {
          title: 'اتصال Provider ها',
          subtitle: 'مدیریت سرویس‌دهنده‌ها، تست اتصال و ترکیب چند سرویس به یک استراتژی',
        },
        models: {
          title: 'مدل‌ها و خدمات‌دهنده‌های بالادست',
          subtitle: 'کاتالوگ مدل‌های استاتیک، قیمت‌گذاری و انتخاب هاست‌های هر مدل',
        },
        hosts: {
          title: 'خدمات‌دهنده‌های بالادست (Upstream Hosts)',
          subtitle: 'سرویس‌دهنده‌های مستقل (DeepInfra, Together, ...) و مدیریت اولویت/مسدودسازی',
        },
        keys: {
          title: 'استراتژی‌ها و کلیدهای مجازی',
          subtitle: 'کلیدهای sk-lr با سقف بودجه دلاری، محدودیت نرخ و مسیرهای Fallback',
        },
        snippets: {
          title: 'ابزارها و کد نمونه آماده',
          subtitle: 'کد اتصال مستقیم برای Python، Node.js و cURL',
        },
        monitor: {
          title: 'مانیتور زنده و مدارشکن',
          subtitle: 'وضعیت لحظه‌ای مدارشکن‌ها و رویدادهای SSE پراکسی',
        },
        usage: {
          title: 'آمار و گزارش چندمحوره مصرف',
          subtitle: 'تحلیل چندمحوره، تفکیک مصرف بر اساس ماشین، کاربر، هاست و خروجی CSV',
        },
        settings: {
          title: 'تنظیمات و مدیریت دسترسی',
          subtitle: 'مدل پایه دستیار، آستانه‌های مدارشکن و کاربران RBAC',
        },
      };
      return map[this.activeTab] || map.dashboard;
    },

    async init() {
      try {
        const meRes = await fetch('/api/auth/me');
        const me = await meRes.json();
        if (!me.authenticated) {
          window.location.replace('/login');
          return;
        }
        this.loadChatSessions();
        await this.loadState();
        this.consumeInitialWizardTestReport();
        this.connectSse();
      } catch (err) {
        this.loadError = err?.message || 'خطا در اتصال اولیه به سرور';
        this.loading = false;
      }
    },

    async apiFetch(url, options = {}) {
      const headers = {
        'X-Requested-With': 'LiteRoute',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      };
      const res = await fetch(url, { ...options, headers });
      if (res.status === 401) {
        window.location.replace('/login');
        throw new Error('نشست منقضی شده است.');
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Attach structured error fields so callers can distinguish e.g. a
        // provider that was saved despite a failed connectivity test.
        throw Object.assign(new Error(data?.error?.message || `خطای سرور (${res.status})`), {
          code: data?.error?.code || '',
          needsReauth: Boolean(data?.error?.needsReauth),
          providerSaved: Boolean(data?.error?.providerSaved),
        });
      }
      return data;
    },

    async loadState() {
      this.loadError = '';
      try {
        const data = await this.apiFetch('/api/state');
        this.serverHealthy = true;
        this.user = data.user;
        this.version = data.version || '';
        this.masterKey = data.masterKey;
        this.masterKeyMasked = data.masterKeyMasked;
        this.presets = data.presets || [];
        this.providers = data.providers || [];
        this.keys = data.keys || [];
        this.curatedModels = data.curatedModels || [];
        this.staticHosts = data.staticHosts || [];
        this.strategies = data.strategies || [];
        this.catalog = data.catalog || [];
        this.circuits = data.circuits || [];
        this.events = data.recentEvents || [];
        this.aiTraces = data.aiTraces || [];
        if (data.analytics && this.usageDays === 30) {
          this.analytics = data.analytics;
        }
        if (this.aiTraces.length > 0 && Object.keys(this.expandedTraceIds).length === 0) {
          this.expandedTraceIds[this.aiTraces[0].id] = true;
        }
        this.effectiveAssistantModel = data.effectiveAssistantModel || '';

        if (data.defaultSettings) {
          this.defaultSettings = {
            publicUrl: data.defaultSettings.publicUrl || '',
            assistantModel: data.defaultSettings.assistantModel || '',
            failureThreshold: data.defaultSettings.circuitBreaker?.failureThreshold || 3,
            cooldownSeconds: data.defaultSettings.circuitBreaker?.cooldownSeconds || 60,
            defaultBudgetAlertPct: data.defaultSettings.defaultBudgetAlertPct || 80,
            retryPolicy: {
              ...this.defaultSettings.retryPolicy,
              ...(data.defaultSettings.retryPolicy || {}),
            },
            upstreamProxy: {
              enabled: Boolean(data.defaultSettings.upstreamProxy?.enabled),
              url: data.defaultSettings.upstreamProxy?.url || '',
            },
          };
        }

        if (data.settings) {
          this.settingsForm = {
            publicUrl: data.settings.publicUrl || '',
            assistantModel: data.settings.assistantModel || '',
            failureThreshold: data.settings.circuitBreaker?.failureThreshold || 3,
            cooldownSeconds: data.settings.circuitBreaker?.cooldownSeconds || 60,
            defaultBudgetAlertPct: data.settings.defaultBudgetAlertPct || 80,
            retryPolicy: {
              ...this.defaultSettings.retryPolicy,
              ...(data.settings.retryPolicy || {}),
            },
            upstreamProxy: {
              enabled: Boolean(data.settings.upstreamProxy?.enabled),
              url: data.settings.upstreamProxy?.url || '',
            },
          };
          if (this.settingsJsonOpen) {
            this.settingsJsonText = JSON.stringify(this.buildSettingsPayload(), null, 2);
          }
        }

        if (!this.snippetKeyId && this.keys.length > 0) {
          this.snippetKeyId = this.keys[0].id;
        }

        if (this.isAdmin) {
          this.loadUsers().catch(() => {});
        }
        if (this.usageDays !== 30 || !this.analytics) {
          await this.loadUsage();
        } else if (this.activeTab === 'dashboard' || this.activeTab === 'usage') {
          this.$nextTick(() => this.renderCharts());
        }
        if (this.activeTab === 'snippets') {
          await this.loadSnippets();
        }
        if (this.activeTab === 'usage') {
          this.loadAxisReport().catch(() => {});
        }
      } catch (err) {
        this.serverHealthy = false;
        this.loadError = err?.message || 'خطا در دریافت وضعیت';
      } finally {
        this.loading = false;
      }
    },

    // A host is not an independent entity: its full statistics live in the
    // usage report, filtered to that host.
    openUsageForHost(name) {
      this.reportFilters.groupBy = 'host';
      this.reportFilters.host = String(name || '');
      this.reportFilters.days = this.usageDays || 30;
      this.switchTab('usage');
      this.loadAxisReport().catch(() => {});
    },

    switchTab(tab) {
      this.activeTab = tab;
      this.sidebarOpen = false;
      if (tab === 'dashboard' || tab === 'usage') {
        if (!this.analytics) {
          this.loadUsage();
        } else {
          this.$nextTick(() => this.renderCharts());
        }
        if (tab === 'usage') {
          this.loadAxisReport().catch(() => {});
        }
      } else if (tab === 'snippets') {
        this.loadSnippets();
      } else if (tab === 'hosts') {
        this.loadHostStats();
      } else if (tab === 'monitor') {
        this.refreshMonitor();
      } else if (tab === 'settings' && this.isAdmin) {
        this.loadUsers();
      }
    },

    toast(message, type = 'success') {
      const id = Date.now() + Math.random();
      this.toasts.push({ id, message, type });
      setTimeout(() => this.dismissToast(id), 4200);
    },

    dismissToast(id) {
      this.toasts = this.toasts.filter((t) => t.id !== id);
    },

    async copyText(text, successMsg = 'کپی شد') {
      const val = String(text ?? '');
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(val);
        } else {
          const ta = document.createElement('textarea');
          ta.value = val;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.top = '-1000px';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand('copy');
          document.body.removeChild(ta);
          if (!ok) throw new Error('execCommand failed');
        }
        this.toast(successMsg, 'success');
      } catch {
        this.toast('دسترسی به کلیپ‌بورد امکان‌پذیر نیست؛ متن را دستی انتخاب و کپی کنید.', 'error');
      }
    },

    copyMasterKey() {
      if (this.masterKey) {
        this.copyText(this.masterKey, 'Master Key در کلیپ‌بورد کپی شد');
      }
    },

    maskVirtualToken(tok) {
      if (!tok || tok.length < 12) return tok || '';
      return tok.slice(0, 10) + '...••••' + tok.slice(-4);
    },

    formatTime(iso) {
      if (!iso) return '';
      try {
        return new Date(iso).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      } catch {
        return iso.slice(11, 19);
      }
    },

    formatDelta(pct) {
      const n = Number(pct) || 0;
      return (n > 0 ? '+' : '') + n + '%';
    },

    async downloadAiTraffic() {
      if (!this.isAdmin) {
        this.toast('دانلود ترافیک هوش فقط برای مدیر مجاز است.', 'warning');
        return;
      }
      this.busy.downloadTraffic = true;
      try {
        const res = await fetch('/api/monitor/ai-console/download', {
          headers: { 'X-Requested-With': 'LiteRoute' },
        });
        if (res.status === 401) {
          window.location.replace('/login');
          return;
        }
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson?.error?.message || `خطا در دریافت لاگ (${res.status})`);
        }
        const blob = await res.blob();
        const disp = res.headers.get('content-disposition') || '';
        const match = disp.match(/filename="([^"]+)"/);
        const filename = match ? match[1] : `literoute-ai-traffic-${Date.now()}.json`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        this.toast('فایل لاگ ترافیک هوش (با سانسور کلیدها) دانلود شد');
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.downloadTraffic = false;
      }
    },

    async logout() {
      try {
        await fetch('/api/auth/logout', { method: 'POST', headers: { 'X-Requested-With': 'LiteRoute' } });
      } finally {
        window.location.replace('/login');
      }
    },

    // --- Search Filters ---
    filteredProviders() {
      const q = this.searchQuery.trim().toLowerCase();
      if (!q) return this.providers;
      return this.providers.filter(
        (p) =>
          String(p.name || '').toLowerCase().includes(q) ||
          String(p.preset || '').toLowerCase().includes(q) ||
          String(p.baseUrl || '').toLowerCase().includes(q)
      );
    },

    filteredKeys() {
      const q = this.searchQuery.trim().toLowerCase();
      if (!q) return this.keys;
      return this.keys.filter(
        (k) =>
          String(k.name || '').toLowerCase().includes(q) ||
          String(k.strategy?.type || '').toLowerCase().includes(q) ||
          (k.strategy?.models || []).some((m) => String(m).toLowerCase().includes(q))
      );
    },

    filteredEvents() {
      const q = this.searchQuery.trim().toLowerCase();
      if (!q) return this.events;
      return this.events.filter(
        (e) =>
          String(e.type || '').toLowerCase().includes(q) ||
          String(e.message || '').toLowerCase().includes(q) ||
          String(e.provider || '').toLowerCase().includes(q) ||
          String(e.keyName || '').toLowerCase().includes(q)
      );
    },

    // --- Dashboard Visual Helpers (Sparklines, Heatmap, Health Rings) ---
    sparklinePoints(values, width = 84, height = 28) {
      const arr = Array.isArray(values) && values.length >= 2 ? values : [0, 0];
      const max = Math.max(...arr, 1);
      const min = Math.min(...arr, 0);
      const span = Math.max(1e-6, max - min);
      const pad = 3;
      const usableH = height - pad * 2;
      return arr.map((v, idx) => {
        const x = Number(((idx / Math.max(1, arr.length - 1)) * width).toFixed(1));
        const y = Number((height - pad - ((v - min) / span) * usableH).toFixed(1));
        return [x, y];
      });
    },

    sparklinePath(values, width = 84, height = 28) {
      const pts = this.sparklinePoints(values, width, height);
      return pts.map((p, i) => (i === 0 ? `M${p[0]},${p[1]}` : `L${p[0]},${p[1]}`)).join(' ');
    },

    sparklineArea(values, width = 84, height = 28) {
      const pts = this.sparklinePoints(values, width, height);
      if (!pts.length) return '';
      const line = pts.map((p, i) => (i === 0 ? `M${p[0]},${p[1]}` : `L${p[0]},${p[1]}`)).join(' ');
      const lastX = pts[pts.length - 1][0];
      const firstX = pts[0][0];
      return `${line} L${lastX},${height} L${firstX},${height} Z`;
    },

    heatmapColor(count, maxCount) {
      if (!count || count <= 0) return '#131826';
      const max = Math.max(1, Number(maxCount) || 1);
      const ratio = count / max;
      if (ratio < 0.25) return 'rgba(45, 212, 191, 0.28)';
      if (ratio < 0.5) return 'rgba(45, 212, 191, 0.62)';
      if (ratio < 0.78) return '#7c5cff';
      return '#f59e0b';
    },

    providerHealthList() {
      const circ = 2 * Math.PI * 18; // r = 18
      const compMap = new Map((this.analytics?.providerComparison || []).map((p) => [p.provider, p]));
      const circuitMap = new Map(this.circuits.map((c) => [c.providerId, c]));
      return this.providers.slice(0, 5).map((p) => {
        const comp = compMap.get(p.name);
        const cb = circuitMap.get(p.id);
        let pct = 100;
        if (cb?.state === 'open') pct = 15;
        else if (cb?.state === 'half_open') pct = 55;
        else if (comp && comp.requests > 0) pct = Math.round(comp.successRate);
        else if (p.lastStatus === 'error') pct = 25;
        else if (p.enabled === false) pct = 0;

        const color = pct >= 85 ? '#2dd4bf' : pct >= 50 ? '#7c5cff' : '#ef4444';
        const dashOffset = Number((circ * (1 - pct / 100)).toFixed(2));
        return {
          id: p.id,
          name: p.name,
          modelsCount: p.models?.length || 0,
          latencyMs: comp?.avgLatencyMs || p.lastLatencyMs || 0,
          statusText:
            cb?.state === 'open'
              ? 'مدار باز'
              : p.lastStatus === 'error'
                ? 'خطا'
                : p.enabled === false
                  ? 'غیرفعال'
                  : 'سالم',
          pct,
          color,
          circ: Number(circ.toFixed(2)),
          dashOffset,
        };
      });
    },

    // --- Double-click test auto-fill helpers ---
    fillSampleChatPrompt() {
      if (!this.assistantInput.trim()) {
        this.assistantInput = this.sampleAgentPrompt;
        this.$nextTick(() => {
          const el = this.$refs.chatInput;
          if (el) el.focus();
        });
      }
    },

    fillSampleProviderForm() {
      this.providerForm = {
        ...this.providerForm,
        preset: 'groq',
        name: 'groq-test',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'gsk_sample_valid_test_key_0001',
      };
    },

    fillSampleKeyForm() {
      const sampleModels = this.catalog.slice(0, 2).map((c) => c.fullId).join('\n');
      this.keyForm = {
        name: 'project-alpha',
        type: 'cheapest',
        modelsText: sampleModels,
        max_cost: 5,
        max_tokens_daily: 50000,
        rpm: 60,
        budget_alert_pct: 80,
        fallback_free: true,
        ignore_client_model: true,
      };
    },

    fillSampleSettingsForm() {
      if (!this.settingsForm.publicUrl) {
        this.settingsForm.publicUrl = window.location.origin;
      }
      this.settingsForm.failureThreshold = 3;
      this.settingsForm.cooldownSeconds = 60;
      this.settingsForm.defaultBudgetAlertPct = 80;
      this.settingsForm.retryPolicy = {
        ...this.defaultSettings.retryPolicy,
        enabled: true,
        maxRetries: 3,
        initialDelayMs: 400,
        maxDelayMs: 5000,
        backoffMultiplier: 2,
      };
    },

    fillSampleUserForm() {
      this.userForm = {
        username: 'dev-viewer',
        password: 'Viewer2026!',
        role: 'viewer',
      };
    },

    insertPromptFromHelp(text) {
      this.assistantInput = text;
      this.helpModalOpen = false;
      this.switchTab('assistant');
      this.$nextTick(() => {
        const el = this.$refs.chatInput;
        if (el) el.focus();
      });
    },

    // --- AI Console ---
    filteredAiTraces() {
      if (this.consoleFilter === 'all') return this.aiTraces;
      return this.aiTraces.filter((tr) => tr.source === this.consoleFilter);
    },

    pushAiTrace(tr) {
      if (!tr || !tr.id) return;
      if (!this.aiTraces.some((x) => x.id === tr.id)) {
        this.aiTraces.unshift(tr);
        if (this.aiTraces.length > 60) this.aiTraces.pop();
        this.expandedTraceIds[tr.id] = true;
      }
    },

    toggleTrace(id) {
      this.expandedTraceIds[id] = !this.expandedTraceIds[id];
    },

    async refreshAiConsole() {
      if (!this.isAdmin) return;
      try {
        const res = await this.apiFetch('/api/monitor/ai-console');
        this.aiTraces = res.traces || [];
      } catch {
        // ignore transient refresh failure
      }
    },

    async clearAiConsole() {
      if (!this.isAdmin) return;
      try {
        await this.apiFetch('/api/monitor/ai-console', { method: 'DELETE' });
        this.aiTraces = [];
        this.expandedTraceIds = {};
        this.toast('کنسول ارسال و پاسخ پاک شد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    formatJsonSafe(obj) {
      if (obj === null || obj === undefined) return 'null';
      try {
        return JSON.stringify(obj, null, 2);
      } catch {
        return String(obj);
      }
    },

    // --- Providers ---
    inferPresetForUrl(url) {
      const clean = String(url || '').trim().toLowerCase().replace(/\/+$/, '');
      if (!clean) return '';
      const exact = (this.presets || []).find(
        (p) => p.baseUrl && clean === String(p.baseUrl).toLowerCase().replace(/\/+$/, '')
      );
      if (exact) return exact.id;
      let host = '';
      try {
        host = new URL(String(url).trim()).hostname.toLowerCase();
      } catch {
        return '';
      }
      const hostMap = {
        'api.openai.com': 'openai',
        'api.anthropic.com': 'anthropic',
        'generativelanguage.googleapis.com': 'gemini',
        'openrouter.ai': 'openrouter',
        'api.deepseek.com': 'deepseek',
        'api.groq.com': 'groq',
        'api.mistral.ai': 'mistral',
        'api.x.ai': 'xai',
        'api.together.xyz': 'together',
        'api.fireworks.ai': 'fireworks',
        'api.cerebras.ai': 'cerebras',
        'open.bigmodel.cn': 'zai',
        'api.perplexity.ai': 'perplexity',
      };
      return hostMap[host] || '';
    },

    // A typed URL decides the preset: keeps the site from being mislabeled
    // (e.g. a non-OpenRouter gateway saved under the OpenRouter preset).
    applyInferredPreset(form) {
      const inferred = this.inferPresetForUrl(form.baseUrl);
      if (inferred && inferred !== form.preset) {
        form.preset = inferred;
        if ((this.presets || []).some((p) => p.id === form.name)) {
          form.name = inferred === 'custom' ? 'custom-llm' : inferred;
        }
      } else if (!inferred && form.preset === 'openrouter') {
        form.preset = 'custom';
        if ((this.presets || []).some((p) => p.id === form.name)) {
          form.name = 'custom-llm';
        }
      }
    },

    onProviderUrlInput() {
      this.applyInferredPreset(this.providerForm);
    },

    onEditProviderUrlInput() {
      this.applyInferredPreset(this.editProviderModal);
    },

    onPresetChange() {
      const preset = this.presets.find((p) => p.id === this.providerForm.preset);
      if (preset) {
        this.providerForm.baseUrl = preset.baseUrl;
        if (!this.providerForm.name || this.presets.some((p) => p.id === this.providerForm.name)) {
          this.providerForm.name = preset.id === 'custom' ? 'custom-llm' : preset.id;
        }
      }
    },

    async addProvider() {
      this.busy.addProvider = true;
      try {
        const res = await this.apiFetch('/api/providers', {
          method: 'POST',
          body: JSON.stringify({
            preset: this.providerForm.preset,
            name: this.providerForm.name,
            baseUrl: this.providerForm.baseUrl,
            apiKey: this.providerForm.apiKey,
            authType: this.providerForm.authType || 'auto',
            siteUrl: this.providerForm.siteUrl || '',
            appTitle: this.providerForm.appTitle || '',
            organization: this.providerForm.organization || '',
            extraHeaders: this.providerForm.extraHeadersText || '',
            defaultParams: this.providerForm.defaultParamsText || '',
            proxyMode: this.providerForm.proxyMode || 'inherit',
            proxyUrl: this.providerForm.proxyUrl || '',
          }),
        });
        this.providerForm.apiKey = '';
        this.providerForm.extraHeadersText = '';
        this.providerForm.defaultParamsText = '';
        this.showAddAdvanced = false;
        this.addProviderOpen = false;
        await this.loadState();
        if (res.testReport) {
          this.postProviderTestToChat({
            provider: res.provider,
            testReport: res.testReport,
            contextLabel: 'تست خودکار پس از افزودن سرویس‌دهنده',
          });
        }
        if (res.probeOk) {
          this.toast('Provider متصل شد و نتیجه تست در چت ثبت گردید');
        } else {
          this.toast(res.probeError || 'Provider اضافه شد اما بررسی اولیه ناموفق بود', res.needsReauth ? 'error' : 'warning');
          if (res.needsReauth && res.provider) {
            this.openEditProvider(res.provider);
          }
        }
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.addProvider = false;
      }
    },

    openEditProviderById(id) {
      const prov = this.providers.find((p) => p.id === id);
      if (prov) {
        this.openEditProvider(prov);
      } else {
        this.switchTab('providers');
      }
    },

    effectiveProviderApis(prov) {
      if (!prov) return [];
      const list = [];
      const pool = Array.isArray(prov.apiPool) ? prov.apiPool : [];
      if (prov.primaryApiEnabled !== false && (prov.hasKey || pool.length === 0)) {
        list.push({
          id: 'primary',
          label: 'کلید اصلی',
          maskedKey: prov.maskedKey || '',
          enabled: true,
          priority: 0,
          rpm: 0,
        });
      }
      for (const item of pool) {
        if (item.enabled === false) continue;
        list.push({
          id: item.id,
          label: item.label || 'API',
          maskedKey: item.maskedKey || '',
          enabled: true,
          priority: item.priority || 1,
          rpm: item.rpm || 0,
        });
      }
      return list;
    },

    addApiPoolEntry() {
      const nextIdx = (this.editProviderModal.apiPool?.length || 0) + 1;
      this.editProviderModal.apiPool.push({
        id: '',
        label: `API #${nextIdx}`,
        apiKey: '',
        maskedKey: '',
        showKey: false,
        enabled: true,
        priority: nextIdx,
        weight: 1,
        rpm: 0,
        allowedModelsText: '',
        hostMode: 'auto',
        hostsText: '',
        ignoreText: '',
        hostSort: 'default',
        allowFallbacks: true,
        note: '',
      });
    },

    removeApiPoolEntry(idx) {
      this.editProviderModal.apiPool.splice(idx, 1);
    },

    openEditProvider(prov, initialTab = 'general') {
      const hdrs = prov.extraHeaders && typeof prov.extraHeaders === 'object' ? prov.extraHeaders : {};
      const hdrLines = Object.entries(hdrs)
        .filter(([, v]) => !String(v || '').includes('••••'))
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n');
      const paramsObj = prov.defaultParams && typeof prov.defaultParams === 'object' ? prov.defaultParams : {};
      const paramsStr = Object.keys(paramsObj).length > 0 ? JSON.stringify(paramsObj, null, 2) : '';
      const hr = prov.hostRouting || {};
      const ps = prov.providerStrategy || {};
      const pool = Array.isArray(prov.apiPool)
        ? prov.apiPool.map((item) => ({
            id: item.id || '',
            label: item.label || 'API',
            apiKey: '',
            maskedKey: item.maskedKey || '',
            showKey: false,
            enabled: item.enabled !== false,
            priority: Number(item.priority) || 1,
            weight: Number(item.weight) || 1,
            rpm: Number(item.rpm) || 0,
            allowedModelsText: Array.isArray(item.allowedModels) ? item.allowedModels.join(', ') : '',
            hostMode: item.hostRouting?.mode || 'auto',
            hostsText: Array.isArray(item.hostRouting?.hosts) ? item.hostRouting.hosts.join(', ') : '',
            ignoreText: Array.isArray(item.hostRouting?.ignore) ? item.hostRouting.ignore.join(', ') : '',
            hostSort: item.hostRouting?.sort || 'default',
            allowFallbacks: item.hostRouting?.allowFallbacks !== false,
            note: item.note || '',
          }))
        : [];

      this.editProviderModal = {
        open: true,
        activeTab: initialTab,
        id: prov.id,
        name: prov.name || '',
        preset: prov.preset || 'custom',
        baseUrl: prov.baseUrl || '',
        apiKey: '',
        maskedKey: prov.maskedKey || '',
        primaryApiEnabled: prov.primaryApiEnabled !== false,
        supportsHostRouting: Boolean(prov.supportsHostRouting || prov.preset === 'openrouter' || String(prov.baseUrl || '').includes('openrouter.ai')),
        authType: prov.authType || 'auto',
        siteUrl: prov.siteUrl || '',
        appTitle: prov.appTitle || '',
        organization: prov.organization || '',
        extraHeadersText: hdrLines,
        defaultParamsText: paramsStr,
        proxyMode: prov.proxyMode || 'inherit',
        proxyUrl: prov.proxyUrl || '',
        providerStrategy: {
          type: ps.type || 'ordered',
          rotateOn429: ps.rotateOn429 !== false,
          rotateOnAuthError: ps.rotateOnAuthError !== false,
        },
        hostRouting: {
          mode: hr.mode || 'auto',
          hostsText: Array.isArray(hr.hosts) ? hr.hosts.join(', ') : '',
          ignoreText: Array.isArray(hr.ignore) ? hr.ignore.join(', ') : '',
          sort: hr.sort || 'default',
          allowFallbacks: hr.allowFallbacks !== false,
          hostKeysText: hr.hostKeys && Object.keys(hr.hostKeys).length
            ? Object.entries(hr.hostKeys).map(([h, v]) => `${h}: ${v}`).join('\n')
            : '',
        },
        apiPool: pool,
        error: prov.lastError || '',
      };
    },

    async saveProviderEdit() {
      const id = this.editProviderModal.id;
      if (!id) return;
      this.busy.saveEditProvider = true;
      this.editProviderModal.error = '';
      try {
        const splitList = (txt) =>
          String(txt || '')
            .split(/[\n,]/)
            .map((s) => s.trim())
            .filter(Boolean);

        const serializedPool = (this.editProviderModal.apiPool || []).map((item, idx) => {
          const entry = {
            ...(item.id ? { id: item.id } : {}),
            label: String(item.label || `API #${idx + 1}`).trim(),
            enabled: item.enabled !== false,
            priority: Number(item.priority) || idx + 1,
            weight: Number(item.weight) || 1,
            rpm: Number(item.rpm) || 0,
            allowedModels: splitList(item.allowedModelsText),
            hostRouting: {
              mode: item.hostMode || 'auto',
              hosts: splitList(item.hostsText),
              ignore: splitList(item.ignoreText),
              sort: item.hostSort || 'default',
              allowFallbacks: item.allowFallbacks !== false,
            },
            note: item.note || '',
          };
          if (item.apiKey && item.apiKey.trim()) {
            entry.apiKey = item.apiKey.trim();
          }
          return entry;
        });

        const body = {
          name: this.editProviderModal.name,
          preset: this.editProviderModal.preset,
          baseUrl: this.editProviderModal.baseUrl,
          primaryApiEnabled: this.editProviderModal.primaryApiEnabled,
          supportsHostRouting: this.editProviderModal.supportsHostRouting,
          authType: this.editProviderModal.authType,
          siteUrl: this.editProviderModal.siteUrl,
          appTitle: this.editProviderModal.appTitle,
          organization: this.editProviderModal.organization,
          defaultParams: this.editProviderModal.defaultParamsText || '{}',
          proxyMode: this.editProviderModal.proxyMode || 'inherit',
          proxyUrl: this.editProviderModal.proxyUrl || '',
          providerStrategy: this.editProviderModal.providerStrategy,
          hostRouting: {
            mode: this.editProviderModal.hostRouting.mode || 'auto',
            hosts: splitList(this.editProviderModal.hostRouting.hostsText),
            ignore: splitList(this.editProviderModal.hostRouting.ignoreText),
            sort: this.editProviderModal.hostRouting.sort || 'default',
            allowFallbacks: this.editProviderModal.hostRouting.allowFallbacks !== false,
            hostKeys: this.parseHostKeysText(this.editProviderModal.hostRouting.hostKeysText),
          },
          apiPool: serializedPool,
          retest: true,
        };
        if (this.editProviderModal.apiKey.trim() !== '') {
          body.apiKey = this.editProviderModal.apiKey.trim();
        }
        if (this.editProviderModal.extraHeadersText.trim() !== '') {
          body.extraHeaders = this.editProviderModal.extraHeadersText;
        }
        const res = await this.apiFetch(`/api/providers/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
        await this.loadState();
        if (res.ok) {
          this.editProviderModal.open = false;
          this.toast(`تنظیمات "${res.provider.name}" ذخیره و اتصال (${res.provider.models?.length || 0} مدل) تأیید شد`);
        } else {
          this.editProviderModal.error = res.error || 'تست اتصال با تنظیمات جدید ناموفق بود.';
          this.toast(this.editProviderModal.error, 'error');
        }
      } catch (err) {
        this.editProviderModal.error = err.message;
        this.toast(err.message, 'error');
      } finally {
        this.busy.saveEditProvider = false;
      }
    },

    async testProvider(id) {
      this.busy['testProv_' + id] = true;
      try {
        const res = await this.apiFetch(`/api/providers/${id}/test`, { method: 'POST' });
        await this.loadState();
        if (res.ok) {
          this.toast(`اتصال موفق (${res.provider.models.length} مدل، ${res.latencyMs}ms)`);
        } else {
          this.toast(`تست ناموفق: ${res.error}`, 'error');
          if (res.needsReauth && res.provider) {
            this.openEditProvider(res.provider);
          }
        }
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy['testProv_' + id] = false;
      }
    },

    async toggleProvider(prov) {
      try {
        await this.apiFetch(`/api/providers/${prov.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled: prov.enabled === false }),
        });
        await this.loadState();
        this.toast('وضعیت Provider تغییر کرد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    toggleProviderSelection(id) {
      if (this.selectedProviderIds.includes(id)) {
        this.selectedProviderIds = this.selectedProviderIds.filter((x) => x !== id);
      } else {
        this.selectedProviderIds = [...this.selectedProviderIds, id];
      }
    },

    toggleSelectAllProviders() {
      if (this.selectedProviderIds.length === this.providers.length) {
        this.selectedProviderIds = [];
      } else {
        this.selectedProviderIds = this.providers.map((p) => p.id);
      }
    },

    openStrategyBuilder() {
      const selected = this.providers.filter((p) => this.selectedProviderIds.includes(p.id));
      const provList = selected.length > 0 ? selected : this.providers.filter((p) => p.enabled !== false);
      const models = [];
      for (const p of provList) {
        for (const m of p.models || []) {
          models.push({ fullId: `${p.name}/${m.id}`, modelId: m.id, providerId: p.id, providerName: p.name, isFree: Boolean(m.isFree) });
        }
      }
      this.strategyModal = {
        open: true,
        editingKeyId: '',
        activeLevel: 'level1',
        name: selected.length > 0 ? selected.map((p) => p.name).join('+') + '-strategy' : 'multi-level-strategy',
        type: 'cheapest',
        providerIds: selected.map((p) => p.id),
        apiSelections: [],
        modelSearch: '',
        availableModels: models,
        selectedModels: selected.length > 0 ? models.slice(0, 40).map((m) => m.fullId) : [],
        hostRouting: { mode: 'auto', hostsText: '', ignoreText: '', sort: 'default', allowFallbacks: true, hostKeysText: '' },
        apiKey: '',
        modelStrategies: [],
        newRuleModel: '',
        max_cost: 0,
        max_tokens_daily: 0,
        rpm: 60,
        budget_alert_pct: 80,
        fallback_free: true,
        ignore_client_model: true,
      };
    },

    openStrategyBuilderForCreate() {
      this.selectedProviderIds = [];
      this.openStrategyBuilder();
    },

    openEditKeyStrategy(k) {
      const st = k.strategy || {};
      const models = [];
      for (const p of this.providers) {
        if (p.enabled === false) continue;
        for (const m of p.models || []) {
          models.push({ fullId: `${p.name}/${m.id}`, modelId: m.id, providerId: p.id, providerName: p.name, isFree: Boolean(m.isFree) });
        }
      }
      const hr = st.hostRouting || {};
      const rules = Array.isArray(st.modelStrategies)
        ? st.modelStrategies.map((r) => ({
            modelPattern: r.modelPattern || '',
            strategyType: r.strategyType || 'ordered',
            targets: Array.isArray(r.targets) ? r.targets.map((t) => ({ ...t })) : [],
            hostMode: r.hostRouting?.mode || 'auto',
            hostsText: Array.isArray(r.hostRouting?.hosts) ? r.hostRouting.hosts.join(', ') : '',
            ignoreText: Array.isArray(r.hostRouting?.ignore) ? r.hostRouting.ignore.join(', ') : '',
            hostSort: r.hostRouting?.sort || 'default',
            allowFallbacks: r.hostRouting?.allowFallbacks !== false,
            hostKeysText: r.hostRouting?.hostKeys && Object.keys(r.hostRouting.hostKeys).length
              ? Object.entries(r.hostRouting.hostKeys).map(([h, v]) => `${h}: ${v}`).join('\n')
              : '',
            discoveredHosts: [],
            discoveredProviders: this.matchingLiteRouteApisForPattern(r.modelPattern || ''),
            discovering: false,
            discoverMsg: '',
          }))
        : [];

      this.strategyModal = {
        open: true,
        editingKeyId: k.id,
        activeLevel: 'level1',
        name: k.name || '',
        type: st.type || 'cheapest',
        providerIds: Array.isArray(st.providerIds) ? [...st.providerIds] : [],
        apiSelections: Array.isArray(st.apiSelections) ? st.apiSelections.map((s) => ({ ...s })) : [],
        modelSearch: '',
        availableModels: models,
        selectedModels: Array.isArray(st.models) ? [...st.models] : [],
        hostRouting: {
          mode: hr.mode || 'auto',
          hostsText: Array.isArray(hr.hosts) ? hr.hosts.join(', ') : '',
          ignoreText: Array.isArray(hr.ignore) ? hr.ignore.join(', ') : '',
          sort: hr.sort || 'default',
          allowFallbacks: hr.allowFallbacks !== false,
          hostKeysText: hr.hostKeys && Object.keys(hr.hostKeys).length
            ? Object.entries(hr.hostKeys).map(([h, v]) => `${h}: ${v}`).join('\n')
            : '',
        },
        apiKey: st.apiKey || '',
        modelStrategies: rules,
        newRuleModel: '',
        max_cost: Number(st.max_cost) || 0,
        max_tokens_daily: Number(st.max_tokens_daily) || 0,
        rpm: Number(st.rpm) || 0,
        budget_alert_pct: Number(st.budget_alert_pct) || 80,
        fallback_free: st.fallback_free !== false,
        ignore_client_model: Boolean(st.ignore_client_model),
      };
    },

    isApiSelectedInStrategy(providerId, apiId) {
      return (this.strategyModal.apiSelections || []).some(
        (s) => s.providerId === providerId && s.apiId === apiId
      );
    },

    toggleStrategyApiSelection(providerId, apiId) {
      const exists = this.isApiSelectedInStrategy(providerId, apiId);
      if (exists) {
        this.strategyModal.apiSelections = this.strategyModal.apiSelections.filter(
          (s) => !(s.providerId === providerId && s.apiId === apiId)
        );
      } else {
        this.strategyModal.apiSelections = [...this.strategyModal.apiSelections, { providerId, apiId }];
        if (!this.strategyModal.providerIds.includes(providerId)) {
          this.strategyModal.providerIds = [...this.strategyModal.providerIds, providerId];
        }
      }
    },

    filteredCatalogForStrategy() {
      const q = String(this.strategyModal.modelSearch || '').trim().toLowerCase();
      const allowedProvs = new Set(this.strategyModal.providerIds || []);
      return (this.catalog || [])
        .filter((c) => {
          if (allowedProvs.size > 0) {
            const prov = this.providers.find((p) => p.name === c.providerName);
            if (prov && !allowedProvs.has(prov.id)) return false;
          }
          if (!q) return true;
          return c.fullId.toLowerCase().includes(q) || c.modelId.toLowerCase().includes(q);
        })
        .slice(0, 80);
    },

    toggleStrategyModel(fullId) {
      const idx = this.strategyModal.selectedModels.indexOf(fullId);
      if (idx === -1) {
        this.strategyModal.selectedModels = [...this.strategyModal.selectedModels, fullId];
      } else {
        this.strategyModal.selectedModels = this.strategyModal.selectedModels.filter((m) => m !== fullId);
      }
    },

    moveStrategyModel(idx, dir) {
      const arr = [...this.strategyModal.selectedModels];
      const target = idx + dir;
      if (target < 0 || target >= arr.length) return;
      [arr[idx], arr[target]] = [arr[target], arr[idx]];
      this.strategyModal.selectedModels = arr;
    },

    selectFreeModelsForStrategy() {
      const frees = this.filteredCatalogForStrategy().filter((c) => c.isFree).slice(0, 12).map((c) => c.fullId);
      this.strategyModal.selectedModels = [...new Set([...this.strategyModal.selectedModels, ...frees])];
    },

    sharedOrCatalogModelSuggestions() {
      const counts = new Map();
      for (const c of this.catalog || []) {
        counts.set(c.modelId, (counts.get(c.modelId) || 0) + 1);
      }
      return Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 40)
        .map(([modelId, count]) => ({ modelId, count }));
    },

    matchingLiteRouteApisForPattern(pattern) {
      const pat = String(pattern || '').trim().toLowerCase();
      if (!pat) return [];
      const strippedPat = pat.replace(/:(?:free|beta|extended|thinking)$/i, '').split('/').pop();
      const rows = [];
      for (const p of this.providers || []) {
        if (p.enabled === false) continue;
        const matched = (p.models || []).some((m) => {
          const id = String(m.id || '').toLowerCase();
          const fId = `${p.name}/${m.id}`.toLowerCase();
          if (id === pat || fId === pat || id.includes(pat)) return true;
          const tail = id.replace(/:(?:free|beta|extended|thinking)$/i, '').split('/').pop();
          return Boolean(strippedPat && tail === strippedPat);
        });
        if (!matched) continue;
        rows.push({
          providerId: p.id,
          providerName: p.name,
          supportsHostRouting: Boolean(p.supportsHostRouting || p.preset === 'openrouter' || String(p.baseUrl || '').includes('openrouter.ai')),
          lastLatencyMs: p.lastLatencyMs,
          apis: this.effectiveProviderApis(p),
        });
      }
      return rows;
    },

    addModelStrategyRule(patternInput = '') {
      const pat = String(patternInput || this.strategyModal.newRuleModel || '').trim();
      if (!pat) {
        this.toast('ابتدا نام یا الگوی مدل را وارد یا انتخاب کنید.', 'warning');
        return;
      }
      this.strategyModal.modelStrategies.push({
        modelPattern: pat,
        strategyType: 'ordered',
        targets: [],
        hostMode: 'auto',
        hostsText: '',
        ignoreText: '',
        hostKeysText: '',
        hostSort: 'default',
        allowFallbacks: true,
        discoveredHosts: [],
        discoveredProviders: this.matchingLiteRouteApisForPattern(pat),
        discovering: false,
        discoverMsg: '',
      });
      this.strategyModal.newRuleModel = '';
    },

    removeModelStrategyRule(idx) {
      this.strategyModal.modelStrategies.splice(idx, 1);
    },

    isRuleTargetSelected(rule, providerId, apiId) {
      return (rule.targets || []).some((t) => t.providerId === providerId && (t.apiId || 'primary') === (apiId || 'primary'));
    },

    toggleRuleTarget(ruleIdx, providerId, providerName, apiId) {
      const rule = this.strategyModal.modelStrategies[ruleIdx];
      if (!rule) return;
      const cleanApi = apiId || 'primary';
      const idx = (rule.targets || []).findIndex((t) => t.providerId === providerId && (t.apiId || 'primary') === cleanApi);
      if (idx === -1) {
        rule.targets.push({ providerId, providerName, apiId: cleanApi });
      } else {
        rule.targets.splice(idx, 1);
      }
    },

    moveRuleTarget(ruleIdx, targetIdx, dir) {
      const rule = this.strategyModal.modelStrategies[ruleIdx];
      if (!rule) return;
      const next = targetIdx + dir;
      if (next < 0 || next >= rule.targets.length) return;
      const arr = [...rule.targets];
      [arr[targetIdx], arr[next]] = [arr[next], arr[targetIdx]];
      rule.targets = arr;
    },

    async discoverHostsForRule(ruleIdx) {
      const rule = this.strategyModal.modelStrategies[ruleIdx];
      if (!rule || !rule.modelPattern) return;
      rule.discovering = true;
      rule.discoverMsg = '';
      try {
        const res = await this.apiFetch(`/api/models/hosts?modelId=${encodeURIComponent(rule.modelPattern)}`);
        rule.discoveredHosts = res.upstreamHosts || [];
        rule.discoveredProviders = res.liteRouteProviders || this.matchingLiteRouteApisForPattern(rule.modelPattern);
        if (rule.discoveredHosts.length > 0) {
          rule.discoverMsg = `${rule.discoveredHosts.length} میزبان از ${res.upstreamProviderName || 'سرویس‌دهنده'} دریافت شد.`;
        } else {
          rule.discoverMsg = `${rule.discoveredProviders.length} Provider در پنل برای این مدل یافت شد (امکان ثبت دستی میزبان بالادست نیز فعال است).`;
        }
      } catch (err) {
        rule.discoverMsg = err.message;
      } finally {
        rule.discovering = false;
      }
    },

    isRuleHostSelected(rule, hostName) {
      const list = String(rule.hostsText || '')
        .split(/[\n,]/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      return list.includes(String(hostName || '').trim().toLowerCase());
    },

    toggleRuleHost(ruleIdx, hostName) {
      const rule = this.strategyModal.modelStrategies[ruleIdx];
      if (!rule) return;
      const list = String(rule.hostsText || '')
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const existsIdx = list.findIndex((h) => h.toLowerCase() === hostName.toLowerCase());
      if (existsIdx === -1) {
        list.push(hostName);
        if (rule.hostMode === 'auto') rule.hostMode = 'only';
      } else {
        list.splice(existsIdx, 1);
      }
      rule.hostsText = list.join(', ');
    },

    strategyBuilderSummary() {
      const s = this.strategyModal;
      const parts = [
        `${(s.providerIds || []).length} Provider`,
        `${(s.apiSelections || []).length} API`,
        `${(s.selectedModels || []).length} مدل`,
        `${(s.modelStrategies || []).length} قانون میزبان`,
      ];
      const prefix = s.editingKeyId ? 'ویرایش: ' : 'خواهد شد: ';
      return prefix + parts.join(' • ');
    },

    async submitStrategyBuilder() {
      this.busy.strategyBuilder = true;
      try {
        const splitList = (txt) =>
          String(txt || '')
            .split(/[\n,]/)
            .map((s) => s.trim())
            .filter(Boolean);

        const parseHostKeysText = (txt) => this.parseHostKeysText(txt);

        const serializedRules = (this.strategyModal.modelStrategies || [])
          .filter((r) => String(r.modelPattern || '').trim())
          .map((r) => ({
            modelPattern: String(r.modelPattern).trim(),
            strategyType: r.strategyType || 'ordered',
            targets: Array.isArray(r.targets) ? r.targets : [],
            hostRouting: {
              mode: r.hostMode || 'auto',
              hosts: splitList(r.hostsText),
              ignore: splitList(r.ignoreText),
              sort: r.hostSort || 'default',
              allowFallbacks: r.allowFallbacks !== false,
              hostKeys: parseHostKeysText(r.hostKeysText),
            },
          }));

        const strategyPayload = {
          type: this.strategyModal.type,
          models: this.strategyModal.selectedModels,
          providerIds: this.strategyModal.providerIds,
          apiSelections: this.strategyModal.apiSelections,
          hostRouting: {
            mode: this.strategyModal.hostRouting?.mode || 'auto',
            hosts: splitList(this.strategyModal.hostRouting?.hostsText),
            ignore: splitList(this.strategyModal.hostRouting?.ignoreText),
            sort: this.strategyModal.hostRouting?.sort || 'default',
            allowFallbacks: this.strategyModal.hostRouting?.allowFallbacks !== false,
            hostKeys: parseHostKeysText(this.strategyModal.hostRouting?.hostKeysText),
          },
          apiKey: String(this.strategyModal.apiKey || '').trim(),
          modelStrategies: serializedRules,
          max_cost: Number(this.strategyModal.max_cost) || 0,
          max_tokens_daily: Number(this.strategyModal.max_tokens_daily) || 0,
          rpm: Number(this.strategyModal.rpm) || 0,
          budget_alert_pct: Number(this.strategyModal.budget_alert_pct) || 80,
          fallback_free: this.strategyModal.fallback_free,
          ignore_client_model: this.strategyModal.ignore_client_model,
        };

        let issuedToken = '';
        if (this.strategyModal.editingKeyId) {
          await this.apiFetch(`/api/keys/${this.strategyModal.editingKeyId}`, {
            method: 'PATCH',
            body: JSON.stringify({
              name: this.strategyModal.name,
              strategy: strategyPayload,
            }),
          });
          this.toast('استراتژی ۳ سطحی با موفقیت بروزرسانی شد');
        } else {
          const res = await this.apiFetch('/api/keys', {
            method: 'POST',
            body: JSON.stringify({
              name: this.strategyModal.name,
              strategy: strategyPayload,
            }),
          });
          issuedToken = res.key?.token || '';
          this.toast('استراتژی ۳ سطحی ساخته شد و در بخش استراتژی‌ها قابل مشاهده است');
        }

        this.strategyModal.open = false;
        this.selectedProviderIds = [];
        await this.loadState();
        this.switchTab('keys');
        if (issuedToken) {
          this.generatedKey = {
            open: true,
            token: issuedToken,
            name: this.strategyModal.name || 'کلید استراتژی',
            hint: 'این کلید را برای مشتری نگه دارید — تنها یک‌بار نمایش داده می‌شود',
          };
        }
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.strategyBuilder = false;
      }
    },

    // --- Virtual Keys & Strategies ---
    appendModelToKeyForm(fullId) {
      const lines = this.keyForm.modelsText
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (!lines.includes(fullId)) {
        lines.push(fullId);
        this.keyForm.modelsText = lines.join('\n');
      }
    },

    keyProvidersSummary(k) {
      const provIds = k.strategy?.providerIds || [];
      const apiSel = k.strategy?.apiSelections || [];
      if (provIds.length > 0) {
        const names = provIds
          .map((id) => this.providers.find((p) => p.id === id)?.name)
          .filter(Boolean);
        const apiNote = apiSel.length > 0 ? ` (${apiSel.length} API)` : '';
        if (names.length > 0) return names.join(' + ') + apiNote;
      }
      const models = k.strategy?.models || [];
      if (models.length === 0) return 'همه سرویس‌دهنده‌های فعال';
      const provs = [...new Set(models.map((m) => String(m).split('/')[0]).filter(Boolean))];
      return provs.join(' + ');
    },

    async createKey() {
      this.busy.createKey = true;
      try {
        const models = this.keyForm.modelsText
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter(Boolean);
        await this.apiFetch('/api/keys', {
          method: 'POST',
          body: JSON.stringify({
            name: this.keyForm.name,
            strategy: {
              type: this.keyForm.type,
              models,
              max_cost: Number(this.keyForm.max_cost) || 0,
              max_tokens_daily: Number(this.keyForm.max_tokens_daily) || 0,
              rpm: Number(this.keyForm.rpm) || 0,
              budget_alert_pct: Number(this.keyForm.budget_alert_pct) || 80,
              fallback_free: this.keyForm.fallback_free,
              ignore_client_model: this.keyForm.ignore_client_model,
            },
          }),
        });
        this.keyForm.name = '';
        this.keyForm.modelsText = '';
        this.addKeyOpen = false;
        await this.loadState();
        this.toast('استراتژی و کلید مجازی با موفقیت ساخته شد');
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.createKey = false;
      }
    },

    async toggleKey(k) {
      try {
        await this.apiFetch(`/api/keys/${k.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled: k.enabled === false }),
        });
        await this.loadState();
        this.toast('وضعیت کلید تغییر کرد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    async quickTestKey(id) {
      this.busy['testKey_' + id] = true;
      try {
        const res = await this.apiFetch(`/api/keys/${id}/test`, { method: 'POST' });
        await this.loadState();
        this.toast(`تست موفق از ${res.meta.provider}/${res.meta.model} (${res.meta.latencyMs}ms)`);
      } catch (err) {
        this.toast(`تست ناموفق: ${err.message}`, 'error');
      } finally {
        this.busy['testKey_' + id] = false;
      }
    },

    // --- Modal Delete Confirmation ---
    confirmDelete(kind, id, label) {
      this.modal = {
        open: true,
        title: kind === 'provider' ? 'حذف Provider' : 'حذف استراتژی / کلید مجازی',
        message: `آیا از حذف "${label}" مطمئن هستید؟ این عمل قابل بازگشت نیست.`,
        onConfirm: async () => {
          try {
            const url = kind === 'provider' ? `/api/providers/${id}` : `/api/keys/${id}`;
            await this.apiFetch(url, { method: 'DELETE' });
            this.modal.open = false;
            await this.loadState();
            this.toast('با موفقیت حذف شد');
          } catch (err) {
            this.toast(err.message, 'error');
          }
        },
      };
    },

    async executeModalConfirm() {
      if (typeof this.modal.onConfirm === 'function') {
        await this.modal.onConfirm();
      }
    },

    // --- Chat Sessions, Redaction, Long Expand & Starters ---
    redactSensitiveText(raw) {
      let text = String(raw || '');
      let count = 0;
      const maskToken = (tok) => {
        count += 1;
        if (tok.length <= 12) return '[کلید-مخفی]';
        return `${tok.slice(0, 8)}••••${tok.slice(-4)}`;
      };
      text = text.replace(/\b(Bearer\s+)([a-zA-Z0-9._-]{10,})/gi, (_m, pfx, tok) => `${pfx}${maskToken(tok)}`);
      text = text.replace(/\b(sk-or-v1-[a-zA-Z0-9_-]{8,}|sk-proj-[a-zA-Z0-9_-]{8,}|sk-lr-(?!master-)[a-zA-Z0-9_-]{8,}|sk-[a-zA-Z0-9_-]{8,}|gsk_[a-zA-Z0-9_-]{8,}|AIza[a-zA-Z0-9_-]{10,})/g, (tok) =>
        maskToken(tok)
      );
      return { text, redactedCount: count };
    },

    isLongMessage(msg) {
      const content = String(msg?.content || '');
      if (!content) return false;
      return content.length > 260 || content.split('\n').length > 5;
    },

    deriveLocalSessionTitle(raw) {
      const text = String(raw || '').trim();
      if (!text) return 'گفتگوی جدید';
      if (/openrouter|@openrouter\/sdk/i.test(text)) return 'اتصال OpenRouter و ساخت Agent';
      if (/تست|بررسی اتصال/i.test(text)) return 'تست اتصال سرویس‌دهنده‌ها';
      if (/مصرف|بودجه|هزینه|گزارش/i.test(text)) return 'گزارش مصرف و بودجه';
      if (/خطا|سلامت|مدارشکن|عیب/i.test(text)) return 'خطایابی و سلامت سیستم';
      if (/agent|ایجنت|کلید/i.test(text)) return 'ساخت Agent و کلید مجازی';
      const cleaned = text.replace(/https?:\/\/\S+/g, '').replace(/(?:sk-|gsk_|AIza)\S+/g, '').trim();
      if (!cleaned) return 'پیکربندی سرویس API';
      const words = cleaned.split(/\s+/).slice(0, 5).join(' ');
      return words.length > 36 ? `${words.slice(0, 34)}…` : words;
    },

    activeChatSession() {
      return this.chatSessions.find((s) => s.id === this.activeSessionId) || null;
    },

    loadChatSessions() {
      try {
        const raw = localStorage.getItem('lr_chat_sessions_v1');
        const parsed = raw ? JSON.parse(raw) : null;
        if (Array.isArray(parsed) && parsed.length > 0) {
          this.chatSessions = parsed.slice(0, 15).map((s) => ({
            id: String(s.id || `sess_${Date.now()}`),
            title: String(s.title || 'گفتگوی جدید'),
            updatedAt: s.updatedAt || new Date().toISOString(),
            messages: Array.isArray(s.messages)
              ? s.messages.map((m) => ({
                  ...m,
                  content: this.redactSensitiveText(m.content || '').text,
                  expanded: false,
                  ...(m.inputForm ? { inputForm: { ...m.inputForm, apiKey: '' } } : {}),
                }))
              : [],
          }));
          this.activeSessionId = this.chatSessions[0].id;
          this.assistantChat = [...this.chatSessions[0].messages];
          return;
        }
      } catch {
        // ignore corrupted storage
      }
      this.createNewChatSession(false);
    },

    persistChatSessions() {
      const idx = this.chatSessions.findIndex((s) => s.id === this.activeSessionId);
      if (idx !== -1) {
        this.chatSessions[idx].messages = this.assistantChat.map((m) => ({
          ...m,
          content: this.redactSensitiveText(m.content || '').text,
          ...(m.inputForm ? { inputForm: { ...m.inputForm, apiKey: '' } } : {}),
        }));
        this.chatSessions[idx].updatedAt = new Date().toISOString();
      }
      try {
        localStorage.setItem('lr_chat_sessions_v1', JSON.stringify(this.chatSessions.slice(0, 15)));
      } catch {
        // ignore quota limits
      }
    },

    createNewChatSession(focusInput = true) {
      const id = `sess_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
      const session = {
        id,
        title: 'گفتگوی جدید',
        updatedAt: new Date().toISOString(),
        messages: [],
      };
      this.chatSessions.unshift(session);
      if (this.chatSessions.length > 15) this.chatSessions.pop();
      this.activeSessionId = id;
      this.assistantChat = [];
      this.assistantResult = null;
      this.persistChatSessions();
      if (focusInput) {
        this.$nextTick(() => {
          const el = this.$refs.chatInput;
          if (el) el.focus();
        });
      }
    },

    switchChatSession(sessionId) {
      this.persistChatSessions();
      const target = this.chatSessions.find((s) => s.id === sessionId);
      if (!target) return;
      this.activeSessionId = target.id;
      this.assistantChat = [...(target.messages || [])];
      this.assistantResult = null;
      this.scrollChatToBottom();
    },

    clearActiveChatSession() {
      this.assistantChat = [];
      this.assistantResult = null;
      const s = this.activeChatSession();
      if (s) s.title = 'گفتگوی جدید';
      this.persistChatSessions();
    },

    updateActiveSessionTitle(nextTitle) {
      const clean = String(nextTitle || '').trim();
      if (!clean) return;
      const s = this.activeChatSession();
      if (s) {
        s.title = clean.slice(0, 48);
        this.persistChatSessions();
      }
    },

    consumeInitialWizardTestReport() {
      try {
        const raw = sessionStorage.getItem('lr_initial_test_report');
        if (!raw) return;
        sessionStorage.removeItem('lr_initial_test_report');
        const report = JSON.parse(raw);
        if (report && report.providerName) {
          this.postProviderTestToChat({
            testReport: report,
            contextLabel: 'نتیجه تست اولیه پس از راه‌اندازی',
          });
        }
      } catch {
        // ignore storage errors
      }
    },

    postProviderTestToChat({ provider = null, testReport = null, contextLabel = 'تست اتصال سرویس‌دهنده' } = {}) {
      const report = testReport || (provider ? {
        providerId: provider.id,
        providerName: provider.name,
        preset: provider.preset,
        baseUrl: provider.baseUrl,
        ok: provider.lastStatus === 'online',
        status: provider.lastStatus || 'error',
        latencyMs: provider.lastLatencyMs || 0,
        modelsCount: (provider.models || []).length,
        freeModelsCount: (provider.models || []).filter((m) => m.isFree).length,
        recommendedModel: provider.models?.find((m) => m.isFree)?.id || provider.models?.[0]?.id || '',
        sampleModels: (provider.models || []).slice(0, 5),
        error: provider.lastError || null,
        needsReauth: false,
      } : null);
      if (!report) return;

      const s = this.activeChatSession();
      if (s && s.title === 'گفتگوی جدید') {
        this.updateActiveSessionTitle(`تست ${report.providerName}`);
      }
      const summaryLine = report.ok
        ? `${contextLabel}: اتصال به «${report.providerName}» موفق بود (${report.modelsCount} مدل، ${report.freeModelsCount} رایگان، ${report.latencyMs}ms).`
        : `${contextLabel}: اتصال به «${report.providerName}» با خطا مواجه شد — ${report.error || 'خطای نامشخص'}`;

      this.assistantChat.push({
        role: 'assistant',
        content: summaryLine,
        testReport: report,
        needsReauth: Boolean(report.needsReauth),
        failedProviderId: report.needsReauth ? report.providerId : '',
        expanded: false,
      });
      this.persistChatSessions();
      this.scrollChatToBottom();
    },

    // ---------- Command wizard (منوی فرمان‌ها) ----------
    cmdSamples: [
      'مدل z-ai/glm-5.3-flash رو از openrouter ثبت کن',
      'یک provider جدید برای deepseek اضافه کن',
      'استراتژی جدید ارزون بساز به اسم economic با بودجه 5 دلار',
      'پروکسی خروجی رو روی http://127.0.0.1:7890 بذار',
    ],

    setAssistantMode(mode) {
      this.assistantMode = mode === 'chat' ? 'chat' : 'commands';
    },

    cmdUseSample(text) {
      this.cmd.text = text;
      this.runCommandParse();
    },

    cmdReset() {
      this.cmd.step = 'input';
      this.cmd.parsed = null;
      this.cmd.form = {};
      this.cmd.showAdvanced = false;
      this.cmd.error = '';
      this.cmd.success = null;
      this.cmd.profile = null;
      this.cmd.guidance = null;
      this.cmd.guidanceBusy = false;
      this.cmd.guidanceError = '';
      this.cmd.hostPlans = {};
      this.cmd.hostKeys = {};
      this.cmd.strategyPlan = '';
      this.cmd.freePreferred = false;
      this.cmd.genKey = false;
      this.cmd.genKeyName = '';
    },

    // Host-plan / host-key columns of the wizard hosts table (host = upstream provider name)
    providerForHost(hostName) {
      return String(hostName || '').trim();
    },

    // Host include/exclude checkbox (strategy itself is provider-level now, see cmd.strategyPlan).
    cmdHostIncluded(hostName) {
      return this.cmd.hostPlans?.[this.providerForHost(hostName)] !== 'off';
    },

    setCmdHostIncluded(hostName, included) {
      const name = this.providerForHost(hostName);
      if (!name) return;
      if (included) delete this.cmd.hostPlans[name];
      else this.cmd.hostPlans[name] = 'off';
      this.syncCmdFreeSlug();
    },

    // Hosts of the resolved model split by what they can serve: a provider can be
    // both free (under the ":free" slug) and paid, so the counters may overlap.
    cmdHostCounts() {
      const eps = this.cmdProfileEndpoints();
      const free = eps.filter((e) => e.freeVariant).length;
      const paid = eps.filter((e) => e.paidVariant).length;
      return { free, paid, total: eps.length, mixed: free > 0 && paid > 0 };
    },

    // A model page addressed as ":free" means free routing — keep only the hosts
    // that can serve it free, but leave the rest visible so the user can switch back.
    cmdApplyFreeDefaults() {
      const profile = this.cmd.profile;
      if (!profile || profile.requestedVariant !== 'free') return;
      if (!this.cmdProfileEndpoints().some((e) => e.freeVariant)) return;
      const plans = {};
      for (const ep of this.cmdProfileEndpoints()) {
        const name = this.providerForHost(ep.providerName);
        if (name && !ep.freeVariant) plans[name] = 'off';
      }
      this.cmd.hostPlans = plans;
      this.cmd.freePreferred = true;
      if (!this.cmd.strategyPlan) this.cmd.strategyPlan = 'free_first';
      this.syncCmdFreeSlug();
    },

    cmdSelectFreeHostsOnly() {
      const plans = {};
      for (const ep of this.cmdProfileEndpoints()) {
        const name = this.providerForHost(ep.providerName);
        if (name && !ep.freeVariant) plans[name] = 'off';
      }
      this.cmd.hostPlans = plans;
      this.cmd.strategyPlan = 'free_first';
      this.cmd.freePreferred = true;
      this.syncCmdFreeSlug();
    },

    cmdSelectAllHosts() {
      this.cmd.hostPlans = {};
      if (this.cmd.strategyPlan === 'free_first') this.cmd.strategyPlan = 'cheapest';
      this.cmd.freePreferred = false;
      this.syncCmdFreeSlug();
    },

    onCmdStrategyPlanChange() {
      this.cmd.freePreferred = this.cmd.strategyPlan === 'free_first';
      if (this.cmd.freePreferred && this.cmdHostCounts().mixed) this.cmdSelectFreeHostsOnly();
      else this.syncCmdFreeSlug();
    },

    // Keep the registered model identity honest: ":free" only while the user wants
    // free routing and every selected host can serve it; otherwise the priced slug.
    syncCmdFreeSlug() {
      if (this.cmd.parsed?.intent !== 'model') return;
      const eps = this.cmdProfileEndpoints();
      if (!eps.some((e) => e.freeVariant)) return;
      const base = String(this.cmd.form.modelId || '').replace(/:free$/i, '');
      if (!base) return;
      const included = eps.filter((e) => this.cmdHostIncluded(e.providerName));
      if (included.length === 0) return;
      const freeOnly = Boolean(this.cmd.freePreferred) && included.every((e) => e.freeVariant);
      this.cmd.form.modelId = freeOnly ? `${base}:free` : base;
      this.cmd.form.isFree = freeOnly;
      if (freeOnly) {
        this.cmd.form.promptPricePerMillion = 0;
        this.cmd.form.completionPricePerMillion = 0;
      } else {
        const priced = included
          .filter((e) => e.paidVariant && (e.promptPerMillion !== null || e.completionPerMillion !== null))
          .sort((a, b) => (a.promptPerMillion ?? 0) + (a.completionPerMillion ?? 0) - ((b.promptPerMillion ?? 0) + (b.completionPerMillion ?? 0)))[0];
        if (priced) {
          this.cmd.form.promptPricePerMillion = priced.promptPerMillion ?? 0;
          this.cmd.form.completionPricePerMillion = priced.completionPerMillion ?? 0;
        }
      }
    },

    cmdHostKeyValue(hostName) {
      return this.cmd.hostKeys?.[this.providerForHost(hostName)] || '';
    },

    // "host: key" lines → { host: key } map (used for per-host API keys)
    parseHostKeysText(txt) {
      const out = {};
      for (const line of String(txt || '').split(/\n/)) {
        const idx = line.indexOf(':');
        if (idx === -1) continue;
        const host = line.slice(0, idx).trim();
        const key = line.slice(idx + 1).trim();
        if (host && key) out[host] = key;
      }
      return out;
    },

    setCmdHostKey(hostName, value) {
      const name = this.providerForHost(hostName);
      if (!name) return;
      const val = String(value || '').trim();
      if (val.includes('••••')) return; // masked round-trip never overwrites a real key
      if (!val) delete this.cmd.hostKeys[name];
      else this.cmd.hostKeys[name] = val;
    },

    cmdHostRoutingFromTable() {
      const plans = { ...(this.cmd.hostPlans || {}) };
      const keys = { ...(this.cmd.hostKeys || {}) };
      const all = this.cmdProfileEndpoints().map((ep) => this.providerForHost(ep.providerName)).filter(Boolean);
      const keep = all.filter((h) => plans[h] !== 'off');
      const dropped = all.filter((h) => plans[h] === 'off');
      const strategy = this.cmd.strategyPlan || '';
      const sortMap = { cheapest: 'price', free_first: 'price', latency_first: 'latency', quality_first: 'throughput' };
      const routing = {};
      // Strategy lives at the provider (hostRouting) level, not per host.
      if (strategy === 'ordered' && keep.length > 0) {
        routing.mode = 'order';
        routing.hosts = keep;
      } else if (sortMap[strategy]) {
        routing.sort = sortMap[strategy];
      }
      if (dropped.length > 0) {
        routing.ignore = dropped;
        if (strategy !== 'ordered' && keep.length > 0) {
          routing.mode = 'only';
          routing.hosts = keep;
        }
      }
      if (Object.keys(keys).length > 0) routing.hostKeys = keys;
      return routing;
    },

    cmdVisibleFields() {
      return (this.cmd.parsed?.fields || []).filter((f) => !f.advanced);
    },

    cmdAdvancedFields() {
      return (this.cmd.parsed?.fields || []).filter((f) => f.advanced);
    },

    cmdContextLabel(n) {
      const v = Number(n);
      if (!Number.isFinite(v) || v <= 0) return '—';
      if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v % 1_000_000 ? 1 : 0)}M توکن`;
      if (v >= 1_000) return `${Math.round(v / 1_000)}K توکن`;
      return `${v} توکن`;
    },

    cmdPriceLabel(perMillion) {
      const n = Number(perMillion);
      if (!Number.isFinite(n)) return '—';
      if (n === 0) return 'رایگان';
      return `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
    },

    cmdStatusLabel(status) {
      return { online: 'فعال', degraded: 'ناپایدار', unavailable: 'خارج از دسترس', unknown: 'نامشخص' }[status] || status || '—';
    },

    cmdFlashLabel(flash) {
      const bits = [];
      const r = this.cmd.profile?.recommendations || {};
      if (r.cheapest && flash.providerName === r.cheapest) bits.push('ارزان‌ترین');
      if (r.fastest && flash.providerName === r.fastest) bits.push('سریع‌ترین');
      if (r.mostReliable && flash.providerName === r.mostReliable) bits.push('پایدارترین');
      return bits.join(' · ');
    },

    cmdProfileEndpoints() {
      return this.cmd.profile?.endpoints || [];
    },

    cmdApplyGuidance() {
      const g = this.cmd.guidance;
      if (!g) return;
      const setIfField = (key, value) => {
        const f = (this.cmd.parsed?.fields || []).find((x) => x.key === key);
        if (f && value !== undefined) this.cmd.form[key] = value;
      };
      if (g.recommended_strategy) setIfField('strategyType', g.recommended_strategy);
      if (['cheapest', 'free_first', 'latency_first', 'quality_first', 'ordered'].includes(g.recommended_strategy)) {
        this.cmd.strategyPlan = g.recommended_strategy;
      }
      for (const step of g.steps || []) {
        for (const [k, v] of Object.entries(step.field_updates || {})) setIfField(k, v);
      }
      this.toast('پیشنهادهای هوش مصنوعی روی فرم اعمال شد.');
    },

    cmdMissingFields() {
      const missing = this.cmd.parsed?.missing || [];
      return missing.filter((k) => {
        const v = this.cmd.form[k];
        return Array.isArray(v) ? v.length === 0 : !String(v ?? '').trim();
      });
    },

    onCmdPresetChange() {
      const f = this.cmd.form;
      const preset = (this.presets || []).find((p) => p.id === f.preset);
      if (preset && preset.baseUrl) f.baseUrl = preset.baseUrl;
    },

    async runCommandParse() {
      if (!this.isAdmin) {
        this.toast('این بخش فقط برای مدیر مجاز است.', 'warning');
        return;
      }
      const text = String(this.cmd.text || '').trim();
      if (!text) {
        this.toast('متن درخواست را بنویسید یا یکی از نمونه‌ها را انتخاب کنید.', 'warning');
        return;
      }
      this.cmd.busy = true;
      this.cmd.error = '';
      try {
        const parsed = await this.apiFetch('/api/commands/parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        const form = {};
        for (const f of parsed.fields || []) {
          form[f.key] = f.value !== undefined && f.value !== null ? f.value : f.type === 'bool' ? false : f.type === 'number' ? 0 : f.type === 'multiselect' ? [] : '';
        }
        this.cmd.parsed = parsed;
        this.cmd.form = form;
        this.cmd.showAdvanced = false;
        this.cmd.profile = parsed.profile || null;
        this.cmdApplyFreeDefaults();
        this.cmd.guidance = parsed.guidance || null;
        this.cmd.step = 'overview';
        this.cmd.busy = false;
        // Fetch AI guidance in the background so a slow base model never blocks
        // the overview panel; it lands and populates the card when ready.
        if (this.cmd.profile && !this.cmd.guidance) this.loadCmdGuidance();
      } catch (err) {
        this.cmd.error = err.message || 'خطا در تحلیل درخواست.';
        this.cmd.busy = false;
      }
    },

    async loadCmdGuidance() {
      const profile = this.cmd.profile;
      if (!profile) return;
      this.cmd.guidanceBusy = true;
      try {
        const g = await this.apiFetch('/api/commands/guidance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profile, url: profile.url, message: this.cmd.text }),
        });
        if (g?.ok && g.guidance) {
          this.cmd.guidance = g.guidance;
          const recStrategy = g.guidance.recommended_strategy;
          if (recStrategy && (this.cmd.parsed?.fields || []).some((f) => f.key === 'strategyType')) {
            this.cmd.form.strategyType = recStrategy;
          }
          if (['cheapest', 'free_first', 'latency_first', 'quality_first', 'ordered'].includes(recStrategy)) {
            this.cmd.strategyPlan = recStrategy;
          }
        } else if (g?.error) {
          this.cmd.guidanceError = g.error;
        }
      } catch (err) {
        this.cmd.guidanceError = err.message || 'تولید دستورالعمل ناموفق بود.';
      } finally {
        this.cmd.guidanceBusy = false;
      }
    },

    cmdSubmitLabel() {
      const intent = this.cmd.parsed?.intent;
      return { provider: 'افزودن و تست سرویس‌دهنده', model: 'ثبت مدل و کشف میزبان‌ها', strategy: 'ایجاد استراتژی', proxy: 'ذخیرهٔ تنظیمات پروکسی' }[intent] || 'اعمال';
    },

    buildCmdPayload() {
      const f = this.cmd.form;
      const intent = this.cmd.parsed?.intent;
      if (intent === 'provider') {
        return {
          path: '/api/providers',
          body: {
            name: f.name,
            preset: f.preset,
            baseUrl: f.baseUrl,
            apiKey: f.apiKey,
            authType: f.authType || 'auto',
            siteUrl: f.siteUrl || '',
            appTitle: f.appTitle || '',
            organization: f.organization || '',
            proxyMode: f.proxyMode || 'inherit',
            proxyUrl: f.proxyUrl || '',
          },
          successTab: 'providers',
        };
      }
      if (intent === 'model') {
        return {
          path: '/api/models',
          body: {
            modelId: f.modelId,
            providerId: f.providerId,
            // A host the wizard does not know yet: the server builds this provider
            // from the pasted base URL instead of rejecting the model.
            baseUrl: f.baseUrl || '',
            providerName: f.providerName || '',
            apiKey: f.apiKey || '',
            ownedBy: f.ownedBy || '',
            isFree: Boolean(f.isFree),
            contextLength: Number(f.contextLength) || 128000,
            promptPricePerMillion: Number(f.promptPricePerMillion) || 0,
            completionPricePerMillion: Number(f.completionPricePerMillion) || 0,
            modality: f.modality || 'text->text',
            strategyType: f.strategyType || 'ordered',
            hostRouting: this.cmdHostRoutingFromTable(),
            discoverHosts: f.discoverHosts !== false,
          },
          successTab: 'models',
        };
      }
      if (intent === 'strategy') {
        return {
          path: '/api/strategies',
          body: {
            name: f.name,
            strategy: {
              type: f.type || 'cheapest',
              models: Array.isArray(f.models) ? f.models : [],
              max_cost: Number(f.max_cost) || 0,
              rpm: Number(f.rpm) || 0,
              max_tokens_daily: Number(f.max_tokens_daily) || 0,
              budget_alert_pct: Number(f.budget_alert_pct) || 80,
              priority: Number(f.priority) || 1,
              fallback_free: Boolean(f.fallback_free),
            },
          },
          successTab: 'keys',
        };
      }
      if (intent === 'proxy') {
        return {
          path: '/api/settings',
          body: { upstreamProxy: { enabled: Boolean(f.enabled), url: f.url || '' } },
          successTab: 'settings',
        };
      }
      return null;
    },

    async cmdSubmit() {
      if (!this.isAdmin) {
        this.toast('این بخش فقط برای مدیر مجاز است.', 'warning');
        return;
      }
      const missing = this.cmdMissingFields();
      if (missing.length > 0) {
        const labels = missing.map((k) => (this.cmd.parsed?.fields || []).find((f) => f.key === k)?.label || k);
        this.toast(`کمبود اطلاعات: ${labels.join('، ')}`, 'warning');
        return;
      }
      const target = this.buildCmdPayload();
      if (!target) {
        this.toast('این فرمان هنوز قابل اجرای خودکار نیست.', 'warning');
        return;
      }
      this.cmd.busy = true;
      this.cmd.error = '';
      try {
        const res = await this.apiFetch(target.path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(target.body),
        });
        const detail =
          this.cmd.parsed?.intent === 'model'
            ? `${res.provider?.name ? `سرویس‌دهندهٔ «${res.provider.name}» ساخته شد و ` : ''}${(res.discoveredHosts || []).length} میزبان بالادست کشف شد.`
            : this.cmd.parsed?.intent === 'provider'
              ? res.probeOk === false
                ? 'ثبت شد اما تست اتصال ناموفق بود — کلید/پروکسی را بررسی کنید.'
                : 'ثبت و تست اتصال با موفقیت انجام شد.'
              : 'عملیات با موفقیت انجام شد.';
        let wizardKeyOk = false;
        if (this.cmd.genKey && ['model', 'provider', 'strategy'].includes(this.cmd.parsed?.intent)) {
          try {
            wizardKeyOk = Boolean(await this.createWizardKey(this.cmd.parsed.intent, res));
          } catch (kerr) {
            this.toast(`کلید مجازی ساخته نشد: ${kerr.message || 'خطا'}`, 'error');
          }
        }
        this.cmdReset();
        await this.loadState();
        this.switchTab(target.successTab);
        this.toast(wizardKeyOk ? `${detail} کلید مجازی آمادهٔ کپی است.` : detail, res?.probeOk === false ? 'warning' : 'success');
      } catch (err) {
        this.cmd.error = err.message || 'خطا در اجرای فرمان.';
      } finally {
        this.cmd.busy = false;
      }
    },

    // Creates a customer virtual key bound to the resource just registered by the
    // wizard, then opens the reveal modal with the full token.
    async createWizardKey(intent, res) {
      const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const identity =
        intent === 'model' ? res?.model?.modelId : intent === 'provider' ? res?.provider?.name : res?.strategy?.name;
      const name = clean(this.cmd.genKeyName) || (identity ? `${clean(identity)} — کلید مشتری` : `کلید مشتری ${new Date().toLocaleDateString('fa-IR')}`);
      const body = { name };
      let hint = '';
      if (intent === 'strategy' && res?.strategy?.id) {
        body.strategyId = res.strategy.id;
        hint = `به استراتژی «${clean(res.strategy.name)}» وصل است و با آن به‌روزرسانی می‌شود.`;
      } else if (intent === 'model') {
        const plans = ['cheapest', 'free_first', 'latency_first', 'quality_first', 'ordered'];
        const type = plans.includes(this.cmd.strategyPlan) ? this.cmd.strategyPlan : 'cheapest';
        body.strategy = { type, models: res?.model?.modelId ? [res.model.modelId] : [] };
        hint = `محدود به مدل ${clean(res?.model?.modelId) || '—'} با استراتژی ${type}.`;
      } else {
        body.strategy = { type: 'cheapest', providerIds: res?.provider?.id ? [res.provider.id] : [] };
        hint = `مسیر درخواست‌ها از طریق سرویس‌دهندهٔ «${clean(res?.provider?.name) || '—'}».`;
      }
      const keyRes = await this.apiFetch('/api/keys', { method: 'POST', body: JSON.stringify(body) });
      if (keyRes?.key?.token) {
        this.generatedKey = { open: true, token: keyRes.key.token, name: keyRes.key.name || name, hint };
        return keyRes.key.token;
      }
      return null;
    },

    // ---------- Model directory (دایرکتوری مدل) ----------
    async openModelDirectory(modelRef) {
      const rec = (this.curatedModels || []).find((m) => m.id === modelRef || m.modelId === modelRef);
      if (!rec) {
        this.toast('مدل یافت نشد.', 'warning');
        return;
      }
      this.modelDir = { open: true, loading: true, error: '', model: rec, hosts: null, related: null, quickAdd: {} };
      const hostsReq = this.apiFetch(`/api/models/hosts?modelId=${encodeURIComponent(rec.modelId)}&providerId=${encodeURIComponent(rec.providerId || '')}`)
        .then((r) => (this.modelDir.hosts = r))
        .catch((e) => (this.modelDir.error = e.message || 'خطا در دریافت میزبان‌ها.'));
      const relatedReq = this.apiFetch(`/api/models/${encodeURIComponent(rec.id)}/related`)
        .then((r) => (this.modelDir.related = r))
        .catch(() => (this.modelDir.related = { related: [], source: 'offline' }));
      await Promise.allSettled([hostsReq, relatedReq]);
      this.modelDir.loading = false;
    },

    closeModelDirectory() {
      this.modelDir.open = false;
    },

    async syncModelDirectoryHosts() {
      const rec = this.modelDir.model;
      if (!rec) return;
      this.modelDir.loading = true;
      try {
        await this.apiFetch(`/api/models/${encodeURIComponent(rec.id)}/discover-hosts`, { method: 'POST' });
        const r = await this.apiFetch(`/api/models/hosts?modelId=${encodeURIComponent(rec.modelId)}&providerId=${encodeURIComponent(rec.providerId || '')}`);
        this.modelDir.hosts = r;
        await this.loadState();
        this.toast('میزبان‌های بالادست دوباره کشف شدند.');
      } catch (err) {
        this.modelDir.error = err.message || 'خطا در همگام‌سازی میزبان‌ها.';
      } finally {
        this.modelDir.loading = false;
      }
    },

    async quickRegisterRelated(r) {
      const rec = this.modelDir.model;
      if (!rec || !r?.modelId) return;
      this.modelDir.quickAdd[r.modelId] = 'busy';
      try {
        await this.apiFetch('/api/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            modelId: r.modelId,
            providerId: rec.providerId,
            ownedBy: r.ownedBy || '',
            isFree: Boolean(r.isFree),
            contextLength: r.contextLength || 128000,
            discoverHosts: true,
          }),
        });
        this.modelDir.quickAdd[r.modelId] = 'done';
        await this.loadState();
        this.toast(`مدل "${r.modelId}" ثبت شد و میزبان‌هایش کشف شدند.`);
      } catch (err) {
        this.modelDir.quickAdd[r.modelId] = 'error';
        this.toast(err.message || 'خطا در ثبت مدل.', 'error');
      }
    },

    async startStarterAction(kind) {
      if (!this.isAdmin) {
        this.toast('این عملیات فقط برای مدیر مجاز است.', 'warning');
        return;
      }
      if (kind === 'add_provider') {
        if (this.activeChatSession()?.title === 'گفتگوی جدید') {
          this.updateActiveSessionTitle('افزودن Provider جدید');
        }
        const reqObj = {
          kind: 'provider_key_setup',
          title: 'اتصال سریع Provider جدید',
          summary: 'پس از ذخیره، تست خودکار اتصال و لیست مدل‌ها در چت نمایش داده می‌شود',
          preset: 'openrouter',
          providerName: 'openrouter',
          baseUrl: 'https://openrouter.ai/api/v1',
          targetModel: '',
          keyName: 'openrouter-agent',
          options: [
            { id: 'new_key_agent', label: 'ثبت سرویس + ساخت کلید مجازی (Agent)', style: 'primary' },
            { id: 'save_provider_only', label: 'فقط افزودن و تست سرویس‌دهنده', style: 'secondary' },
          ],
        };
        const msgIdx = this.assistantChat.length;
        this.assistantChat.push({
          role: 'assistant',
          content: 'پنجره ورود اطلاعات سرویس‌دهنده باز شد. اطلاعات را در پنجره وارد و تأیید کنید:',
          expanded: false,
          inputRequest: reqObj,
          inputForm: {
            mode: 'new_key_agent',
            existingProviderId: '',
            preset: 'openrouter',
            providerName: 'openrouter',
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: '',
            showApiKey: false,
            keyName: 'openrouter-agent',
            targetModel: '',
            authType: 'auto',
            siteUrl: '',
            appTitle: '',
            organization: '',
            maxCost: 0,
            rpm: 60,
            showAdvanced: false,
            busy: false,
            completed: false,
            error: '',
            successMsg: '',
          },
        });
        this.openSmartSetupModal(reqObj, msgIdx);
        this.persistChatSessions();
        this.scrollChatToBottom();
        return;
      }

      if (kind === 'test_providers') {
        this.updateActiveSessionTitle('تست اتصال سرویس‌دهنده‌ها');
        this.assistantChat.push({ role: 'user', content: 'وضعیت و اتصال تمام Provider ها را تست کن', expanded: false });
        if (this.providers.length === 0) {
          this.assistantChat.push({
            role: 'assistant',
            content: 'هنوز هیچ سرویس‌دهنده‌ای به سیستم متصل نشده است. از گزینه «افزودن Provider جدید» استفاده کنید.',
            expanded: false,
          });
          this.persistChatSessions();
          this.scrollChatToBottom();
          return;
        }
        this.busy.assistant = true;
        try {
          for (const prov of this.providers) {
            const res = await this.apiFetch(`/api/providers/${prov.id}/test`, { method: 'POST' });
            this.postProviderTestToChat({
              provider: res.provider,
              testReport: res.testReport,
              contextLabel: 'تست زنده اتصال',
            });
          }
          await this.loadState();
        } catch (err) {
          this.assistantChat.push({ role: 'assistant', content: `خطا هنگام تست: ${err.message}`, expanded: false });
        } finally {
          this.busy.assistant = false;
          this.persistChatSessions();
          this.scrollChatToBottom();
        }
        return;
      }

      if (kind === 'create_agent') {
        this.updateActiveSessionTitle('ساخت Agent و کلید مجازی');
        this.assistantInput =
          this.providers.length > 0
            ? 'یک کلید مجازی با استراتژی cheapest، سقف بودجه ۲ دلار و محدودیت ۳۰ درخواست در دقیقه بساز'
            : this.sampleAgentPrompt;
        this.$nextTick(() => this.$refs.chatInput?.focus());
        return;
      }

      if (kind === 'usage_report') {
        this.updateActiveSessionTitle('گزارش مصرف و بودجه');
        this.assistantChat.push({ role: 'user', content: 'گزارش مصرف، هزینه و بودجه کلیدها را نمایش بده', expanded: false });
        this.busy.assistant = true;
        try {
          const analytics = await this.apiFetch(`/api/usage?days=${this.usageDays}`);
          this.analytics = analytics;
          const s = analytics.summary || {};
          const budgets = (analytics.keyBudgets || [])
            .slice(0, 6)
            .map(
              (b) =>
                `• ${b.keyName}: ${(b.totalTokens || 0).toLocaleString('en-US')} توکن | هزینه: $${Number(b.totalCostUsd || 0).toFixed(4)}${b.budgetAlert ? ' (هشدار بودجه!)' : ''}`
            );
          const lines = [
            `گزارش مصرف (${this.usageDays} روز اخیر):`,
            `• کل درخواست‌ها: ${(s.totalRequests || 0).toLocaleString('en-US')} (نرخ موفقیت: ${s.successRate ?? 100}%)`,
            `• میانگین تأخیر: ${s.avgLatencyMs || 0}ms | کل توکن: ${(s.totalTokens || 0).toLocaleString('en-US')}`,
            `• هزینه تخمینی کل: $${Number(s.totalCostUsd || 0).toFixed(4)}`,
            budgets.length ? '\nوضعیت کلیدهای مجازی:\n' + budgets.join('\n') : '',
          ]
            .filter(Boolean)
            .join('\n');
          this.assistantChat.push({ role: 'assistant', content: lines, expanded: false });
        } catch (err) {
          this.assistantChat.push({ role: 'assistant', content: `خطا در دریافت گزارش: ${err.message}`, expanded: false });
        } finally {
          this.busy.assistant = false;
          this.persistChatSessions();
          this.scrollChatToBottom();
        }
        return;
      }

      if (kind === 'diagnostics') {
        this.updateActiveSessionTitle('خطایابی و سلامت سیستم');
        this.assistantChat.push({ role: 'user', content: 'خطاها، مدارشکن‌ها و سلامت سیستم را بررسی کن', expanded: false });
        const errorProvs = this.providers.filter((p) => p.lastStatus === 'error');
        const openCircuits = this.circuits.filter((c) => c.state !== 'closed');
        const recentErrors = this.aiTraces.filter((tr) => !tr.ok).slice(0, 3);
        const lines = [
          `وضعیت کلی سیستم (${this.serverHealthy ? 'سالم' : 'ناپایدار'}):`,
          `• سرویس‌دهنده‌ها: ${this.providers.length} مورد (${errorProvs.length ? `خطا در ${errorProvs.map((p) => p.name).join('، ')}` : 'همه آنلاین'})`,
          `• مدارشکن‌ها: ${openCircuits.length ? `مدار باز در ${openCircuits.map((c) => c.providerName).join('، ')}` : 'همه بسته و عادی'}`,
          `• مدل دستیار فعال: ${this.effectiveAssistantModel || 'تنظیم نشده'}`,
          recentErrors.length
            ? '\nآخرین خطاهای ثبت‌شده:\n' + recentErrors.map((e) => `• [${e.provider}/${e.model}] ${e.error || 'ERR ' + e.status}`).join('\n')
            : '\nخطای اخیری در ترافیک AI ثبت نشده است.',
        ];
        this.assistantChat.push({
          role: 'assistant',
          content: lines.join('\n'),
          failedProviderId: errorProvs[0]?.id || '',
          needsReauth: errorProvs.some((p) => /401|key|auth|user not found/i.test(String(p.lastError || ''))),
          expanded: false,
        });
        this.persistChatSessions();
        this.scrollChatToBottom();
      }
    },

    // --- Config Assistant ---
    scrollChatToBottom() {
      this.$nextTick(() => {
        const el = this.$refs.chatLog;
        if (el) el.scrollTop = el.scrollHeight;
      });
    },

    onChatEnter(e) {
      if (!e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!this.busy.assistant && this.assistantInput.trim()) {
          this.sendAssistantMessage();
        }
      }
    },

    async sendAssistantMessage() {
      if (this.busy.assistant) return;
      const text = this.assistantInput.trim();
      if (!text) return;
      if (!this.isAdmin) {
        this.toast('فقط کاربران با نقش admin می‌توانند دستیار را اجرا کنند.', 'warning');
        return;
      }
      const { text: displaySafeText, redactedCount } = this.redactSensitiveText(text);
      this.assistantChat.push({
        role: 'user',
        content: displaySafeText,
        hadSecretRedacted: redactedCount > 0,
        expanded: false,
      });
      if (this.activeChatSession()?.title === 'گفتگوی جدید') {
        this.updateActiveSessionTitle(this.deriveLocalSessionTitle(text));
      }
      const historyPayload = this.assistantChat.slice(-7, -1).map((m) => ({
        role: m.role,
        content: m.content,
      }));
      this.assistantInput = '';
      this.busy.assistant = true;
      this.persistChatSessions();
      this.scrollChatToBottom();

      try {
        const res = await this.apiFetch('/api/chatconfig', {
          method: 'POST',
          body: JSON.stringify({ message: text, history: historyPayload }),
        });
        if (res.sessionTitle) {
          this.updateActiveSessionTitle(res.sessionTitle);
        }
        if (Array.isArray(res.traces)) {
          for (const tr of res.traces) this.pushAiTrace(tr);
        }
        if (res.isInputRequest && res.inputRequest) {
          const ir = res.inputRequest;
          const existing = ir.existingProvider || null;
          const defaultMode = existing && existing.lastStatus !== 'error' ? 'use_existing' : 'new_key_agent';
          const msgIdx = this.assistantChat.length;
          this.assistantChat.push({
            role: 'assistant',
            content: this.redactSensitiveText(res.message || 'اطلاعات سرویس‌دهنده و کلید دریافت شد. پنجره تکمیل اطلاعات باز شد:').text,
            expanded: false,
            inputRequest: ir,
            inputForm: {
              mode: defaultMode,
              existingProviderId: existing?.id || '',
              preset: ir.preset || 'custom',
              providerName: ir.providerName || 'custom',
              baseUrl: ir.baseUrl || '',
              apiKey: '',
              showApiKey: false,
              keyName: ir.keyName || 'agent-key',
              targetModel: ir.targetModel || '',
              authType: existing?.authType || 'auto',
              siteUrl: existing?.siteUrl || '',
              appTitle: existing?.appTitle || '',
              organization: existing?.organization || '',
              maxCost: 0,
              rpm: 60,
              showAdvanced: false,
              busy: false,
              completed: false,
              error: '',
              successMsg: '',
            },
          });
          this.openSmartSetupModal(ir, msgIdx);
        } else if (res.isReply) {
          this.assistantChat.push({
            role: 'assistant',
            content: this.redactSensitiveText(res.message || 'در خدمت شما هستم.').text,
            expanded: false,
          });
          if (Array.isArray(res.testReports) && res.testReports.length > 0) {
            for (const rep of res.testReports) {
              this.postProviderTestToChat({ testReport: rep, contextLabel: 'نتیجه تست سرویس‌دهنده' });
            }
          }
        } else {
          this.assistantResult = res;
          const replySummary = res.ok
            ? res.proposal?.explanation_fa || 'پیشنهاد آماده شد و قابل اعمال است.'
            : res.message || 'پیشنهاد با خطای اعتبارسنجی مواجه شد.';
          this.assistantChat.push({
            role: 'assistant',
            content: this.redactSensitiveText(replySummary).text,
            expanded: false,
            proposal: res.proposal || null,
            ok: Boolean(res.ok),
            repaired: Boolean(res.repaired),
            errors: res.errors || [],
            warnings: res.warnings || [],
            needsReauth: Boolean(res.needsReauth),
            rateLimited: Boolean(res.rateLimited),
            alternativeModels: res.alternativeModels || [],
            retryPrompt: text,
            failedProviderId: res.failedProviderId || '',
            failedProviderName: res.failedProviderName || '',
            applied: false,
          });
        }
      } catch (err) {
        this.assistantChat.push({ role: 'assistant', content: err.message, expanded: false });
        this.toast(err.message, 'error');
      } finally {
        this.busy.assistant = false;
        this.persistChatSessions();
        this.scrollChatToBottom();
      }
    },

    selectChatInputOption(idx, optId) {
      const msg = this.assistantChat[idx];
      if (!msg?.inputForm || msg.inputForm.completed || msg.inputForm.busy) return;
      msg.inputForm.mode = optId;
      msg.inputForm.error = '';
    },

    async submitChatInputForm(idx) {
      const msg = this.assistantChat[idx];
      if (!msg?.inputForm || msg.inputForm.busy || msg.inputForm.completed) return;
      const f = msg.inputForm;
      f.error = '';
      if (
        f.mode !== 'use_existing' &&
        !String(f.apiKey || '').trim() &&
        f.authType !== 'none' &&
        f.preset !== 'ollama' &&
        f.preset !== 'lmstudio'
      ) {
        f.error = 'لطفاً کلید API معتبر خود را وارد کنید.';
        return;
      }
      f.busy = true;
      try {
        const res = await this.apiFetch('/api/chatconfig/complete-input', {
          method: 'POST',
          body: JSON.stringify({
            mode: f.mode,
            existingProviderId: f.existingProviderId,
            preset: f.preset,
            providerName: f.providerName,
            baseUrl: f.baseUrl,
            apiKey: f.apiKey,
            keyName: f.keyName,
            targetModel: f.targetModel,
            authType: f.authType,
            siteUrl: f.siteUrl,
            appTitle: f.appTitle,
            organization: f.organization,
            maxCost: Number(f.maxCost) || 0,
            rpm: Number(f.rpm) || 60,
          }),
        });
        f.completed = true;
        f.apiKey = '';
        f.successMsg = res.message || 'تنظیمات با موفقیت اعمال شد.';
        this.assistantChat.push({
          role: 'assistant',
          content: res.message || 'تنظیمات با موفقیت انجام شد.',
          createdToken: res.createdKey?.token || '',
          testReport: res.testReport || null,
          expanded: false,
        });
        await this.loadState();
        this.persistChatSessions();
        this.toast(res.createdKey ? 'سرویس متصل، تست شد و کلید مجازی ساخته شد' : 'سرویس با موفقیت ذخیره و تست شد');
        this.scrollChatToBottom();
      } catch (err) {
        f.error = err?.message || 'خطا در ثبت اطلاعات و تست اتصال.';
        this.toast(f.error, 'error');
      } finally {
        f.busy = false;
      }
    },

    async switchModelAndRetry(modelFullId, retryText) {
      if (!modelFullId || !this.isAdmin || this.busy.assistant) return;
      this.busy.saveAssistantModel = true;
      try {
        await this.apiFetch('/api/settings', {
          method: 'POST',
          body: JSON.stringify({ assistantModel: modelFullId }),
        });
        this.settingsForm.assistantModel = modelFullId;
        await this.loadState();
        this.toast(`مدل دستیار به ${modelFullId} تغییر یافت`);
        if (retryText && String(retryText).trim()) {
          this.assistantInput = retryText;
          await this.sendAssistantMessage();
        }
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.saveAssistantModel = false;
      }
    },

    maskedProposalJson(proposal) {
      if (!proposal) return '';
      const clone = JSON.parse(JSON.stringify(proposal));
      const maskVal = (k) => (k ? String(k).slice(0, 4) + '...••••' : '');
      if (clone.payload?.apiKey) clone.payload.apiKey = maskVal(clone.payload.apiKey);
      if (clone.payload?.provider?.apiKey) clone.payload.provider.apiKey = maskVal(clone.payload.provider.apiKey);
      return JSON.stringify(clone, null, 2);
    },

    async applyMessageProposal(idx) {
      const msg = this.assistantChat[idx];
      if (!msg?.proposal || msg.applied) return;
      this.busy['applyMsg_' + idx] = true;
      try {
        const res = await this.apiFetch('/api/chatconfig/apply', {
          method: 'POST',
          body: JSON.stringify({ proposal: msg.proposal }),
        });
        msg.applied = true;
        if (res.testReport) {
          this.postProviderTestToChat({
            provider: res.provider || null,
            testReport: res.testReport,
            contextLabel: 'تست خودکار سرویس پس از اعمال',
          });
        }
        if (res.createdKey?.token) {
          this.assistantChat.push({
            role: 'assistant',
            content: `تغییر اعمال شد و کلید مجازی «${res.createdKey.name}» آماده استفاده است:`,
            createdToken: res.createdKey.token,
            expanded: false,
          });
        }
        this.assistantResult = null;
        await this.loadState();
        this.persistChatSessions();
        this.toast('پیشنهاد با موفقیت اعمال و ذخیره شد');
        this.scrollChatToBottom();
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy['applyMsg_' + idx] = false;
      }
    },

    // --- Monitor SSE ---
    connectSse() {
      if (this._sseSource) {
        this._sseSource.close();
      }
      try {
        const src = new EventSource('/api/monitor/stream');
        this._sseSource = src;
        src.onopen = () => {
          this.sseConnected = true;
        };
        src.addEventListener('ai_trace', (e) => {
          try {
            const tr = JSON.parse(e.data);
            this.pushAiTrace(tr);
          } catch {
            // ignore malformed trace
          }
        });
        src.onmessage = (e) => {
          try {
            const evt = JSON.parse(e.data);
            this.events.unshift(evt);
            if (this.events.length > 300) {
              this.events.pop();
            }
            if (evt.type && evt.type.startsWith('circuit_')) {
              this.refreshMonitor();
            }
          } catch {
            // ignore heartbeat
          }
        };
        src.onerror = () => {
          this.sseConnected = false;
        };
      } catch {
        this.sseConnected = false;
      }
    },

    async refreshMonitor() {
      try {
        const res = await this.apiFetch('/api/monitor/recent');
        this.events = res.events || [];
        this.circuits = res.circuits || [];
      } catch {
        // ignore transient refresh failure
      }
    },

    // --- Usage & Charts ---
    async setUsageDays(d) {
      this.usageDays = d;
      await this.loadUsage();
    },

    async loadUsage() {
      try {
        this.analytics = await this.apiFetch(`/api/usage?days=${this.usageDays}`);
        this.$nextTick(() => this.renderCharts());
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    // The hosts panel needs analytics for its per-host statistics, without
    // touching the chart canvases of the usage tab.
    async loadHostStats() {
      try {
        this.analytics = await this.apiFetch(`/api/usage?days=${this.usageDays || 30}`);
      } catch {
        /* the panel simply shows no statistics */
      }
    },

    sortBreakdown(col) {
      if (col) {
        if (this.sortCol === col) {
          this.sortAsc = !this.sortAsc;
        } else {
          this.sortCol = col;
          this.sortAsc = false;
        }
      }
    },

    sortedBreakdown() {
      const list = [...(this.analytics?.breakdown || [])];
      const col = this.sortCol;
      const dir = this.sortAsc ? 1 : -1;
      return list.sort((a, b) => {
        const va = a[col];
        const vb = b[col];
        if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
        return String(va || '').localeCompare(String(vb || '')) * dir;
      });
    },

    renderCharts() {
      if (typeof window.Chart !== 'function' || !this.analytics) return;

      const Chart = window.Chart;
      const baseText = '#8b93ab';
      const gridColor = 'rgba(27, 33, 49, 0.75)';
      const series = this.analytics.trendSeries || [];
      const models = (this.analytics.modelShare || []).slice(0, 6);
      const donutPalette = ['#2dd4bf', '#7c5cff', '#ec4899', '#f59e0b', '#3b82f6', '#22c55e'];

      // Dashboard Tab Charts
      if (this.activeTab === 'dashboard') {
        const dTrendEl = this.$refs.dashTrendChart;
        if (dTrendEl) {
          if (this._charts.dashTrend) this._charts.dashTrend.destroy();
          const ctx = dTrendEl.getContext('2d');
          const grad = ctx.createLinearGradient(0, 0, 0, 220);
          grad.addColorStop(0, 'rgba(45, 212, 191, 0.30)');
          grad.addColorStop(1, 'rgba(45, 212, 191, 0.01)');

          this._charts.dashTrend = new Chart(ctx, {
            type: 'line',
            data: {
              labels: series.map((s) => s.label),
              datasets: [
                {
                  label: 'درخواست‌ها',
                  data: series.map((s) => s.requests),
                  borderColor: '#2dd4bf',
                  backgroundColor: grad,
                  borderWidth: 2,
                  pointRadius: 2,
                  pointHoverRadius: 4,
                  tension: 0.36,
                  fill: true,
                },
                {
                  label: 'هزینه تخمینی ($)',
                  data: series.map((s) => s.costUsd),
                  borderColor: '#7c5cff',
                  borderDash: [4, 4],
                  borderWidth: 1.5,
                  pointRadius: 0,
                  backgroundColor: 'transparent',
                  tension: 0.36,
                  yAxisID: 'yCost',
                },
              ],
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { labels: { color: '#cbd5e1', boxWidth: 10, font: { size: 11 } } } },
              scales: {
                x: { ticks: { color: baseText, maxTicksLimit: 8 }, grid: { color: gridColor } },
                y: { beginAtZero: true, ticks: { color: baseText }, grid: { color: gridColor } },
                yCost: { position: 'right', beginAtZero: true, ticks: { color: baseText }, grid: { drawOnChartArea: false } },
              },
            },
          });
        }

        const dDonutEl = this.$refs.dashDonutChart;
        if (dDonutEl) {
          if (this._charts.dashDonut) this._charts.dashDonut.destroy();
          this._charts.dashDonut = new Chart(dDonutEl.getContext('2d'), {
            type: 'doughnut',
            data: {
              labels: models.length ? models.map((m) => m.model) : ['بدون ترافیک'],
              datasets: [
                {
                  data: models.length ? models.map((m) => m.requests) : [1],
                  backgroundColor: models.length ? donutPalette : ['#1b2131'],
                  borderWidth: 0,
                  cutout: '72%',
                },
              ],
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { display: false } },
            },
          });
        }

        const dLatEl = this.$refs.dashLatencyChart;
        if (dLatEl) {
          if (this._charts.dashLatency) this._charts.dashLatency.destroy();
          const buckets = this.analytics.latencyBuckets || [];
          this._charts.dashLatency = new Chart(dLatEl.getContext('2d'), {
            type: 'bar',
            data: {
              labels: buckets.map((b) => b.label),
              datasets: [
                {
                  label: 'موفق',
                  data: buckets.map((b) => Math.max(0, b.count - b.errors)),
                  backgroundColor: '#2dd4bf',
                  borderRadius: 4,
                  barPercentage: 0.65,
                },
                {
                  label: 'خطا',
                  data: buckets.map((b) => b.errors),
                  backgroundColor: '#ec4899',
                  borderRadius: 4,
                  barPercentage: 0.65,
                },
              ],
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { labels: { color: '#cbd5e1', boxWidth: 10, font: { size: 11 } } } },
              scales: {
                x: { ticks: { color: baseText }, grid: { display: false } },
                y: { beginAtZero: true, ticks: { color: baseText, precision: 0 }, grid: { color: gridColor } },
              },
            },
          });
        }
      }

      // Usage Tab Charts
      if (this.activeTab === 'usage') {
        const trendEl = this.$refs.trendChart;
        if (trendEl) {
          if (this._charts.trend) this._charts.trend.destroy();
          this._charts.trend = new Chart(trendEl.getContext('2d'), {
            type: 'line',
            data: {
              labels: series.map((s) => s.label),
              datasets: [
                {
                  label: 'هزینه ($)',
                  data: series.map((s) => s.costUsd),
                  borderColor: '#7c5cff',
                  backgroundColor: 'rgba(124, 92, 255, 0.14)',
                  tension: 0.35,
                  fill: true,
                  yAxisID: 'yCost',
                },
                {
                  label: 'توکن',
                  data: series.map((s) => s.tokens),
                  borderColor: '#2dd4bf',
                  backgroundColor: 'transparent',
                  tension: 0.35,
                  yAxisID: 'yTok',
                },
              ],
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { labels: { color: '#e8eaf0' } } },
              scales: {
                x: { ticks: { color: baseText }, grid: { color: gridColor } },
                yCost: { position: 'left', ticks: { color: baseText }, grid: { color: gridColor } },
                yTok: { position: 'right', ticks: { color: baseText }, grid: { drawOnChartArea: false } },
              },
            },
          });
        }

        const modelEl = this.$refs.modelChart;
        if (modelEl) {
          if (this._charts.model) this._charts.model.destroy();
          this._charts.model = new Chart(modelEl.getContext('2d'), {
            type: 'doughnut',
            data: {
              labels: models.length ? models.map((m) => m.fullId) : ['بدون داده'],
              datasets: [
                {
                  data: models.length ? models.map((m) => m.requests) : [1],
                  backgroundColor: models.length ? donutPalette : ['#242838'],
                  borderWidth: 0,
                },
              ],
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { position: 'bottom', labels: { color: '#e8eaf0', boxWidth: 12 } } },
            },
          });
        }

        const provEl = this.$refs.providerChart;
        if (provEl) {
          if (this._charts.provider) this._charts.provider.destroy();
          const provs = this.analytics.providerComparison || [];
          this._charts.provider = new Chart(provEl.getContext('2d'), {
            type: 'bar',
            data: {
              labels: provs.map((p) => p.provider),
              datasets: [
                {
                  label: 'میانگین تأخیر (ms)',
                  data: provs.map((p) => p.avgLatencyMs),
                  backgroundColor: 'rgba(124, 92, 255, 0.78)',
                  borderRadius: 4,
                },
                {
                  label: 'نرخ شکست (%)',
                  data: provs.map((p) => p.failureRate),
                  backgroundColor: 'rgba(239, 68, 68, 0.78)',
                  borderRadius: 4,
                },
              ],
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { labels: { color: '#e8eaf0' } } },
              scales: {
                x: { ticks: { color: baseText }, grid: { color: gridColor } },
                y: { ticks: { color: baseText }, grid: { color: gridColor } },
              },
            },
          });
        }
      }
    },

    // --- Snippets ---
    async loadSnippets() {
      try {
        const q = this.snippetKeyId ? `?keyId=${encodeURIComponent(this.snippetKeyId)}` : '';
        const res = await this.apiFetch('/api/snippets' + q);
        this.snippets = res.snippets || {};
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    // --- Playground (محیط آزمایش) ---
    playgroundLevels() {
      return [
        { value: 'key', label: 'کلید مجازی (مسیر واقعی مشتری)', hint: 'درخواست دقیقاً مثل مشتری با Authorization: Bearer sk-lr-... به /v1/chat/completions می‌رود؛ احراز هویت، بودجه و استراتژی کلید همزمان تست می‌شود.' },
        { value: 'strategy', label: 'استراتژی (سطح ۲)', hint: 'استراتژی انتخابی (با زمان‌بندی و زنجیرهٔ جایگزین) روی کلید آزمایش بارگذاری می‌شود.' },
        { value: 'model', label: 'مدل منتخب (سطح ۳)', hint: 'همان مدل با میزبان‌ها و کلیدهای تعریف‌شده در رکورد مدل اجباری می‌شود.' },
        { value: 'provider', label: 'Provider (سطح ۱)', hint: 'فقط سرویس‌دهندهٔ انتخابی در استخر قرار می‌گیرد؛ مدل را می‌توانید مشخص کنید.' },
        { value: 'host', label: 'خدمات‌دهندهٔ بالادست (Host)', hint: 'میزبان انتخابی به‌صورت «only» پین می‌شود تا همان دیتاسنتر پاسخ دهد.' },
      ];
    },

    playgroundLevelInfo() {
      return this.playgroundLevels().find((l) => l.value === this.playground.level) || this.playgroundLevels()[0];
    },

    playgroundTargets() {
      const lv = this.playground.level;
      if (lv === 'strategy') {
        return (this.strategies || []).map((s) => ({
          value: s.id,
          label: `${s.name} (${s.strategy?.type || '-'})${s.enabled === false ? ' — غیرفعال' : ''}`,
        }));
      }
      if (lv === 'model') {
        return (this.curatedModels || []).map((m) => ({
          value: m.id,
          label: `${m.modelId || m.id}${m.isFree ? ' — رایگان' : ''}`,
        }));
      }
      if (lv === 'provider') {
        return (this.providers || []).map((p) => ({
          value: p.id,
          label: `${p.name}${p.enabled === false ? ' — غیرفعال' : ''} (${(p.models || []).length} مدل)`,
        }));
      }
      if (lv === 'host') {
        return (this.staticHosts || []).map((h) => ({
          value: h.id,
          label: `${h.name}${h.blocked ? ' — مسدود' : ''}${this.hostHasFreeVariant(h) ? ' — رایگان' : ''}`,
        }));
      }
      return (this.keys || []).map((k) => ({
        value: k.id,
        label: `${k.name} (${k.strategy?.type || '-'})${k.enabled === false ? ' — غیرفعال' : ''}`,
      }));
    },

    playgroundTargetLabel() {
      const found = this.playgroundTargets().find((t) => t.value === this.playground.targetId);
      return found ? found.label : '';
    },

    // The model of a model-level probe is fixed by the record itself.
    playgroundModelLocked() {
      return this.playground.level === 'model';
    },

    // Client-side streaming only exists on the real /v1 path.
    playgroundSupportsStream() {
      return this.playground.level === 'key';
    },

    playgroundCanSend() {
      const pg = this.playground;
      if (pg.busy) return false;
      if (!String(pg.prompt || '').trim()) return false;
      return Boolean(pg.level === 'key' ? pg.keyId : pg.targetId);
    },

    playgroundBlockReason() {
      const pg = this.playground;
      if (pg.level === 'key' && (this.keys || []).length === 0) return 'هنوز هیچ کلید مجازی ندارید؛ با دکمهٔ پایین یک کلید آزمایشی بسازید.';
      if (pg.level === 'key' && !pg.keyId) return 'برای این سطح یک کلید مجازی انتخاب کنید.';
      if (pg.level !== 'key' && !pg.targetId) return 'هدف این سطح را انتخاب کنید.';
      if (!String(pg.prompt || '').trim()) return 'متن پیام کاربر را بنویسید.';
      return '';
    },

    setPlaygroundLevel(level) {
      this.playground.level = level;
      const targets = this.playgroundTargets();
      if (!targets.some((t) => t.value === this.playground.targetId)) {
        this.playground.targetId = targets[0]?.value || '';
      }
      if (level === 'key') this.playground.keyId = this.playground.targetId || this.playground.keyId;
      this.playground.error = '';
    },

    // Every entity gets an "آزمایش" action that lands here pre-selected.
    openPlaygroundFor(level, id, extra = {}) {
      const pg = this.playground;
      pg.level = level;
      pg.targetId = id || '';
      if (level === 'key') pg.keyId = id || pg.keyId;
      if (extra.model !== undefined) pg.model = extra.model;
      if (extra.system !== undefined) pg.system = extra.system;
      pg.output = '';
      pg.meta = '';
      pg.error = '';
      pg.via = '';
      this.switchTab('playground');
      const targets = this.playgroundTargets();
      if (pg.targetId && !targets.some((t) => t.value === pg.targetId)) {
        this.toast('هدف انتخابی در فهرست نیست؛ ابتدا وضعیت را بروزرسانی کنید.', 'warning');
      }
      this.$nextTick(() => {
        const el = document.getElementById('pg-prompt');
        if (el) el.focus();
      });
    },

    async createPlaygroundTestKey() {
      try {
        const res = await this.apiFetch('/api/keys', {
          method: 'POST',
          body: JSON.stringify({
            name: 'کلید آزمایشی Playground',
            strategy: { type: 'cheapest', models: [], rpm: 30, max_cost: 1 },
          }),
        });
        await this.loadState();
        if (res.key?.id) {
          this.playground.level = 'key';
          this.playground.keyId = res.key.id;
          this.playground.targetId = res.key.id;
          this.generatedKey = {
            open: true,
            token: res.key.token || '',
            name: res.key.name || 'کلید آزمایشی Playground',
            hint: 'برای تست در محیط آزمایش ساخته شد',
          };
        }
        this.toast('کلید آزمایشی ساخته و در محیط آزمایش انتخاب شد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    playgroundModels() {
      const out = [];
      for (const p of this.providers || []) {
        if (p.enabled === false) continue;
        for (const m of p.models || []) {
          out.push({ fullId: `${p.name}/${m.id}`, isFree: Boolean(m.isFree) });
        }
      }
      for (const rec of this.curatedModels || []) {
        const fullId = rec.modelId;
        if (fullId && !out.some((o) => o.fullId === fullId)) {
          out.push({ fullId, isFree: Boolean(rec.isFree) });
        }
      }
      return out.slice(0, 800);
    },

    buildPlaygroundMessages() {
      const pg = this.playground;
      const messages = [];
      if (String(pg.system || '').trim()) messages.push({ role: 'system', content: String(pg.system).trim() });
      messages.push({ role: 'user', content: String(pg.prompt || '').trim() });
      return messages;
    },

    async playgroundSend() {
      const pg = this.playground;
      if (!String(pg.prompt || '').trim()) {
        this.toast('متن پیام را بنویسید.', 'warning');
        return;
      }
      if (pg.level === 'key') return this.playgroundSendViaClient();
      return this.playgroundSendViaProbe();
    },

    async playgroundSendViaClient() {
      const pg = this.playground;
      const key = (this.keys || []).find((k) => k.id === pg.keyId);
      if (!key) {
        this.toast('کلید مجازی انتخابی یافت نشد.', 'warning');
        return;
      }
      if (!key.token || String(key.token).includes('•')) {
        this.toast('توکن کلید مجازی در دسترس نیست (نقش شما آن را نمایش نمی‌دهد).', 'warning');
        return;
      }
      if (key.enabled === false) {
        this.toast('این کلید مجازی غیرفعال است.', 'warning');
        return;
      }
      const body = {
        model: String(pg.model || '').trim() || 'auto',
        messages: this.buildPlaygroundMessages(),
        stream: Boolean(pg.stream) && this.playgroundSupportsStream(),
      };
      const maxTokens = Number(pg.maxTokens);
      if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = Math.min(8192, Math.floor(maxTokens));
      const temperature = Number(pg.temperature);
      if (Number.isFinite(temperature)) body.temperature = temperature;

      pg.busy = true;
      pg.error = '';
      pg.output = '';
      pg.meta = '';
      pg.via = `/v1/chat/completions · ${key.name}`;
      try {
        const res = await fetch('/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.token}` },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          let msg = `HTTP ${res.status}`;
          try {
            const errData = await res.json();
            msg = errData?.error?.message || msg;
          } catch {}
          throw new Error(msg);
        }
        if (body.stream && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let finished = false;
          while (!finished) {
            const { value, done } = await reader.read();
            finished = done;
            if (value) buffer += decoder.decode(value, { stream: !done });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              const payload = trimmed.slice(5).trim();
              if (!payload || payload === '[DONE]') continue;
              try {
                const chunk = JSON.parse(payload);
                const delta = chunk?.choices?.[0]?.delta?.content ?? chunk?.choices?.[0]?.text ?? '';
                if (delta) pg.output += delta;
                const hdrProvider = chunk?.provider || chunk?.choices?.[0]?.provider || '';
                if (hdrProvider || chunk?.model) {
                  pg.meta = `${hdrProvider}${chunk?.model ? ' · ' + chunk.model : ''}`.trim();
                }
              } catch {}
            }
          }
        } else {
          const data = await res.json();
          pg.output = data?.choices?.[0]?.message?.content ?? JSON.stringify(data, null, 2);
          const metaBits = [];
          const provider = res.headers.get('X-LiteRoute-Provider');
          const api = res.headers.get('X-LiteRoute-Api');
          const model = res.headers.get('X-LiteRoute-Model');
          const latency = res.headers.get('X-LiteRoute-Latency-Ms');
          const attempts = res.headers.get('X-LiteRoute-Attempts');
          const strategy = res.headers.get('x-literoute-strategy');
          if (provider) metaBits.push(provider);
          if (api && api !== 'primary') metaBits.push(api);
          if (model) metaBits.push(model);
          if (latency) metaBits.push(`${latency}ms`);
          if (attempts && attempts !== '1') metaBits.push(`${attempts} تلاش`);
          if (strategy) metaBits.push(strategy);
          pg.meta = metaBits.join(' · ');
        }
      } catch (err) {
        pg.error = err.message || 'خطا در ارسال درخواست.';
      } finally {
        pg.busy = false;
        this.refreshMonitor?.();
      }
    },

    async playgroundSendViaProbe() {
      const pg = this.playground;
      if (!pg.targetId) {
        this.toast('هدف سطح انتخابی را مشخص کنید.', 'warning');
        return;
      }
      pg.busy = true;
      pg.error = '';
      pg.output = '';
      pg.meta = '';
      pg.via = `${this.playgroundLevelInfo().label} · ${this.playgroundTargetLabel()}`;
      try {
        const res = await this.apiFetch('/api/playground/run', {
          method: 'POST',
          body: JSON.stringify({
            level: pg.level,
            targetId: pg.targetId,
            keyId: pg.keyId || '',
            model: String(pg.model || '').trim(),
            messages: this.buildPlaygroundMessages(),
            maxTokens: Number(pg.maxTokens) || 0,
            temperature: Number(pg.temperature),
          }),
        });
        pg.output = res.reply || '';
        const bits = [];
        if (res.meta?.provider) bits.push(res.meta.provider);
        if (res.meta?.apiId && res.meta.apiId !== 'primary') bits.push(res.meta.apiId);
        if (res.meta?.model) bits.push(res.meta.model);
        if (res.meta?.latencyMs) bits.push(`${res.meta.latencyMs}ms`);
        if ((res.meta?.attempts || 1) > 1) bits.push(`${res.meta.attempts} تلاش`);
        if (res.strategyName) bits.push(`استراتژی: ${res.strategyName}`);
        if (res.fallbackFrom) bits.push('از جایگزین');
        pg.meta = bits.join(' · ');
        if (!pg.output) pg.output = JSON.stringify(res.meta || {}, null, 2);
      } catch (err) {
        pg.error = err.message || 'آزمایش ناموفق بود.';
      } finally {
        pg.busy = false;
        this.refreshMonitor?.();
      }
    },

    playgroundClear() {
      this.playground.output = '';
      this.playground.meta = '';
      this.playground.error = '';
    },

    // --- Settings & Users ---
    async changeAssistantModel() {
      this.busy.saveAssistantModel = true;
      try {
        await this.apiFetch('/api/settings', {
          method: 'POST',
          body: JSON.stringify({
            assistantModel: this.settingsForm.assistantModel,
          }),
        });
        await this.loadState();
        this.toast('مدل پایه دستیار تغییر کرد');
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.saveAssistantModel = false;
      }
    },

    settingsSchemaMap() {
      return {
        'proxy.retry.enabled': {
          cat: 'retry',
          path: 'retryPolicy.enabled',
          type: 'boolean',
          title: 'فعال‌سازی تلاش مجدد خودکار (Upper-Layer Retry)',
          desc: 'در صورت شکست موقت شبکه، تایم‌اوت یا خطای ۵xx، درخواست پیش از شکست یا تغییر مسیر به‌صورت خودکار تکرار می‌شود.',
          tags: 'retry network stability تلاش مجدد شبکه پایداری',
        },
        'proxy.retry.maxRetries': {
          cat: 'retry',
          path: 'retryPolicy.maxRetries',
          type: 'number',
          title: 'حداکثر تعداد تلاش مجدد',
          desc: 'تعداد تکرار مجاز پس از خطای اولیه برای هر درخواست روی لایه بالاتر (۰ تا ۱۰ بار).',
          tags: 'max retries attempts تکرار دفعات',
        },
        'proxy.retry.initialDelayMs': {
          cat: 'retry',
          path: 'retryPolicy.initialDelayMs',
          type: 'number',
          title: 'تأخیر اولیه بین تلاش‌ها (ms)',
          desc: 'مدت انتظار پایه پیش از اولین تلاش مجدد به میلی‌ثانیه (۵۰ تا ۳۰۰۰۰).',
          tags: 'delay ms backoff wait تأخیر انتظار',
        },
        'proxy.retry.maxDelayMs': {
          cat: 'retry',
          path: 'retryPolicy.maxDelayMs',
          type: 'number',
          title: 'سقف تأخیر بازگشتی (ms)',
          desc: 'حداکثر زمان انتظار میان تلاش‌های متوالی هنگام افزایش نمایی.',
          tags: 'max delay cap سقف تاخیر',
        },
        'proxy.retry.backoffMultiplier': {
          cat: 'retry',
          path: 'retryPolicy.backoffMultiplier',
          type: 'number',
          title: 'ضریب افزایش نمایی (Backoff Multiplier)',
          desc: 'مقدار ضرب‌کننده تأخیر در هر تلاش ناموفق متوالی (مثلاً ۲ یعنی ۳۵۰ms ← ۷۰۰ms).',
          tags: 'backoff exponential ضریب نمایی',
        },
        'proxy.retry.jitter': {
          cat: 'retry',
          path: 'retryPolicy.jitter',
          type: 'boolean',
          title: 'نوسان تصادفی زمان انتظار (Jitter ±20%)',
          desc: 'جلوگیری از ارسال هم‌زمان درخواست‌های مجدد هنگام اختلال دسته‌ای شبکه.',
          tags: 'jitter random thundering herd تصادفی',
        },
        'proxy.retry.requestTimeoutMs': {
          cat: 'retry',
          path: 'retryPolicy.requestTimeoutMs',
          type: 'number',
          title: 'مهلت زمانی درخواست‌های پراکسی (ms)',
          desc: 'حداکثر زمان انتظار لایه پراکسی برای پاسخ هر مدل (۲۰۰۰ تا ۱۸۰۰۰۰ میلی‌ثانیه).',
          tags: 'timeout request proxy تایم اوت مهلت',
        },
        'proxy.retry.assistantTimeoutMs': {
          cat: 'retry',
          path: 'retryPolicy.assistantTimeoutMs',
          type: 'number',
          title: 'مهلت زمانی دستیار هوشمند (ms)',
          desc: 'حداکثر زمان انتظار هر تلاش دستیار چت برای دریافت پاسخ JSON.',
          tags: 'assistant timeout chat دستیار تایم اوت',
        },
        'proxy.retry.retryBeforeFallback': {
          cat: 'retry',
          path: 'retryPolicy.retryBeforeFallback',
          type: 'boolean',
          title: 'تلاش مجدد روی مدل فعلی پیش از Fallback',
          desc: 'اگر فعال باشد، ابتدا مدل فعلی به تعداد maxRetries تکرار می‌شود؛ در غیر این صورت چرخش چنددوره‌ای بین مدل‌های جایگزین انجام می‌شود.',
          tags: 'fallback priority order اولویت جایگزین',
        },
        'proxy.retry.retryOnTimeout': {
          cat: 'retry',
          path: 'retryPolicy.retryOnTimeout',
          type: 'boolean',
          title: 'تلاش مجدد هنگام Timeout (408 / Abort)',
          desc: 'تکرار خودکار درخواست وقتی سرویس‌دهنده در مهلت مقرر پاسخ نمی‌دهد.',
          tags: 'timeout abort 408 تایم اوت',
        },
        'proxy.retry.retryOnNetworkError': {
          cat: 'retry',
          path: 'retryPolicy.retryOnNetworkError',
          type: 'boolean',
          title: 'تلاش مجدد هنگام خطاهای شبکه (TCP/TLS/DNS)',
          desc: 'بازیابی خودکار هنگام قطع ناگهانی سوکت یا اختلال لحظه‌ای شبکه.',
          tags: 'network socket connection error اتصال شبکه',
        },
        'proxy.retry.retryOn5xx': {
          cat: 'retry',
          path: 'retryPolicy.retryOn5xx',
          type: 'boolean',
          title: 'تلاش مجدد در خطاهای 5xx سرور مقصد',
          desc: 'تکرار درخواست برای خطاهای موقت سمت سرویس‌دهنده (500، 502، 503، 504).',
          tags: '500 502 503 504 server error خطای سرور',
        },
        'proxy.retry.retryOn429': {
          cat: 'retry',
          path: 'retryPolicy.retryOn429',
          type: 'boolean',
          title: 'تلاش مجدد در محدودیت نرخ (HTTP 429)',
          desc: 'صبر متناسب با Retry-After یا Backoff و تلاش مجدد هنگام Rate Limit.',
          tags: '429 rate limit retry-after محدودیت نرخ',
        },
        'proxy.retry.retryOnStreamError': {
          cat: 'retry',
          path: 'retryPolicy.retryOnStreamError',
          type: 'boolean',
          title: 'تلاش مجدد خطای استریم پیش از اولین بایت',
          desc: 'تکرار شفاف درخواست در حالت SSE اگر اتصال پیش از شروع خروجی قطع شود.',
          tags: 'stream sse first byte استریم',
        },
        'proxy.retry.retryAssistant': {
          cat: 'retry',
          path: 'retryPolicy.retryAssistant',
          type: 'boolean',
          title: 'فعال‌سازی تلاش مجدد در لایه دستیار AI',
          desc: 'استفاده از سیاست تلاش مجدد برای دستورات چت و تولید کانفیگ دستیار.',
          tags: 'assistant chat retry دستیار چت',
        },
        'circuitBreaker.failureThreshold': {
          cat: 'circuit',
          path: 'failureThreshold',
          type: 'number',
          title: 'آستانه شکست مدارشکن (Failure Threshold)',
          desc: 'تعداد خطاهای نهایی پیاپی (پس از اتمام تلاش‌های مجدد) برای باز شدن مدار Provider.',
          tags: 'circuit breaker failure threshold مدارشکن شکست',
        },
        'circuitBreaker.cooldownSeconds': {
          cat: 'circuit',
          path: 'cooldownSeconds',
          type: 'number',
          title: 'زمان خنک‌سازی مدارشکن (Cooldown Seconds)',
          desc: 'مدت انتظار به ثانیه پیش از ورود مدار به حالت نیمه‌باز و آزمایش مجدد.',
          tags: 'circuit breaker cooldown seconds خنک سازی مدارشکن',
        },
        'assistant.baseModel': {
          cat: 'assistant',
          path: 'assistantModel',
          type: 'string',
          title: 'مدل پایه دستیار پیکربندی',
          desc: 'مدل اصلی برای گفت‌وگو و تحلیل کانفیگ؛ مقدار خالی یعنی انتخاب خودکار اولین مدل رایگان سالم.',
          tags: 'assistant model ai دستیار مدل پایه',
        },
        'proxy.publicUrl': {
          cat: 'proxy',
          path: 'publicUrl',
          type: 'string',
          title: 'آدرس عمومی سرور (Public URL)',
          desc: 'آدرس مبنا برای تولید کدهای نمونه و ارسال در هدر HTTP-Referer.',
          tags: 'public url host endpoint آدرس عمومی',
        },
        'proxy.defaultBudgetAlertPct': {
          cat: 'proxy',
          path: 'defaultBudgetAlertPct',
          type: 'number',
          title: 'درصد پیش‌فرض هشدار بودجه (٪)',
          desc: 'درصد مصرف بودجه کلید مجازی که در آن هشدار سیستم ثبت می‌شود.',
          tags: 'budget alert percent بودجه هشدار',
        },
        'upstreamProxy.enabled': {
          cat: 'proxy',
          path: 'upstreamProxy.enabled',
          type: 'boolean',
          title: 'پروکسی خروجی برای درخواست‌های upstream (فعال‌سازی)',
          desc: 'همهٔ درخواست‌های خروجی به سرویس‌دهنده‌ها (تست کلید، دریافت مدل‌ها، چت و دستیار) از طریق پروکسی HTTP/HTTPS عبور می‌کند؛ مناسب وقتی دسترسی مستقیم به OpenRouter یا Anthropic وجود ندارد (خطای ۴۰۳/فیلترینگ).',
          tags: 'upstream proxy http https فیلترشکن تحریم پروکسی عبور شبکه',
        },
        'upstreamProxy.url': {
          cat: 'proxy',
          path: 'upstreamProxy.url',
          type: 'string',
          title: 'آدرس پروکسی خروجی (http://host:port)',
          desc: 'نمونه: http://127.0.0.1:7890 یا با احراز هویت http://user:pass@host:port. هر provider می‌تواند با گزینهٔ proxyMode این مقدار را بازنویسی (custom) یا دور بزند (direct).',
          tags: 'upstream proxy url آدرس پروکسی پورت احراز',
        },
        'rbac.usersManagement': {
          cat: 'users',
          path: null,
          type: 'panel',
          title: 'مدیریت کاربران و سطح دسترسی (RBAC)',
          desc: 'ساخت کاربر جدید با نقش admin یا viewer و مدیریت دسترسی‌های پنل.',
          tags: 'users rbac admin viewer password کاربران نقش دسترسی',
        },
      };
    },

    _readPath(obj, dotPath) {
      if (!obj || !dotPath) return undefined;
      return dotPath.split('.').reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : undefined), obj);
    },

    _writePath(obj, dotPath, value) {
      const parts = dotPath.split('.');
      let cur = obj;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = value;
    },

    isSettingModified(keyId) {
      const def = this.settingsSchemaMap()[keyId];
      if (!def || !def.path) return false;
      const cur = this._readPath(this.settingsForm, def.path);
      const base = this._readPath(this.defaultSettings, def.path);
      if (def.type === 'number') return Number(cur) !== Number(base);
      if (def.type === 'boolean') return Boolean(cur) !== Boolean(base);
      return String(cur ?? '') !== String(base ?? '');
    },

    modifiedSettingsCount() {
      const map = this.settingsSchemaMap();
      return Object.keys(map).filter((k) => this.isSettingModified(k)).length;
    },

    settingsMatches(keyId) {
      const map = this.settingsSchemaMap();
      const def = map[keyId];
      if (!def) return false;
      if (this.settingsCategory !== 'all' && def.cat !== this.settingsCategory) return false;
      if (this.settingsOnlyModified && !this.isSettingModified(keyId)) return false;
      const q = String(this.settingsSearch || '').trim().toLowerCase();
      if (!q) return true;
      const hay = `${keyId} ${def.title} ${def.desc} ${def.tags}`.toLowerCase();
      return q.split(/\s+/).every((tok) => hay.includes(tok));
    },

    categoryMatchCount(cat) {
      const map = this.settingsSchemaMap();
      const prevCat = this.settingsCategory;
      const keys = Object.keys(map).filter((k) => cat === 'all' || map[k].cat === cat);
      let count = 0;
      const q = String(this.settingsSearch || '').trim().toLowerCase();
      for (const k of keys) {
        const def = map[k];
        if (this.settingsOnlyModified && !this.isSettingModified(k)) continue;
        if (q) {
          const hay = `${k} ${def.title} ${def.desc} ${def.tags}`.toLowerCase();
          if (!q.split(/\s+/).every((tok) => hay.includes(tok))) continue;
        }
        count += 1;
      }
      void prevCat;
      return count;
    },

    resetSingleSetting(keyId) {
      const def = this.settingsSchemaMap()[keyId];
      if (!def || !def.path) return;
      const baseVal = this._readPath(this.defaultSettings, def.path);
      this._writePath(this.settingsForm, def.path, baseVal);
      if (this.settingsJsonOpen) {
        this.settingsJsonText = JSON.stringify(this.buildSettingsPayload(), null, 2);
      }
    },

    resetAllSettingsToDefault() {
      this.settingsForm = {
        publicUrl: this.defaultSettings.publicUrl || '',
        assistantModel: this.defaultSettings.assistantModel || '',
        failureThreshold: Number(this.defaultSettings.failureThreshold) || 3,
        cooldownSeconds: Number(this.defaultSettings.cooldownSeconds) || 60,
        defaultBudgetAlertPct: Number(this.defaultSettings.defaultBudgetAlertPct) || 80,
        retryPolicy: { ...this.defaultSettings.retryPolicy },
        upstreamProxy: {
          enabled: Boolean(this.defaultSettings.upstreamProxy?.enabled),
          url: this.defaultSettings.upstreamProxy?.url || '',
        },
      };
      if (this.settingsJsonOpen) {
        this.settingsJsonText = JSON.stringify(this.buildSettingsPayload(), null, 2);
      }
      this.toast('مقادیر فرم به پیش‌فرض بازگردانی شد (برای ثبت نهایی «ذخیره تنظیمات» را بزنید)', 'warning');
    },

    buildSettingsPayload() {
      const rp = this.settingsForm.retryPolicy || {};
      return {
        publicUrl: String(this.settingsForm.publicUrl || '').trim(),
        assistantModel: String(this.settingsForm.assistantModel || '').trim(),
        defaultBudgetAlertPct: Number(this.settingsForm.defaultBudgetAlertPct) || 80,
        circuitBreaker: {
          failureThreshold: Number(this.settingsForm.failureThreshold) || 3,
          cooldownSeconds: Number(this.settingsForm.cooldownSeconds) || 60,
        },
        retryPolicy: {
          enabled: Boolean(rp.enabled),
          maxRetries: Number(rp.maxRetries ?? 2),
          initialDelayMs: Number(rp.initialDelayMs ?? 350),
          maxDelayMs: Number(rp.maxDelayMs ?? 5000),
          backoffMultiplier: Number(rp.backoffMultiplier ?? 2),
          jitter: Boolean(rp.jitter),
          requestTimeoutMs: Number(rp.requestTimeoutMs ?? 45000),
          assistantTimeoutMs: Number(rp.assistantTimeoutMs ?? 25000),
          retryOnTimeout: Boolean(rp.retryOnTimeout),
          retryOnNetworkError: Boolean(rp.retryOnNetworkError),
          retryOn5xx: Boolean(rp.retryOn5xx),
          retryOn429: Boolean(rp.retryOn429),
          retryOnStreamError: Boolean(rp.retryOnStreamError),
          retryAssistant: Boolean(rp.retryAssistant),
          retryBeforeFallback: Boolean(rp.retryBeforeFallback),
        },
        upstreamProxy: {
          enabled: Boolean(this.settingsForm.upstreamProxy?.enabled),
          url: String(this.settingsForm.upstreamProxy?.url || '').trim(),
        },
      };
    },

    toggleSettingsJson() {
      this.settingsJsonError = '';
      this.settingsJsonOpen = !this.settingsJsonOpen;
      if (this.settingsJsonOpen) {
        this.settingsJsonText = JSON.stringify(this.buildSettingsPayload(), null, 2);
      }
    },

    async applySettingsJson() {
      this.settingsJsonError = '';
      try {
        const parsed = JSON.parse(this.settingsJsonText || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('ساختار JSON باید یک آبجکت معتبر باشد.');
        }
        if (parsed.publicUrl !== undefined) this.settingsForm.publicUrl = String(parsed.publicUrl || '');
        if (parsed.assistantModel !== undefined) this.settingsForm.assistantModel = String(parsed.assistantModel || '');
        if (parsed.defaultBudgetAlertPct !== undefined) {
          this.settingsForm.defaultBudgetAlertPct = Number(parsed.defaultBudgetAlertPct);
        }
        if (parsed.circuitBreaker) {
          if (parsed.circuitBreaker.failureThreshold !== undefined) {
            this.settingsForm.failureThreshold = Number(parsed.circuitBreaker.failureThreshold);
          }
          if (parsed.circuitBreaker.cooldownSeconds !== undefined) {
            this.settingsForm.cooldownSeconds = Number(parsed.circuitBreaker.cooldownSeconds);
          }
        }
        if (parsed.retryPolicy && typeof parsed.retryPolicy === 'object') {
          this.settingsForm.retryPolicy = {
            ...this.settingsForm.retryPolicy,
            ...parsed.retryPolicy,
          };
        }
        await this.saveSettings();
      } catch (err) {
        this.settingsJsonError = err?.message || 'خطا در خواندن JSON تنظیمات';
      }
    },

    async saveSettings() {
      this.busy.saveSettings = true;
      try {
        await this.apiFetch('/api/settings', {
          method: 'POST',
          body: JSON.stringify(this.buildSettingsPayload()),
        });
        await this.loadState();
        this.toast('تنظیمات با موفقیت ذخیره شد');
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.saveSettings = false;
      }
    },

    async loadUsers() {
      if (!this.isAdmin) return;
      const res = await this.apiFetch('/api/users');
      this.users = res.users || [];
    },

    async createUser() {
      this.busy.createUser = true;
      try {
        await this.apiFetch('/api/users', {
          method: 'POST',
          body: JSON.stringify(this.userForm),
        });
        this.userForm.username = '';
        this.userForm.password = '';
        await this.loadUsers();
        this.toast('کاربر جدید ایجاد شد');
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.createUser = false;
      }
    },

    async deleteUser(username) {
      try {
        await this.apiFetch(`/api/users/${encodeURIComponent(username)}`, { method: 'DELETE' });
        await this.loadUsers();
        this.toast('کاربر حذف شد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    // --- Smart Setup Modal Handlers ---
    openSmartSetupModal(ir, msgIdx = -1) {
      const existing = ir?.existingProvider || null;
      const defaultMode = existing && existing.lastStatus !== 'error' ? 'use_existing' : 'new_key_agent';
      this.smartSetupModal = {
        open: true,
        msgIdx,
        title: ir?.title || 'اتصال سرویس‌دهنده و راه‌اندازی مدل',
        summary: ir?.summary || 'مشخصات کلید API و مدل را تأیید کنید تا فوراً متصل و در کاتالوگ مدل‌ها قرار گیرد.',
        mode: defaultMode,
        existingProviderId: existing?.id || '',
        existingProvider: existing,
        preset: ir?.preset || 'custom',
        providerName: ir?.providerName || 'custom-api',
        baseUrl: ir?.baseUrl || '',
        apiKey: ir?.apiKey || '',
        showApiKey: false,
        keyName: ir?.keyName || (ir?.targetModel ? `${ir.targetModel.split('/').pop()}-agent` : 'agent-key'),
        customerName: '',
        targetModel: ir?.targetModel || '',
        authType: existing?.authType || 'auto',
        siteUrl: existing?.siteUrl || '',
        appTitle: existing?.appTitle || '',
        organization: existing?.organization || '',
        selectedHosts: [],
        hostSort: 'default',
        strategyType: 'ordered',
        rpm: 60,
        maxCost: 0,
        showAdvanced: false,
        busy: false,
        error: '',
        options: Array.isArray(ir?.options) ? ir.options : [
          { id: 'new_key_agent', label: 'ثبت سرویس + ساخت کلید مشتری (Agent)', style: 'primary' },
          { id: 'save_provider_only', label: 'فقط افزودن و تست سرویس‌دهنده', style: 'secondary' },
        ],
      };
    },

    async submitSmartSetupModal() {
      const s = this.smartSetupModal;
      s.error = '';
      if (s.mode !== 'use_existing' && !String(s.apiKey || '').trim() && s.authType !== 'none' && s.preset !== 'ollama' && s.preset !== 'lmstudio') {
        s.error = 'لطفاً کلید API معتبر سرویس را وارد کنید.';
        return;
      }
      s.busy = true;
      try {
        const payload = {
          mode: s.mode,
          existingProviderId: s.existingProviderId,
          preset: s.preset,
          providerName: s.providerName,
          baseUrl: s.baseUrl,
          apiKey: s.apiKey,
          keyName: s.keyName,
          customerName: s.customerName,
          targetModel: s.targetModel,
          authType: s.authType,
          siteUrl: s.siteUrl,
          appTitle: s.appTitle,
          organization: s.organization,
          selectedHosts: s.selectedHosts,
          hostSort: s.hostSort,
          strategyType: s.strategyType,
          maxCost: Number(s.maxCost) || 0,
          rpm: Number(s.rpm) || 60,
        };

        const res = await this.apiFetch('/api/chatconfig/complete-input', {
          method: 'POST',
          body: JSON.stringify(payload),
        });

        // Mark associated chat form as completed if triggered from a message
        if (s.msgIdx >= 0 && this.assistantChat[s.msgIdx]?.inputForm) {
          const f = this.assistantChat[s.msgIdx].inputForm;
          f.completed = true;
          f.apiKey = '';
          f.successMsg = res.message || 'اعمال شد';
        }

        s.open = false;
        s.apiKey = '';

        this.assistantChat.push({
          role: 'assistant',
          content: res.message || 'تنظیمات با موفقیت انجام شد.',
          createdToken: res.createdKey?.token || '',
          testReport: res.testReport || null,
          expanded: false,
        });

        await this.loadState();
        this.persistChatSessions();

        if (res.curatedModel) {
          this.activeTab = 'models';
          this.activeModelId = res.curatedModel.id;
          this.toast(`مدل «${res.curatedModel.modelId}» و میزبان‌های بالادست به کاتالوگ مدل‌ها اضافه شد.`);
        } else {
          this.toast(res.createdKey ? 'سرویس متصل شد، تست اولیه موفق بود و کلید مجازی ایجاد گردید' : 'سرویس با موفقیت ثبت شد');
        }
      } catch (err) {
        if (err?.providerSaved) {
          s.open = false;
          s.apiKey = '';
          await this.loadState();
          this.toast(err.message, 'warning');
        } else {
          s.error = err?.message || 'خطا در ثبت اطلاعات و راه‌اندازی';
          this.toast(s.error, 'error');
        }
      } finally {
        s.busy = false;
      }
    },

    // --- Curated Models Methods ---
    filteredCuratedModels() {
      const q = (this.modelSearch || this.searchQuery || '').trim().toLowerCase();
      if (!q) return this.curatedModels;
      return this.curatedModels.filter(
        (m) =>
          String(m.modelId || '').toLowerCase().includes(q) ||
          String(m.id || '').toLowerCase().includes(q) ||
          String(m.ownedBy || '').toLowerCase().includes(q) ||
          String(m.providerName || '').toLowerCase().includes(q)
      );
    },

    // A curated record carries both the internal id (mdl_...) and the public
    // model identifier; the list must show the latter.
    modelLabel(m) {
      return String(m?.modelId || m?.id || '');
    },

    // A leftover global/tab search silently hides registered models, so the
    // active filter has to be visible and one-click clearable.
    activeModelFilter() {
      return String(this.modelSearch || '').trim() || String(this.searchQuery || '').trim();
    },

    clearModelFilter() {
      this.modelSearch = '';
      this.searchQuery = '';
    },

    modelCountLabel() {
      const shown = this.filteredCuratedModels().length;
      const total = (this.curatedModels || []).length;
      return shown === total ? `(${total} مدل)` : `(${shown} از ${total} مدل — فیلتر شده)`;
    },

    toggleCuratedModelSelection(id) {
      if (this.selectedModelIds.includes(id)) {
        this.selectedModelIds = this.selectedModelIds.filter((x) => x !== id);
      } else {
        this.selectedModelIds.push(id);
      }
    },

    async addCuratedModel() {
      if (!this.modelForm.modelId) {
        this.toast('نام مدل الزامی است', 'warning');
        return;
      }
      this.busy.addModel = true;
      try {
        const split = (t) => String(t || '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
        let providerId = this.modelForm.providerId;
        let inlineProvider = null;
        if (providerId === '__new__') {
          inlineProvider = await this.ensureInlineProvider();
          providerId = inlineProvider.provider.id;
          this.modelForm.providerId = providerId;
          await this.loadState();
        }
        const res = await this.apiFetch('/api/models', {
          method: 'POST',
          body: JSON.stringify({
            modelId: this.modelForm.modelId,
            providerId,
            ownedBy: this.modelForm.ownedBy,
            contextLength: Number(this.modelForm.contextLength) || 128000,
            modality: this.modelForm.modality || 'text->text',
            isFree: Boolean(this.modelForm.isFree),
            promptPricePerMillion: Number(this.modelForm.promptPricePerMillion) || 0,
            completionPricePerMillion: Number(this.modelForm.completionPricePerMillion) || 0,
            strategyType: this.modelForm.strategyType || 'ordered',
            apiKey: String(this.modelForm.apiKey || '').trim(),
            hostRouting: {
              mode: this.modelForm.hostRouting.mode || 'auto',
              sort: this.modelForm.hostRouting.sort || 'default',
              hosts: split(this.modelForm.hostRouting.hostsText),
              ignore: split(this.modelForm.hostRouting.ignoreText),
              allowFallbacks: this.modelForm.hostRouting.allowFallbacks !== false,
            },
            discoverHosts: true,
          }),
        });
        const modelId = res.model?.modelId || this.modelForm.modelId;
        const wantKey = Boolean(this.modelForm.issueKey);
        const keyName = String(this.modelForm.keyName || '').trim() || `کلید ${modelId}`;
        const keyCustomer = String(this.modelForm.keyCustomer || '').trim();
        const keyStrategyType = this.modelForm.strategyType || 'ordered';
        this.resetModelForm();
        this.addModelOpen = false;
        await this.loadState();
        this.activeModelId = res.model?.id || '';
        this.toast(`مدل «${modelId}» اضافه و ${res.discoveredHosts?.length || 0} میزبان بالادست کشف گردید`);
        if (inlineProvider && inlineProvider.probeOk === false) {
          this.toast(
            `سایت «${inlineProvider.provider.name}» ثبت شد اما فهرست مدل‌ها خوانده نشد (${inlineProvider.probeError || 'خطای اتصال'}). درخواست‌ها با همان شناسهٔ مدل ارسال می‌شوند.`,
            'warning'
          );
        }
        if (wantKey) {
          await this.issueKeyForModel(modelId, { name: keyName, customerName: keyCustomer, strategyType: keyStrategyType });
        }
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.addModel = false;
      }
    },

    resetModelForm() {
      this.modelForm = {
        modelId: '',
        providerId: '',
        ownedBy: '',
        contextLength: 128000,
        modality: 'text->text',
        isFree: false,
        promptPricePerMillion: 0,
        completionPricePerMillion: 0,
        hostRouting: { mode: 'auto', sort: 'default', hostsText: '', ignoreText: '', allowFallbacks: true },
        strategyType: 'ordered',
        apiKey: '',
        newProvider: { name: '', baseUrl: '', apiKey: '', authType: 'auto' },
        issueKey: false,
        keyName: '',
        keyCustomer: '',
      };
    },

    // Host selection is an OpenRouter concept; a custom endpoint has only itself.
    addModelHostRoutingVisible() {
      if (this.modelForm.providerId === '__new__') return false;
      const prov = (this.providers || []).find((p) => p.id === this.modelForm.providerId);
      return prov ? Boolean(prov.supportsHostRouting) : true;
    },

    async ensureInlineProvider() {
      const np = this.modelForm.newProvider || {};
      const name = String(np.name || '').trim();
      const baseUrl = String(np.baseUrl || '').trim();
      if (!name || !baseUrl) {
        throw new Error('برای اتصال سایت جدید، نام سرویس‌دهنده و Base URL الزامی است.');
      }
      const res = await this.apiFetch('/api/providers', {
        method: 'POST',
        body: JSON.stringify({
          preset: 'custom',
          name,
          baseUrl,
          apiKey: String(np.apiKey || '').trim(),
          authType: np.authType || 'auto',
        }),
      });
      if (!res.provider?.id) {
        throw new Error('سرویس‌دهنده ساخته نشد.');
      }
      return res;
    },

    // A model can be handed to a customer straight away: issue a virtual key
    // pinned to this model id and reveal the token once.
    async issueKeyForModel(modelId, opts = {}) {
      try {
        const name = String(opts.name || '').trim() || `کلید ${modelId}`;
        const res = await this.apiFetch('/api/keys', {
          method: 'POST',
          body: JSON.stringify({
            name,
            customerName: String(opts.customerName || '').trim(),
            strategy: { type: opts.strategyType || 'ordered', models: [modelId], ignore_client_model: true },
          }),
        });
        await this.loadState();
        if (res.key?.token) {
          this.generatedKey = { open: true, token: res.key.token, name: res.key.name || name, hint: `برای مدل ${modelId}` };
        }
      } catch (err) {
        this.toast(`مدل ثبت شد اما صدور کلید ناموفق بود: ${err.message}`, 'error');
      }
    },

    openEditCuratedModel(m) {
      const hr = m.hostRouting || {};
      this.editModelModal = {
        open: true,
        id: m.id,
        modelId: m.modelId,
        ownedBy: m.ownedBy || '',
        contextLength: m.contextLength || 128000,
        modality: m.modality || 'text->text',
        isFree: Boolean(m.isFree),
        promptPricePerMillion: m.promptPricePerMillion || 0,
        completionPricePerMillion: m.completionPricePerMillion || 0,
        strategyType: m.strategyType || 'ordered',
        apiKey: m.apiKey || '',
        hostRouting: {
          mode: hr.mode || 'auto',
          sort: hr.sort || 'default',
          hostsText: Array.isArray(hr.hosts) ? hr.hosts.join(', ') : '',
          ignoreText: Array.isArray(hr.ignore) ? hr.ignore.join(', ') : '',
          allowFallbacks: hr.allowFallbacks !== false,
          hostKeysText: hr.hostKeys && Object.keys(hr.hostKeys).length
            ? Object.entries(hr.hostKeys).map(([h, v]) => `${h}: ${v}`).join('\n')
            : '',
        },
        discoveredHosts: Array.isArray(m.hosts) ? m.hosts : [],
        discovering: false,
        discoverMsg: '',
        busy: false,
      };
    },

    async saveEditCuratedModel() {
      const m = this.editModelModal;
      if (!m.id) return;
      m.busy = true;
      try {
        const split = (t) => String(t || '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
        await this.apiFetch(`/api/models/${m.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            ownedBy: m.ownedBy,
            contextLength: Number(m.contextLength) || 128000,
            modality: m.modality,
            isFree: Boolean(m.isFree),
            promptPricePerMillion: Number(m.promptPricePerMillion) || 0,
            completionPricePerMillion: Number(m.completionPricePerMillion) || 0,
            strategyType: m.strategyType,
            apiKey: String(m.apiKey || '').trim(),
            hostRouting: {
              mode: m.hostRouting.mode || 'auto',
              sort: m.hostRouting.sort || 'default',
              hosts: split(m.hostRouting.hostsText),
              ignore: split(m.hostRouting.ignoreText),
              allowFallbacks: m.hostRouting.allowFallbacks !== false,
              hostKeys: this.parseHostKeysText(m.hostRouting.hostKeysText),
            },
          }),
        });
        m.open = false;
        await this.loadState();
        this.toast('مشخصات مدل با موفقیت بروزرسانی شد');
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        m.busy = false;
      }
    },

    async discoverCuratedModelHosts(model) {
      if (!model?.id) return;
      this.busy['discModel_' + model.id] = true;
      try {
        const res = await this.apiFetch(`/api/models/${model.id}/discover-hosts`, { method: 'POST' });
        await this.loadState();
        this.toast(`${res.discoveredHosts?.length || 0} میزبان بالادست برای مدل «${model.modelId}» کشف شد`);
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy['discModel_' + model.id] = false;
      }
    },

    async deleteCuratedModel(id) {
      try {
        await this.apiFetch(`/api/models/${id}`, { method: 'DELETE' });
        this.selectedModelIds = this.selectedModelIds.filter((x) => x !== id);
        await this.loadState();
        this.toast('مدل حذف شد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    openStrategyFromSelectedModels() {
      const selected = this.curatedModels.filter((m) => this.selectedModelIds.includes(m.id));
      if (!selected.length) return;
      this.strategyRecordModal = {
        open: true,
        id: '',
        name: `${selected[0].modelId.split('/').pop()}-strategy`,
        sourceType: 'model',
        enabled: true,
        strategy: {
          type: 'ordered',
          providerIds: [],
          apiSelections: [],
          models: selected.map((m) => m.modelId),
          hostRouting: { mode: 'auto', hostsText: '', ignoreText: '', sort: 'default', allowFallbacks: true },
          modelStrategies: [],
          max_cost: 0,
          max_tokens_daily: 0,
          rpm: 60,
          budget_alert_pct: 80,
          fallback_free: true,
          ignore_client_model: true,
        },
        schedule: {
          enabled: false,
          dailyStart: '08:00',
          dailyEnd: '20:00',
          startAt: '',
          endAt: '',
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          tzOffsetMinutes: 0,
        },
        fallbackStrategyId: '',
        issueCustomerKey: true,
        customerName: '',
        keyName: `${selected[0].modelId.split('/').pop()}-key`,
        busy: false,
      };
    },

    // --- Static Hosts Methods ---
    // Hosts are discovered from provider catalogues; this panel only displays,
    // reports statistics for and filters them.
    hostStatMap() {
      const rows = this.analytics?.hostStats || [];
      const map = new Map();
      for (const r of rows) map.set(String(r.host || '').toLowerCase(), r);
      return map;
    },

    hostStatsFor(h) {
      return (
        this.hostStatMap().get(String(h?.name || '').toLowerCase()) || {
          requests: 0,
          failures: 0,
          tokens: 0,
          costUsd: 0,
          avgLatencyMs: 0,
          successRate: null,
          lastSeenAt: null,
        }
      );
    },

    hostFreeCount() {
      return (this.staticHosts || []).filter((h) => this.hostHasFreeVariant(h)).length;
    },

    hostHasFreeVariant(h) {
      if (h?.freeVariant) return true;
      return (this.curatedModels || []).some((m) => (m.hosts || []).some((x) => x.name === h?.name && x.freeVariant));
    },

    filteredStaticHosts() {
      const q = (this.hostSearch || this.searchQuery || '').trim().toLowerCase();
      const stats = this.hostStatMap();
      let rows = (this.staticHosts || []).filter((h) => {
        if (this.hostFilter === 'preferred' && !h.preferred) return false;
        if (this.hostFilter === 'blocked' && !h.blocked) return false;
        if (this.hostFilter === 'free' && !this.hostHasFreeVariant(h)) return false;
        if (this.hostFilter === 'used' && !stats.has(String(h.name || '').toLowerCase())) return false;
        if (this.hostFilter === 'idle' && stats.has(String(h.name || '').toLowerCase())) return false;
        if (!q) return true;
        return (
          String(h.name || '').toLowerCase().includes(q) ||
          String(h.preset || '').toLowerCase().includes(q) ||
          String(h.source || '').toLowerCase().includes(q) ||
          (h.supportedModels || []).some((m) => String(m).toLowerCase().includes(q))
        );
      });
      const rank = (h) => {
        const s = stats.get(String(h.name || '').toLowerCase());
        if (this.hostSort === 'latency') return h.baseLatencyMs || 150;
        if (this.hostSort === 'name') return String(h.name || '').toLowerCase();
        if (this.hostSort === 'models') return -(h.supportedModels || []).length;
        return -(s?.requests || 0);
      };
      rows = [...rows].sort((a, b) => {
        const ra = rank(a);
        const rb = rank(b);
        if (ra < rb) return -1;
        if (ra > rb) return 1;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
      return rows;
    },

    activeHostFilter() {
      const parts = [];
      const q = String(this.hostSearch || '').trim() || String(this.searchQuery || '').trim();
      if (q) parts.push(`«${q}»`);
      if (this.hostFilter && this.hostFilter !== 'all') parts.push(this.hostFilter);
      return parts.join(' · ');
    },

    clearHostFilter() {
      this.hostSearch = '';
      this.searchQuery = '';
      this.hostFilter = 'all';
    },

    hostCountLabel() {
      const shown = this.filteredStaticHosts().length;
      const total = (this.staticHosts || []).length;
      return shown === total ? `(${total} میزبان)` : `(${shown} از ${total} میزبان — فیلتر شده)`;
    },

    toggleHostSelection(id) {
      if (this.selectedHostIds.includes(id)) {
        this.selectedHostIds = this.selectedHostIds.filter((x) => x !== id);
      } else {
        this.selectedHostIds.push(id);
      }
    },

    async syncStaticHosts() {
      this.busy.syncHosts = true;
      try {
        const res = await this.apiFetch('/api/hosts/sync', { method: 'POST' });
        await this.loadState();
        this.toast(`${res.count || 0} خدمات‌دهنده بالادست با مدل‌ها و سرویس‌دهنده‌ها همگام‌سازی شد`);
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        this.busy.syncHosts = false;
      }
    },

    openEditHost(h) {
      this.editHostModal = {
        open: true,
        id: h.id,
        name: h.name,
        preset: h.preset || 'openrouter',
        baseLatencyMs: h.baseLatencyMs || 150,
        uptimePct: h.uptimePct || 99.5,
        preferred: Boolean(h.preferred),
        blocked: Boolean(h.blocked),
        supportedModelsText: Array.isArray(h.supportedModels) ? h.supportedModels.join(', ') : '',
        busy: false,
      };
    },

    async saveEditHost() {
      const h = this.editHostModal;
      if (!h.id) return;
      h.busy = true;
      try {
        const split = (t) => String(t || '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
        await this.apiFetch(`/api/hosts/${h.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: h.name,
            preset: h.preset,
            baseLatencyMs: Number(h.baseLatencyMs) || 150,
            uptimePct: Number(h.uptimePct) || 99.5,
            preferred: Boolean(h.preferred),
            blocked: Boolean(h.blocked),
            supportedModels: split(h.supportedModelsText),
          }),
        });
        h.open = false;
        await this.loadState();
        this.toast('خدمات‌دهنده بروزرسانی شد');
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        h.busy = false;
      }
    },

    async toggleHostPreferred(h) {
      try {
        await this.apiFetch(`/api/hosts/${h.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ preferred: !h.preferred, blocked: false }),
        });
        await this.loadState();
        this.toast(h.preferred ? 'از اولویت خارج شد' : 'در اولویت قرار گرفت');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    async toggleHostBlocked(h) {
      try {
        await this.apiFetch(`/api/hosts/${h.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ blocked: !h.blocked, preferred: false }),
        });
        await this.loadState();
        this.toast(h.blocked ? 'از حالت مسدود خارج شد' : 'مسدود شد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    async deleteStaticHost(id) {
      try {
        await this.apiFetch(`/api/hosts/${id}`, { method: 'DELETE' });
        this.selectedHostIds = this.selectedHostIds.filter((x) => x !== id);
        await this.loadState();
        this.toast('خدمات‌دهنده حذف شد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    openStrategyFromSelectedHosts() {
      const selected = this.staticHosts.filter((h) => this.selectedHostIds.includes(h.id));
      if (!selected.length) return;
      this.strategyRecordModal = {
        open: true,
        id: '',
        name: `${selected.map((h) => h.name).join('+')}-host-strategy`,
        sourceType: 'host',
        enabled: true,
        strategy: {
          type: 'latency_first',
          providerIds: [],
          apiSelections: [],
          models: [],
          hostRouting: {
            mode: 'only',
            hostsText: selected.map((h) => h.name).join(', '),
            ignoreText: '',
            sort: 'latency',
            allowFallbacks: false,
          },
          modelStrategies: [],
          max_cost: 0,
          max_tokens_daily: 0,
          rpm: 60,
          budget_alert_pct: 80,
          fallback_free: true,
          ignore_client_model: false,
        },
        schedule: {
          enabled: false,
          dailyStart: '08:00',
          dailyEnd: '20:00',
          startAt: '',
          endAt: '',
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          tzOffsetMinutes: 0,
        },
        fallbackStrategyId: '',
        issueCustomerKey: true,
        customerName: '',
        keyName: `${selected[0].name.toLowerCase()}-key`,
        busy: false,
      };
    },

    // --- Strategies & Customer Keys Methods ---
    filteredStrategies() {
      const q = (this.strategySearch || this.searchQuery || '').trim().toLowerCase();
      if (!q) return this.strategies;
      return this.strategies.filter(
        (s) =>
          String(s.name || '').toLowerCase().includes(q) ||
          String(s.sourceType || '').toLowerCase().includes(q) ||
          String(s.fallbackStrategyName || '').toLowerCase().includes(q) ||
          (s.keys || []).some((k) => String(k.customerName || k.name).toLowerCase().includes(q))
      );
    },

    openCreateStrategyRecord() {
      this.strategyRecordModal = {
        open: true,
        id: '',
        name: 'استراتژی جدید',
        sourceType: 'custom',
        enabled: true,
        strategy: {
          type: 'ordered',
          providerIds: [],
          apiSelections: [],
          models: [],
          hostRouting: { mode: 'auto', hostsText: '', ignoreText: '', sort: 'default', allowFallbacks: true, hostKeysText: '' },
          apiKey: '',
          modelStrategies: [],
          max_cost: 0,
          max_tokens_daily: 0,
          rpm: 60,
          budget_alert_pct: 80,
          fallback_free: true,
          ignore_client_model: false,
        },
        schedule: {
          enabled: false,
          dailyStart: '08:00',
          dailyEnd: '20:00',
          startAt: '',
          endAt: '',
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          tzOffsetMinutes: 0,
        },
        fallbackStrategyId: '',
        issueCustomerKey: false,
        customerName: '',
        keyName: '',
        busy: false,
      };
    },

    openEditStrategyRecord(s) {
      const st = s.strategy || {};
      const sch = s.schedule || {};
      const hr = st.hostRouting || {};
      this.strategyRecordModal = {
        open: true,
        id: s.id,
        name: s.name,
        sourceType: s.sourceType || 'custom',
        enabled: s.enabled !== false,
        strategy: {
          type: st.type || 'ordered',
          providerIds: Array.isArray(st.providerIds) ? [...st.providerIds] : [],
          apiSelections: Array.isArray(st.apiSelections) ? st.apiSelections.map((x) => ({ ...x })) : [],
          models: Array.isArray(st.models) ? [...st.models] : [],
          hostRouting: {
            mode: hr.mode || 'auto',
            hostsText: Array.isArray(hr.hosts) ? hr.hosts.join(', ') : '',
            ignoreText: Array.isArray(hr.ignore) ? hr.ignore.join(', ') : '',
            sort: hr.sort || 'default',
            allowFallbacks: hr.allowFallbacks !== false,
            hostKeysText: hr.hostKeys && Object.keys(hr.hostKeys).length
              ? Object.entries(hr.hostKeys).map(([h, v]) => `${h}: ${v}`).join('\n')
              : '',
          },
          apiKey: st.apiKey || '',
          modelStrategies: Array.isArray(st.modelStrategies) ? st.modelStrategies.map((x) => ({ ...x })) : [],
          max_cost: Number(st.max_cost) || 0,
          max_tokens_daily: Number(st.max_tokens_daily) || 0,
          rpm: Number(st.rpm) || 60,
          budget_alert_pct: Number(st.budget_alert_pct) || 80,
          fallback_free: st.fallback_free !== false,
          ignore_client_model: Boolean(st.ignore_client_model),
        },
        schedule: {
          enabled: Boolean(sch.enabled),
          dailyStart: sch.dailyStart || '08:00',
          dailyEnd: sch.dailyEnd || '20:00',
          startAt: sch.startAt || '',
          endAt: sch.endAt || '',
          daysOfWeek: Array.isArray(sch.daysOfWeek) ? [...sch.daysOfWeek] : [0, 1, 2, 3, 4, 5, 6],
          tzOffsetMinutes: sch.tzOffsetMinutes || 0,
        },
        fallbackStrategyId: s.fallbackStrategyId || '',
        issueCustomerKey: false,
        customerName: '',
        keyName: '',
        busy: false,
      };
    },

    async saveStrategyRecord() {
      const sm = this.strategyRecordModal;
      if (!sm.name) {
        this.toast('نام استراتژی الزامی است', 'warning');
        return;
      }
      sm.busy = true;
      try {
        const split = (t) => String(t || '').split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
        const parseHostKeys = (t) => this.parseHostKeysText(t);
        const payload = {
          name: sm.name,
          sourceType: sm.sourceType,
          enabled: sm.enabled !== false,
          strategy: {
            type: sm.strategy.type,
            providerIds: sm.strategy.providerIds,
            apiSelections: sm.strategy.apiSelections,
            models: sm.strategy.models,
            hostRouting: {
              mode: sm.strategy.hostRouting.mode || 'auto',
              hosts: split(sm.strategy.hostRouting.hostsText),
              ignore: split(sm.strategy.hostRouting.ignoreText),
              sort: sm.strategy.hostRouting.sort || 'default',
              allowFallbacks: sm.strategy.hostRouting.allowFallbacks !== false,
              hostKeys: parseHostKeys(sm.strategy.hostRouting.hostKeysText),
            },
            apiKey: String(sm.strategy.apiKey || '').trim(),
            modelStrategies: sm.strategy.modelStrategies,
            max_cost: Number(sm.strategy.max_cost) || 0,
            max_tokens_daily: Number(sm.strategy.max_tokens_daily) || 0,
            rpm: Number(sm.strategy.rpm) || 60,
            budget_alert_pct: Number(sm.strategy.budget_alert_pct) || 80,
            fallback_free: sm.strategy.fallback_free !== false,
            ignore_client_model: Boolean(sm.strategy.ignore_client_model),
          },
          schedule: sm.schedule,
          fallbackStrategyId: sm.fallbackStrategyId || null,
        };

        let strategyId = sm.id;
        if (sm.id) {
          await this.apiFetch(`/api/strategies/${sm.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
          this.toast('استراتژی بروزرسانی شد');
        } else {
          const created = await this.apiFetch('/api/strategies', { method: 'POST', body: JSON.stringify(payload) });
          strategyId = created.strategy?.id;
          this.toast('استراتژی جدید ایجاد شد');
        }

        if (sm.issueCustomerKey && strategyId) {
          await this.apiFetch('/api/keys', {
            method: 'POST',
            body: JSON.stringify({
              name: sm.keyName || `${sm.name}-key`,
              customerName: sm.customerName || '',
              strategyId,
              strategy: payload.strategy,
            }),
          });
          this.toast('کلید مشتری برای این استراتژی صادر شد');
        }

        sm.open = false;
        await this.loadState();
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        sm.busy = false;
      }
    },

    async toggleStrategyRecord(s) {
      try {
        await this.apiFetch(`/api/strategies/${s.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled: s.enabled === false }),
        });
        await this.loadState();
        this.toast('وضعیت فعال‌بودن استراتژی تغییر کرد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    async deleteStrategyRecord(id) {
      try {
        await this.apiFetch(`/api/strategies/${id}`, { method: 'DELETE' });
        await this.loadState();
        this.toast('استراتژی حذف شد');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    openIssueKeyModal(s) {
      this.issueKeyModal = {
        open: true,
        strategyId: s.id,
        strategyName: s.name,
        name: `${s.name}-key`,
        customerName: '',
        rpm: s.strategy?.rpm || 60,
        max_cost: s.strategy?.max_cost || 0,
        busy: false,
      };
    },

    async submitIssueKey() {
      const k = this.issueKeyModal;
      k.busy = true;
      try {
        const strat = this.strategies.find((s) => s.id === k.strategyId);
        await this.apiFetch('/api/keys', {
          method: 'POST',
          body: JSON.stringify({
            name: k.name,
            customerName: k.customerName,
            strategyId: k.strategyId,
            strategy: {
              ...(strat?.strategy || {}),
              rpm: Number(k.rpm) || 60,
              max_cost: Number(k.max_cost) || 0,
            },
          }),
        });
        k.open = false;
        await this.loadState();
        this.toast(`کلید مشتری جدید روی استراتژی «${k.strategyName}» ایجاد شد`);
      } catch (err) {
        this.toast(err.message, 'error');
      } finally {
        k.busy = false;
      }
    },

    // --- Multi-Axis Reporting Methods ---
    async loadAxisReport() {
      this.loadingAxisReport = true;
      try {
        const p = new URLSearchParams();
        p.set('groupBy', this.reportFilters.groupBy || 'machine');
        p.set('days', String(this.reportFilters.days || 30));
        if (this.reportFilters.keyId) p.set('keyId', this.reportFilters.keyId);
        if (this.reportFilters.strategyId) p.set('strategyId', this.reportFilters.strategyId);
        if (this.reportFilters.model) p.set('model', this.reportFilters.model);
        if (this.reportFilters.provider) p.set('provider', this.reportFilters.provider);
        if (this.reportFilters.host) p.set('host', this.reportFilters.host);
        if (this.reportFilters.consumer) p.set('consumer', this.reportFilters.consumer);
        if (this.reportFilters.machine) p.set('machine', this.reportFilters.machine);
        if (this.reportFilters.status && this.reportFilters.status !== 'all') p.set('status', this.reportFilters.status);

        const res = await this.apiFetch(`/api/usage/report?${p.toString()}`);
        this.axisReport = res.report || null;
      } catch (err) {
        this.toast(`خطا در دریافت گزارش چندمحوره: ${err.message}`, 'error');
      } finally {
        this.loadingAxisReport = false;
      }
    },

    setReportGroupBy(axis) {
      this.reportFilters.groupBy = axis;
      this.loadAxisReport();
    },

    downloadAxisReportCsv() {
      const p = new URLSearchParams();
      p.set('groupBy', this.reportFilters.groupBy || 'machine');
      p.set('days', String(this.reportFilters.days || 30));
      if (this.reportFilters.keyId) p.set('keyId', this.reportFilters.keyId);
      if (this.reportFilters.strategyId) p.set('strategyId', this.reportFilters.strategyId);
      if (this.reportFilters.model) p.set('model', this.reportFilters.model);
      if (this.reportFilters.provider) p.set('provider', this.reportFilters.provider);
      if (this.reportFilters.host) p.set('host', this.reportFilters.host);
      if (this.reportFilters.consumer) p.set('consumer', this.reportFilters.consumer);
      if (this.reportFilters.machine) p.set('machine', this.reportFilters.machine);
      if (this.reportFilters.status && this.reportFilters.status !== 'all') p.set('status', this.reportFilters.status);

      window.location.href = `/api/usage/report/csv?${p.toString()}`;
    },

    openAddModelModal() {
      this.addModelOpen = true;
      this.$nextTick(() => {
        const el = document.getElementById('add-model-id');
        if (el) el.focus();
      });
    },

    openEditStaticHost(h) {
      this.openEditHost(h);
    },

    discoverHostsForCuratedModel(id) {
      const m = this.curatedModels.find((x) => x.id === id);
      return this.discoverCuratedModelHosts(m || { id });
    },

    convertSingleModelToStrategy(m) {
      this.selectedModelIds = [m.id];
      return this.openStrategyFromSelectedModels();
    },

    toggleSelectCuratedModel(id) {
      this.toggleCuratedModelSelection(id);
    },

    toggleSelectAllCuratedModels() {
      if (this.selectedModelIds.length === this.curatedModels.length) {
        this.selectedModelIds = [];
      } else {
        this.selectedModelIds = this.curatedModels.map((m) => m.id);
      }
    },

    toggleSelectStaticHost(id) {
      this.toggleHostSelection(id);
    },

    toggleSelectAllStaticHosts() {
      if (this.selectedHostIds.length === this.staticHosts.length) {
        this.selectedHostIds = [];
      } else {
        this.selectedHostIds = this.staticHosts.map((h) => h.id);
      }
    },

    async toggleHostForCuratedModel(modelId, hostName) {
      const m = this.curatedModels.find((x) => x.id === modelId);
      if (!m) return;
      const currentHosts = Array.isArray(m.hostRouting?.hosts) ? [...m.hostRouting.hosts] : [];
      const idx = currentHosts.indexOf(hostName);
      if (idx >= 0) {
        currentHosts.splice(idx, 1);
      } else {
        currentHosts.push(hostName);
      }
      try {
        await this.apiFetch(`/api/models/${modelId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            hostRouting: {
              ...(m.hostRouting || {}),
              hosts: currentHosts,
            },
          }),
        });
        await this.loadState();
      } catch (err) {
        this.toast(err.message, 'error');
      }
    },

    getStrategyScheduleBadge(st) {
      if (!st || st.enabled === false) {
        return { cls: 'inactive', label: 'غیرفعال' };
      }
      const sch = st.schedule;
      if (!sch || !sch.enabled) {
        return { cls: 'active', label: 'فعال' };
      }
      const now = new Date();
      if (Array.isArray(sch.daysOfWeek) && sch.daysOfWeek.length > 0) {
        if (!sch.daysOfWeek.includes(now.getDay())) {
          return { cls: 'outside', label: 'خارج از روز کاری' };
        }
      }
      if (sch.dailyStart && sch.dailyEnd) {
        const curM = now.getHours() * 60 + now.getMinutes();
        const [sh, sm] = sch.dailyStart.split(':').map(Number);
        const [eh, em] = sch.dailyEnd.split(':').map(Number);
        const startM = (sh || 0) * 60 + (sm || 0);
        const endM = (eh || 0) * 60 + (em || 0);
        if (startM <= endM) {
          if (curM < startM || curM > endM) {
            return { cls: 'outside', label: 'خارج از بازه زمانی' };
          }
        } else {
          if (curM < startM && curM > endM) {
            return { cls: 'outside', label: 'خارج از بازه زمانی' };
          }
        }
      }
      return { cls: 'active', label: 'فعال' };
    },

    getStrategyName(id) {
      if (!id) return '';
      const s = this.strategies.find((x) => x.id === id);
      return s ? s.name : id;
    },

    getKeysForStrategy(strategyId) {
      if (!strategyId) return [];
      return (this.keys || []).filter((k) => k.strategyId === strategyId || k.strategy?.id === strategyId);
    },

    closeSmartSetupModal() {
      this.smartSetupModal.open = false;
      this.smartSetupModal.apiKey = '';
    },
  };
}
window.liteRouteApp = liteRouteApp;
