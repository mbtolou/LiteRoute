function startOfTodayUtcMs() {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function escapeCsvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  if (/[",\n\r]/.test(s)) {
    s = '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function percentile95(sortedNums) {
  if (!sortedNums.length) return 0;
  const idx = Math.min(sortedNums.length - 1, Math.ceil(sortedNums.length * 0.95) - 1);
  return sortedNums[idx];
}

function pctChange(current, previous) {
  if (previous === 0) {
    if (current === 0) return 0;
    return 100;
  }
  return Number((((current - previous) / previous) * 100).toFixed(1));
}

export class UsageTracker {
  constructor(storage) {
    this.storage = storage;
  }

  record({
    requestId,
    keyId,
    keyName,
    providerId,
    providerName,
    apiId = null,
    apiLabel = null,
    model,
    promptTokens = 0,
    completionTokens = 0,
    totalTokens = 0,
    costUsd = 0,
    costEstimated = true,
    latencyMs = 0,
    status = 'success',
    errorCode = null,
    strategy = 'cheapest',
    machine = null,
    consumer = null,
    strategyId = null,
    strategyName = null,
    fallbackFrom = null,
    host = null,
    clientIp = null,
  }) {
    const pTok = Math.max(0, Number(promptTokens) || 0);
    const cTok = Math.max(0, Number(completionTokens) || 0);
    const tTok = Math.max(pTok + cTok, Number(totalTokens) || 0);

    const entry = {
      ts: new Date().toISOString(),
      request_id: requestId,
      key_id: keyId,
      key_name: keyName,
      provider_id: providerId,
      provider: providerName,
      ...(apiId ? { api_id: apiId, api_label: apiLabel || apiId } : {}),
      model,
      prompt_tokens: pTok,
      completion_tokens: cTok,
      total_tokens: tTok,
      cost_usd: Number((Number(costUsd) || 0).toFixed(8)),
      cost_estimated: Boolean(costEstimated),
      latency_ms: Math.max(0, Math.round(Number(latencyMs) || 0)),
      status,
      error_code: errorCode || null,
      strategy,
      ...(machine ? { machine } : {}),
      ...(consumer ? { consumer } : {}),
      ...(strategyId ? { strategy_id: strategyId } : {}),
      ...(strategyName ? { strategy_name: strategyName } : {}),
      ...(fallbackFrom ? { fallback_from: fallbackFrom } : {}),
      ...(host ? { host } : {}),
      ...(clientIp ? { client_ip: clientIp } : {}),
    };

    this.storage.appendUsage(entry);
    return entry;
  }

  getKeyConsumption(keyId) {
    const records = this.storage.readUsageRecords();
    const todayStart = startOfTodayUtcMs();
    let todayTokens = 0;
    let totalTokens = 0;
    let totalCostUsd = 0;
    let todayCostUsd = 0;
    let totalRequests = 0;

    for (const r of records) {
      if (r.key_id !== keyId) continue;
      totalRequests += 1;
      const tok = Number(r.total_tokens) || 0;
      const cost = Number(r.cost_usd) || 0;
      totalTokens += tok;
      totalCostUsd += cost;
      const tsMs = Date.parse(r.ts);
      if (Number.isFinite(tsMs) && tsMs >= todayStart) {
        todayTokens += tok;
        todayCostUsd += cost;
      }
    }

    return {
      todayTokens,
      totalTokens,
      totalCostUsd,
      todayCostUsd,
      totalRequests,
    };
  }

  getModelQualityStats() {
    const records = this.storage.readUsageRecords();
    const stats = {};
    const addSample = (k, r) => {
      if (!stats[k]) stats[k] = { total: 0, success: 0, latencySum: 0 };
      stats[k].total += 1;
      if (r.status === 'success') stats[k].success += 1;
      stats[k].latencySum += Number(r.latency_ms) || 0;
    };
    for (const r of records) {
      const fullId = `${r.provider}/${r.model}`;
      addSample(fullId, r);
      if (r.api_id && r.api_id !== 'primary') {
        addSample(`${fullId}::${r.api_id}`, r);
      }
    }
    const out = {};
    for (const [k, v] of Object.entries(stats)) {
      out[k] = {
        total: v.total,
        success: v.success,
        successRate: v.total > 0 ? v.success / v.total : 1,
        avgLatencyMs: v.total > 0 ? Math.round(v.latencySum / v.total) : 0,
      };
    }
    return out;
  }

  _summarizeSlice(records) {
    let totalCostUsd = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    let totalRequests = 0;
    let successCount = 0;
    const latencies = [];

    for (const r of records) {
      totalRequests += 1;
      if (r.status === 'success') successCount += 1;
      totalCostUsd += Number(r.cost_usd) || 0;
      inputTokens += Number(r.prompt_tokens) || 0;
      outputTokens += Number(r.completion_tokens) || 0;
      totalTokens += Number(r.total_tokens) || 0;
      if (typeof r.latency_ms === 'number') latencies.push(r.latency_ms);
    }

    latencies.sort((a, b) => a - b);
    const avgLatencyMs = latencies.length ? Math.round(latencies.reduce((s, x) => s + x, 0) / latencies.length) : 0;
    const p95LatencyMs = percentile95(latencies);
    const successRate = totalRequests > 0 ? Number(((successCount / totalRequests) * 100).toFixed(1)) : 100;

    return {
      totalCostUsd: Number(totalCostUsd.toFixed(6)),
      inputTokens,
      outputTokens,
      totalTokens,
      totalRequests,
      successCount,
      successRate,
      avgLatencyMs,
      p95LatencyMs,
    };
  }

  getAnalytics(days = 30, config = null) {
    const cleanDays = [1, 7, 30, 90].includes(Number(days)) ? Number(days) : Math.max(1, Math.min(365, Number(days) || 30));
    const now = Date.now();
    const periodMs = cleanDays * 24 * 60 * 60 * 1000;
    const currentStart = now - periodMs;
    const prevStart = currentStart - periodMs;

    const allRecords = this.storage.readUsageRecords();
    const currentRecords = [];
    const prevRecords = [];

    for (const r of allRecords) {
      const t = Date.parse(r.ts);
      if (!Number.isFinite(t)) continue;
      if (t >= currentStart && t <= now) {
        currentRecords.push(r);
      } else if (t >= prevStart && t < currentStart) {
        prevRecords.push(r);
      }
    }

    const cur = this._summarizeSlice(currentRecords);
    const prev = this._summarizeSlice(prevRecords);

    const summary = {
      ...cur,
      days: cleanDays,
      monthlyProjectionUsd: Number(((cur.totalCostUsd / cleanDays) * 30).toFixed(4)),
      costChangePct: pctChange(cur.totalCostUsd, prev.totalCostUsd),
      tokensChangePct: pctChange(cur.totalTokens, prev.totalTokens),
      requestsChangePct: pctChange(cur.totalRequests, prev.totalRequests),
      successRateChangePct: Number((cur.successRate - prev.successRate).toFixed(1)),
      latencyChangePct: pctChange(cur.avgLatencyMs, prev.avgLatencyMs),
      costEstimatedLabel: 'تخمین بر اساس تعرفه اعلامی provider',
    };

    // Trend buckets (hourly for 1d, daily for >1d)
    const bucketsMap = new Map();
    const isHourly = cleanDays <= 1;
    if (isHourly) {
      for (let i = 23; i >= 0; i--) {
        const d = new Date(now - i * 3600 * 1000);
        const key = d.toISOString().slice(0, 13) + ':00';
        bucketsMap.set(key, {
          label: key.slice(11, 16),
          fullKey: key,
          costUsd: 0,
          tokens: 0,
          requests: 0,
          failures: 0,
          latencySum: 0,
        });
      }
    } else {
      for (let i = cleanDays - 1; i >= 0; i--) {
        const d = new Date(now - i * 86400 * 1000);
        const key = d.toISOString().slice(0, 10);
        bucketsMap.set(key, {
          label: key,
          fullKey: key,
          costUsd: 0,
          tokens: 0,
          requests: 0,
          failures: 0,
          latencySum: 0,
        });
      }
    }

    // 7-day x 24h request activity heatmap
    const heatmapDays = [];
    const heatmapDayIndex = new Map();
    const faWeekdays = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه', 'شنبه'];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now - i * 86400 * 1000);
      const dayKey = d.toISOString().slice(0, 10);
      heatmapDayIndex.set(dayKey, heatmapDays.length);
      heatmapDays.push({
        dayKey,
        dayLabel: faWeekdays[d.getUTCDay()] || dayKey.slice(5),
        hours: Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 })),
      });
    }

    // Latency distribution buckets
    const latencyBuckets = [
      { label: '<100ms', count: 0, errors: 0 },
      { label: '100-300ms', count: 0, errors: 0 },
      { label: '300-800ms', count: 0, errors: 0 },
      { label: '800ms+', count: 0, errors: 0 },
    ];

    const providerMap = new Map();
    const modelMap = new Map();
    const breakdownMap = new Map();
    const hostMap = new Map();

    for (const r of currentRecords) {
      const bucketKey = isHourly ? r.ts.slice(0, 13) + ':00' : r.ts.slice(0, 10);
      const lat = Number(r.latency_ms) || 0;
      const isErr = r.status !== 'success';
      if (bucketsMap.has(bucketKey)) {
        const b = bucketsMap.get(bucketKey);
        b.costUsd += Number(r.cost_usd) || 0;
        b.tokens += Number(r.total_tokens) || 0;
        b.requests += 1;
        if (isErr) b.failures += 1;
        b.latencySum += lat;
      }

      // Heatmap
      const rDay = r.ts.slice(0, 10);
      const rHour = Number(r.ts.slice(11, 13));
      if (heatmapDayIndex.has(rDay) && Number.isInteger(rHour) && rHour >= 0 && rHour < 24) {
        heatmapDays[heatmapDayIndex.get(rDay)].hours[rHour].count += 1;
      }

      // Latency bucket
      const lbIdx = lat < 100 ? 0 : lat < 300 ? 1 : lat < 800 ? 2 : 3;
      latencyBuckets[lbIdx].count += 1;
      if (isErr) latencyBuckets[lbIdx].errors += 1;

      // Provider comparison
      const provName = r.provider || 'unknown';
      if (!providerMap.has(provName)) {
        providerMap.set(provName, { provider: provName, requests: 0, failures: 0, costUsd: 0, latencySum: 0 });
      }
      const pm = providerMap.get(provName);
      pm.requests += 1;
      if (isErr) pm.failures += 1;
      pm.costUsd += Number(r.cost_usd) || 0;
      pm.latencySum += lat;

      // Model share
      const fullModel = `${provName}/${r.model || 'unknown'}`;
      if (!modelMap.has(fullModel)) {
        modelMap.set(fullModel, { fullId: fullModel, model: r.model || 'unknown', provider: provName, requests: 0, tokens: 0, costUsd: 0 });
      }
      const mm = modelMap.get(fullModel);
      mm.requests += 1;
      mm.tokens += Number(r.total_tokens) || 0;
      mm.costUsd += Number(r.cost_usd) || 0;

      // Upstream host stats (the hosts panel is a read-only view of these)
      const hostName = r.host || provName;
      if (hostName) {
        if (!hostMap.has(hostName)) {
          hostMap.set(hostName, {
            host: hostName,
            requests: 0,
            failures: 0,
            tokens: 0,
            costUsd: 0,
            latencySum: 0,
            lastTs: '',
            providers: new Set(),
            models: new Set(),
          });
        }
        const hm = hostMap.get(hostName);
        hm.requests += 1;
        if (isErr) hm.failures += 1;
        hm.tokens += Number(r.total_tokens) || 0;
        hm.costUsd += Number(r.cost_usd) || 0;
        hm.latencySum += lat;
        if (String(r.ts || '') > hm.lastTs) hm.lastTs = String(r.ts || '');
        hm.providers.add(provName);
        if (r.model) hm.models.add(String(r.model));
      }

      // Breakdown table (day / key / model / provider)
      const day = r.ts.slice(0, 10);
      const keyName = r.key_name || r.key_id || 'unknown';
      const bdKey = `${day}|${keyName}|${r.model}|${provName}`;
      if (!breakdownMap.has(bdKey)) {
        breakdownMap.set(bdKey, {
          day,
          keyName,
          model: r.model || 'unknown',
          provider: provName,
          requests: 0,
          successes: 0,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          costEstimated: Boolean(r.cost_estimated),
          latencySum: 0,
        });
      }
      const bd = breakdownMap.get(bdKey);
      bd.requests += 1;
      if (r.status === 'success') bd.successes += 1;
      bd.inputTokens += Number(r.prompt_tokens) || 0;
      bd.outputTokens += Number(r.completion_tokens) || 0;
      bd.totalTokens += Number(r.total_tokens) || 0;
      bd.costUsd += Number(r.cost_usd) || 0;
      bd.latencySum += lat;
    }

    const trendSeries = Array.from(bucketsMap.values()).map((b) => ({
      label: b.label,
      fullKey: b.fullKey,
      costUsd: Number(b.costUsd.toFixed(6)),
      tokens: b.tokens,
      requests: b.requests,
      avgLatencyMs: b.requests > 0 ? Math.round(b.latencySum / b.requests) : 0,
      errorRatePct: b.requests > 0 ? Number(((b.failures / b.requests) * 100).toFixed(1)) : 0,
    }));

    const sparkSlice = trendSeries.slice(-14);
    const sparklines = {
      requests: sparkSlice.map((s) => s.requests),
      latency: sparkSlice.map((s) => s.avgLatencyMs),
      errorRate: sparkSlice.map((s) => s.errorRatePct),
      tokens: sparkSlice.map((s) => s.tokens),
    };

    const providerComparison = Array.from(providerMap.values()).map((p) => ({
      provider: p.provider,
      requests: p.requests,
      costUsd: Number(p.costUsd.toFixed(6)),
      avgLatencyMs: p.requests > 0 ? Math.round(p.latencySum / p.requests) : 0,
      failureRate: p.requests > 0 ? Number(((p.failures / p.requests) * 100).toFixed(1)) : 0,
      successRate: p.requests > 0 ? Number((((p.requests - p.failures) / p.requests) * 100).toFixed(1)) : 100,
    }));

    const totalReqs = Math.max(1, cur.totalRequests);
    const modelShare = Array.from(modelMap.values())
      .map((m) => ({
        ...m,
        costUsd: Number(m.costUsd.toFixed(6)),
        sharePct: Number(((m.requests / totalReqs) * 100).toFixed(1)),
      }))
      .sort((a, b) => b.requests - a.requests);

    const hostStats = Array.from(hostMap.values())
      .map((h) => ({
        host: h.host,
        requests: h.requests,
        failures: h.failures,
        tokens: h.tokens,
        costUsd: Number(h.costUsd.toFixed(6)),
        avgLatencyMs: h.requests > 0 ? Math.round(h.latencySum / h.requests) : 0,
        successRate: h.requests > 0 ? Number((((h.requests - h.failures) / h.requests) * 100).toFixed(1)) : 100,
        lastSeenAt: h.lastTs || null,
        providers: [...h.providers],
        models: [...h.models].slice(0, 12),
      }))
      .sort((a, b) => b.requests - a.requests || String(a.host).localeCompare(String(b.host)));

    const breakdown = Array.from(breakdownMap.values())
      .map((b) => ({
        day: b.day,
        keyName: b.keyName,
        model: b.model,
        provider: b.provider,
        requests: b.requests,
        inputTokens: b.inputTokens,
        outputTokens: b.outputTokens,
        totalTokens: b.totalTokens,
        costUsd: Number(b.costUsd.toFixed(6)),
        costEstimated: b.costEstimated,
        avgLatencyMs: b.requests > 0 ? Math.round(b.latencySum / b.requests) : 0,
        successRate: b.requests > 0 ? Number(((b.successes / b.requests) * 100).toFixed(1)) : 100,
      }))
      .sort((a, b) => b.day.localeCompare(a.day) || b.requests - a.requests);

    const keyBudgets = [];
    if (config && Array.isArray(config.keys)) {
      for (const k of config.keys) {
        const cons = this.getKeyConsumption(k.id);
        const maxCost = Number(k.strategy?.max_cost) || 0;
        const maxTokensDaily = Number(k.strategy?.max_tokens_daily) || 0;
        const alertPct = Number(k.strategy?.budget_alert_pct) || config.settings?.defaultBudgetAlertPct || 80;
        const costPct = maxCost > 0 ? Math.min(100, Number(((cons.totalCostUsd / maxCost) * 100).toFixed(1))) : 0;
        const tokensPct = maxTokensDaily > 0 ? Math.min(100, Number(((cons.todayTokens / maxTokensDaily) * 100).toFixed(1))) : 0;
        keyBudgets.push({
          keyId: k.id,
          keyName: k.name,
          ...cons,
          maxCost,
          maxTokensDaily,
          alertPct,
          costPct,
          tokensPct,
          budgetAlert: (maxCost > 0 && costPct >= alertPct) || (maxTokensDaily > 0 && tokensPct >= alertPct),
        });
      }
    }

    const maxHeatCount = heatmapDays.reduce(
      (mx, d) => Math.max(mx, ...d.hours.map((h) => h.count)),
      0
    );

    return {
      summary: {
        ...summary,
        errorRate:
          cur.totalRequests > 0
            ? Number((((cur.totalRequests - cur.successCount) / cur.totalRequests) * 100).toFixed(1))
            : 0,
      },
      trendSeries,
      sparklines,
      latencyBuckets,
      hourlyHeatmap: {
        maxCount: maxHeatCount,
        days: heatmapDays,
      },
      providerComparison,
      modelShare,
      hostStats,
      breakdown,
      keyBudgets,
    };
  }

  toCsv(breakdown) {
    const header = [
      'روز',
      'کلید مجازی',
      'مدل',
      'Provider',
      'تعداد درخواست',
      'توکن ورودی',
      'توکن خروجی',
      'کل توکن',
      'هزینه تخمینی ($)',
      'میانگین تأخیر (ms)',
      'نرخ موفقیت (%)',
    ];
    const rows = [header.map(escapeCsvCell).join(',')];
    for (const r of breakdown) {
      rows.push(
        [
          r.day,
          r.keyName,
          r.model,
          r.provider,
          r.requests,
          r.inputTokens,
          r.outputTokens,
          r.totalTokens,
          r.costUsd,
          r.avgLatencyMs,
          r.successRate,
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
    return '\uFEFF' + rows.join('\n');
  }

  getAxisReport(filters = {}) {
    const ALLOWED_AXES = ['strategy', 'host', 'machine', 'consumer', 'model', 'provider', 'key', 'day', 'status'];
    const groupBy = ALLOWED_AXES.includes(filters.groupBy) ? filters.groupBy : 'machine';
    const days = Math.max(1, Math.min(365, Number(filters.days) || 30));
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const keyId = String(filters.keyId || '').trim();
    const strategyId = String(filters.strategyId || '').trim();
    const model = String(filters.model || '').trim().toLowerCase();
    const provider = String(filters.provider || '').trim().toLowerCase();
    const host = String(filters.host || '').trim().toLowerCase();
    const consumer = String(filters.consumer || '').trim().toLowerCase();
    const machine = String(filters.machine || '').trim().toLowerCase();
    const status = String(filters.status || '').trim().toLowerCase();

    const all = this.storage.readUsageRecords();
    const records = [];
    for (const r of all) {
      const ts = Date.parse(r.ts);
      if (Number.isFinite(ts) && ts < cutoff) continue;
      if (keyId && r.key_id !== keyId) continue;
      if (strategyId && r.strategy_id !== strategyId) continue;
      if (model && !String(r.model || '').toLowerCase().includes(model)) continue;
      if (provider && !String(r.provider || '').toLowerCase().includes(provider)) continue;
      if (host && !String(r.host || r.provider || '').toLowerCase().includes(host)) continue;
      if (consumer && !String(r.consumer || r.key_name || '').toLowerCase().includes(consumer)) continue;
      if (machine && !String(r.machine || r.client_ip || '').toLowerCase().includes(machine)) continue;
      if (status && status !== 'all' && r.status !== status) continue;
      records.push(r);
    }

    const axisOf = (r) => {
      switch (groupBy) {
        case 'strategy':
          return r.strategy_name || r.strategy_id || r.strategy || '-';
        case 'host':
          return r.host || r.provider || '-';
        case 'machine':
          return r.machine || r.client_ip || '-';
        case 'consumer':
          return r.consumer || r.key_name || '-';
        case 'model':
          return r.model || '-';
        case 'provider':
          return r.provider || '-';
        case 'key':
          return r.key_name || r.key_id || '-';
        case 'day': {
          const ts = Date.parse(r.ts);
          return Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : '-';
        }
        case 'status':
          return r.status || '-';
        default:
          return '-';
      }
    };

    const groups = new Map();
    for (const r of records) {
      const axisValue = String(axisOf(r) || '-');
      let g = groups.get(axisValue);
      if (!g) {
        g = { axisValue, totalRequests: 0, successCount: 0, errorCount: 0, totalTokens: 0, totalCostUsd: 0, latencySum: 0 };
        groups.set(axisValue, g);
      }
      g.totalRequests += 1;
      if (r.status === 'success') g.successCount += 1;
      else g.errorCount += 1;
      g.totalTokens += Number(r.total_tokens) || 0;
      g.totalCostUsd += Number(r.cost_usd) || 0;
      g.latencySum += Number(r.latency_ms) || 0;
    }

    const grouped = [...groups.values()]
      .map((g) => ({
        axisValue: g.axisValue,
        totalRequests: g.totalRequests,
        successCount: g.successCount,
        errorCount: g.errorCount,
        successRate: g.totalRequests > 0 ? Number(((g.successCount / g.totalRequests) * 100).toFixed(1)) : 100,
        totalTokens: g.totalTokens,
        totalCostUsd: Number(g.totalCostUsd.toFixed(6)),
        avgLatencyMs: g.totalRequests > 0 ? Math.round(g.latencySum / g.totalRequests) : 0,
      }))
      .sort((a, b) => b.totalRequests - a.totalRequests || a.axisValue.localeCompare(b.axisValue));

    const calls = records.slice(-100).reverse().map((r) => ({
      id: r.request_id || `${r.ts}_${r.model}`,
      timestamp: r.ts,
      callerMachine: r.machine || r.client_ip || '-',
      consumer: r.consumer || r.key_name || '-',
      strategyId: r.strategy_name || r.strategy_id || '-',
      fallbackFrom: r.fallback_from || null,
      host: r.host || r.provider || '-',
      model: r.model || '-',
      status: r.status || 'error',
      statusCode: r.status === 'success' ? '200' : 'ERR',
      latencyMs: r.latency_ms || 0,
      tokens: { total: Number(r.total_tokens) || 0 },
      costUsd: Number(r.cost_usd) || 0,
    }));

    const totalCostUsd = records.reduce((s, r) => s + (Number(r.cost_usd) || 0), 0);
    const totalTokens = records.reduce((s, r) => s + (Number(r.total_tokens) || 0), 0);
    const successCount = records.filter((r) => r.status === 'success').length;

    return {
      groupBy,
      days,
      generatedAt: new Date().toISOString(),
      summary: {
        totalRequests: records.length,
        successCount,
        errorCount: records.length - successCount,
        totalTokens,
        totalCostUsd: Number(totalCostUsd.toFixed(6)),
        groupsCount: grouped.length,
      },
      grouped,
      calls,
    };
  }

  axisReportCsv(report) {
    const header = [
      'GroupAxis',
      'TotalRequests',
      'SuccessCount',
      'ErrorCount',
      'SuccessRatePercent',
      'TotalTokens',
      'TotalCostUsd',
      'AvgLatencyMs',
    ];
    const rows = [header.join(',')];
    for (const g of report.grouped || []) {
      rows.push(
        [g.axisValue, g.totalRequests, g.successCount, g.errorCount, g.successRate, g.totalTokens, g.totalCostUsd, g.avgLatencyMs]
          .map(escapeCsvCell)
          .join(',')
      );
    }
    return '\uFEFF' + rows.join('\n');
  }
}
