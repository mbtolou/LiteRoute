import {
  getProviderEffectiveApis,
  mergeHostRouting,
  normalizeHostRouting,
  normalizeStringList,
} from './providers.js';

export const STRATEGY_TYPES = [
  'cheapest',
  'free_first',
  'ordered',
  'round_robin',
  'budget_aware',
  'quality_first',
  'fallback_chain',
  'latency_first',
];

export function normalizeModelStrategies(rawList = []) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const modelPattern = String(item.modelPattern || item.model || '').trim();
    if (!modelPattern) continue;
    const rawType = item.strategyType || item.type || 'ordered';
    const strategyType = STRATEGY_TYPES.includes(rawType) ? rawType : 'ordered';
    const targets = Array.isArray(item.targets)
      ? item.targets
          .map((t) => {
            if (!t || typeof t !== 'object') return null;
            const providerId = String(t.providerId || '').trim();
            const providerName = String(t.providerName || '').trim();
            const apiId = String(t.apiId || '').trim();
            if (!providerId && !providerName) return null;
            return { providerId, providerName, apiId };
          })
          .filter(Boolean)
      : [];
    out.push({
      modelPattern,
      strategyType,
      targets,
      hostRouting: normalizeHostRouting(item.hostRouting || item),
    });
  }
  return out;
}

export function normalizeApiSelections(rawList = []) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const providerId = String(item.providerId || '').trim();
    const apiId = String(item.apiId || 'primary').trim();
    if (!providerId) continue;
    const key = `${providerId}::${apiId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ providerId, apiId });
  }
  return out;
}

export function normalizeStrategyInput(raw = {}, defaultAlertPct = 80) {
  const type = STRATEGY_TYPES.includes(raw.type) ? raw.type : 'cheapest';
  const models = Array.isArray(raw.models)
    ? raw.models.map((m) => String(m).trim()).filter(Boolean)
    : typeof raw.models === 'string'
      ? raw.models
          .split(/[\n,]/)
          .map((m) => m.trim())
          .filter(Boolean)
      : [];

  return {
    name: String(raw.name || type).trim(),
    type,
    models,
    providerIds: normalizeStringList(raw.providerIds),
    apiSelections: normalizeApiSelections(raw.apiSelections),
    providerStrategyType: STRATEGY_TYPES.includes(raw.providerStrategyType) ? raw.providerStrategyType : '',
    hostRouting: normalizeHostRouting(raw.hostRouting),
    modelStrategies: normalizeModelStrategies(raw.modelStrategies),
    fallback_free: raw.fallback_free !== undefined ? Boolean(raw.fallback_free) : type === 'fallback_chain',
    max_tokens_daily: Math.max(0, Number(raw.max_tokens_daily) || 0),
    max_cost: Math.max(0, Number(raw.max_cost) || 0),
    rpm: Math.max(0, Number(raw.rpm) || 0),
    budget_alert_pct: Math.min(100, Math.max(1, Number(raw.budget_alert_pct) || defaultAlertPct)),
    ignore_client_model: Boolean(raw.ignore_client_model),
    priority: Number(raw.priority) || 1,
    // Optional strategy-level API key: overrides provider/model keys for requests
    // routed through this strategy. Empty means "fall back to lower-level keys".
    apiKey: String(raw.apiKey || '').trim(),
  };
}

export function buildModelCatalog(providers) {
  const catalog = [];
  for (const p of providers) {
    if (p.enabled === false) continue;
    const models = Array.isArray(p.models) ? p.models : [];
    for (const m of models) {
      const pCost = m.promptCostPerToken;
      const cCost = m.completionCostPerToken;
      const unitCost =
        m.isFree ? 0 : pCost !== null || cCost !== null ? ((Number(pCost) || 0) + (Number(cCost) || 0)) / 2 : null;
      catalog.push({
        modelId: m.id,
        fullId: `${p.name}/${m.id}`,
        provider: p,
        isFree: Boolean(m.isFree),
        pricingKnown: Boolean(m.pricingKnown),
        promptCostPerToken: pCost,
        completionCostPerToken: cCost,
        unitCost,
        contextLength: Number(m.contextLength) || null,
      });
    }
  }
  return catalog;
}

export function resolveSpecToCatalogEntries(spec, catalog, providers) {
  const clean = String(spec || '').trim();
  if (!clean) return [];

  // Exact match on provider/model
  if (clean.includes('/')) {
    const exact = catalog.filter((c) => c.fullId === clean);
    if (exact.length > 0) return exact;

    const slashIdx = clean.indexOf('/');
    const provName = clean.slice(0, slashIdx);
    const modelId = clean.slice(slashIdx + 1);
    const matchedProv = providers.find((p) => p.enabled !== false && p.name === provName);
    if (matchedProv && modelId) {
      const inProv = catalog.find((c) => c.provider.id === matchedProv.id && c.modelId === modelId);
      if (inProv) return [inProv];
      return [
        {
          modelId,
          fullId: `${matchedProv.name}/${modelId}`,
          provider: matchedProv,
          isFree: modelId.toLowerCase().endsWith(':free'),
          pricingKnown: modelId.toLowerCase().endsWith(':free'),
          promptCostPerToken: modelId.toLowerCase().endsWith(':free') ? 0 : null,
          completionCostPerToken: modelId.toLowerCase().endsWith(':free') ? 0 : null,
          unitCost: modelId.toLowerCase().endsWith(':free') ? 0 : null,
          contextLength: null,
        },
      ];
    }
  }

  // Match by bare modelId across catalog (or provider/model whose modelId equals spec)
  return catalog.filter((c) => c.modelId === clean || c.fullId === clean);
}

// A curated record bound to a provider keeps the model routable even when that
// provider's live listing does not include it (typical for custom endpoints).
function recordBackedCatalogEntry(specLow, providers, modelRecords) {
  const rec = (Array.isArray(modelRecords) ? modelRecords : []).find(
    (m) => String(m?.modelId || '').trim().toLowerCase() === specLow
  );
  if (!rec) return null;
  const prov = (providers || []).find((p) => p.id === rec.providerId && p.enabled !== false);
  if (!prov) return null;
  const promptCost = Number(rec.promptPricePerMillion) || 0;
  const completionCost = Number(rec.completionPricePerMillion) || 0;
  const priced = promptCost > 0 || completionCost > 0;
  const promptCostPerToken = rec.isFree ? 0 : priced ? promptCost / 1_000_000 : null;
  const completionCostPerToken = rec.isFree ? 0 : priced ? completionCost / 1_000_000 : null;
  return {
    modelId: String(rec.modelId).trim(),
    fullId: `${prov.name}/${String(rec.modelId).trim()}`,
    provider: prov,
    isFree: Boolean(rec.isFree),
    pricingKnown: Boolean(rec.isFree) || priced,
    promptCostPerToken,
    completionCostPerToken,
    unitCost:
      promptCostPerToken === null && completionCostPerToken === null
        ? null
        : ((promptCostPerToken || 0) + (completionCostPerToken || 0)) / 2,
    contextLength: Number(rec.contextLength) || null,
  };
}

function matchesPattern(pattern, modelId = '', fullId = '') {
  const pat = String(pattern || '').trim().toLowerCase();
  if (!pat) return false;
  const mLow = String(modelId || '').toLowerCase();
  const fLow = String(fullId || '').toLowerCase();
  if (fLow === pat || mLow === pat) return true;
  if (pat.includes('*')) {
    const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const re = new RegExp(`^${escaped}$`, 'i');
    return re.test(mLow) || re.test(fLow);
  }
  const mTail = mLow.includes('/') ? mLow.split('/').pop() : mLow;
  const patTail = pat.includes('/') ? pat.split('/').pop() : pat;
  if (mTail === patTail) return true;
  return mLow.includes(pat);
}

function findMatchingModelRule(modelStrategies = [], cand) {
  if (!Array.isArray(modelStrategies) || modelStrategies.length === 0) return null;
  // Prefer exact fullId, then exact modelId, then wildcard/substring
  const exactFull = modelStrategies.find((r) => String(r.modelPattern).toLowerCase() === String(cand.fullId).toLowerCase());
  if (exactFull) return exactFull;
  const exactId = modelStrategies.find((r) => String(r.modelPattern).toLowerCase() === String(cand.modelId).toLowerCase());
  if (exactId) return exactId;
  return modelStrategies.find((r) => matchesPattern(r.modelPattern, cand.modelId, cand.fullId)) || null;
}

function compareByPrice(a, b) {
  if (a.isFree && !b.isFree) return -1;
  if (!a.isFree && b.isFree) return 1;
  const costA = a.unitCost === null ? Number.POSITIVE_INFINITY : a.unitCost;
  const costB = b.unitCost === null ? Number.POSITIVE_INFINITY : b.unitCost;
  return costA - costB;
}

function getEffectiveLatencyMs(cand, usageStats = {}) {
  const sKey = cand.statsKey || cand.fullId;
  const st = usageStats[sKey] || usageStats[cand.fullId];
  if (st && st.avgLatencyMs > 0) return st.avgLatencyMs;
  if (typeof cand.provider?.lastLatencyMs === 'number' && cand.provider.lastLatencyMs > 0) {
    return cand.provider.lastLatencyMs;
  }
  return Number.POSITIVE_INFINITY;
}

function sortByStrategy(items, strategyType, { usageStats = {}, roundRobinCounters = new Map(), rrKey = 'default', remainingBudgetUsd = Infinity } = {}) {
  let ordered = [...items];
  if (ordered.length <= 1) return ordered;

  switch (strategyType) {
    case 'cheapest':
      ordered.sort((a, b) => {
        const diff = compareByPrice(a, b);
        if (diff !== 0) return diff;
        return getEffectiveLatencyMs(a, usageStats) - getEffectiveLatencyMs(b, usageStats);
      });
      break;

    case 'free_first':
      ordered.sort((a, b) => {
        if (a.isFree !== b.isFree) return a.isFree ? -1 : 1;
        const diff = compareByPrice(a, b);
        if (diff !== 0) return diff;
        return getEffectiveLatencyMs(a, usageStats) - getEffectiveLatencyMs(b, usageStats);
      });
      break;

    case 'latency_first':
      ordered.sort((a, b) => {
        const latDiff = getEffectiveLatencyMs(a, usageStats) - getEffectiveLatencyMs(b, usageStats);
        if (latDiff !== 0 && Number.isFinite(latDiff)) return latDiff;
        if (Number.isFinite(getEffectiveLatencyMs(a, usageStats)) && !Number.isFinite(getEffectiveLatencyMs(b, usageStats))) return -1;
        if (!Number.isFinite(getEffectiveLatencyMs(a, usageStats)) && Number.isFinite(getEffectiveLatencyMs(b, usageStats))) return 1;
        return compareByPrice(a, b);
      });
      break;

    case 'ordered':
    case 'fallback_chain':
      break;

    case 'round_robin': {
      const idx = roundRobinCounters.get(rrKey) || 0;
      const offset = idx % ordered.length;
      roundRobinCounters.set(rrKey, idx + 1);
      ordered = [...ordered.slice(offset), ...ordered.slice(0, offset)];
      break;
    }

    case 'weighted': {
      const idx = roundRobinCounters.get(rrKey) || 0;
      roundRobinCounters.set(rrKey, idx + 1);
      // Expand proportional slots cleanly (capped so small pools stay crisp)
      const slots = [];
      ordered.forEach((item, i) => {
        const w = Math.max(1, Math.min(10, Number(item.weight) || 1));
        for (let c = 0; c < w; c++) slots.push(i);
      });
      if (slots.length > 0) {
        const startItemIdx = slots[idx % slots.length];
        ordered = [...ordered.slice(startItemIdx), ...ordered.slice(0, startItemIdx)];
      }
      break;
    }

    case 'budget_aware': {
      const estTokens = 2000;
      const fitting = ordered.filter((c) => {
        if (c.isFree || remainingBudgetUsd === Infinity) return true;
        if (c.unitCost === null) return false;
        return c.unitCost * estTokens <= remainingBudgetUsd;
      });
      if (fitting.length > 0) {
        fitting.sort(compareByPrice);
        const others = ordered.filter((c) => !fitting.includes(c)).sort(compareByPrice);
        ordered = [...fitting, ...others];
      } else {
        ordered.sort(compareByPrice);
      }
      break;
    }

    case 'quality_first':
      ordered.sort((a, b) => {
        const sKeyA = a.statsKey || a.fullId;
        const sKeyB = b.statsKey || b.fullId;
        const statA = usageStats[sKeyA] || usageStats[a.fullId];
        const statB = usageStats[sKeyB] || usageStats[b.fullId];
        const rateA = statA ? statA.successRate : 1;
        const rateB = statB ? statB.successRate : 1;
        if (Math.abs(rateB - rateA) > 0.001) {
          return rateB - rateA;
        }
        const latDiff = getEffectiveLatencyMs(a, usageStats) - getEffectiveLatencyMs(b, usageStats);
        if (latDiff !== 0 && Number.isFinite(latDiff)) return latDiff;
        return compareByPrice(a, b);
      });
      break;

    default:
      ordered.sort(compareByPrice);
      break;
  }

  return ordered;
}

function deduplicateCandidates(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = item.candidateKey || item.fullId;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function expandCandidateApis(cand, { strategy, modelRule, modelRecord, usageStats, circuitBreaker, roundRobinCounters, remainingBudgetUsd }) {
  const prov = cand.provider;
  const allApis = getProviderEffectiveApis(prov).filter((a) => a.enabled !== false);
  if (allApis.length === 0) return [];

  // Filter by per-API allowedModels
  let eligibleApis = allApis.filter((api) => {
    if (!Array.isArray(api.allowedModels) || api.allowedModels.length === 0) return true;
    return api.allowedModels.some((pat) => matchesPattern(pat, cand.modelId, cand.fullId));
  });

  // Filter by Key-level apiSelections (if this provider has specific API selections in key.strategy)
  const keyApiSelections = (strategy.apiSelections || []).filter((s) => s.providerId === prov.id);
  if (keyApiSelections.length > 0) {
    const allowedApiIds = new Set(keyApiSelections.map((s) => s.apiId));
    const filtered = eligibleApis.filter((a) => allowedApiIds.has(a.id));
    if (filtered.length > 0) {
      eligibleApis = filtered;
    } else {
      return [];
    }
  }

  // Filter & order by Level-3 modelRule.targets if targets mention this provider
  if (modelRule && Array.isArray(modelRule.targets) && modelRule.targets.length > 0) {
    const provTargets = modelRule.targets.filter(
      (t) => t.providerId === prov.id || t.providerName === prov.name
    );
    if (provTargets.length === 0) {
      return [];
    }
    const explicitApiTargets = provTargets.filter((t) => Boolean(t.apiId));
    if (explicitApiTargets.length > 0) {
      const targetOrder = new Map(explicitApiTargets.map((t, idx) => [t.apiId, idx]));
      eligibleApis = eligibleApis
        .filter((a) => targetOrder.has(a.id))
        .sort((a, b) => targetOrder.get(a.id) - targetOrder.get(b.id));
    }
  }

  // Filter out individual API entries whose own circuit is open (when pool has multiple keys)
  if (circuitBreaker && allApis.length > 1) {
    eligibleApis = eligibleApis.filter((api) => {
      const check = circuitBreaker.canRequest(`${prov.id}:${api.id}`, `${prov.name}:${api.label}`);
      return check.allowed;
    });
  }

  if (eligibleApis.length === 0) return [];

  const expanded = eligibleApis.map((api) => {
    const mergedHostRouting = mergeHostRouting(
      prov.hostRouting,
      api.hostRouting,
      strategy.hostRouting,
      // Curated model-record routing (hosts / hostPlans / per-host keys) applies
      // above the strategy level and below the matching Level-3 rule.
      modelRecord?.hostRouting,
      modelRule?.hostRouting
    );
    return {
      ...cand,
      candidateKey: `${cand.fullId}::${api.id}`,
      statsKey: api.isPrimary ? cand.fullId : `${cand.fullId}::${api.id}`,
      apiId: api.id,
      apiLabel: api.label,
      apiKeyOverride: api.isPrimary ? null : api.apiKey,
      apiRpm: Number(api.rpm) || 0,
      weight: Number(api.weight) || 1,
      priority: Number(api.priority) || 1,
      hostRouting: mergedHostRouting,
      // The curated record wins over the provider-reported window; null means
      // "unknown" and never blocks routing.
      contextLength:
        Number(modelRecord?.contextLength) > 0 ? Number(modelRecord.contextLength) : Number(cand.contextLength) || null,
    };
  });

  // Sort APIs inside this provider using Level-1 providerStrategy (unless ordered explicitly by modelRule targets)
  const hasExplicitApiTargets =
    modelRule &&
    Array.isArray(modelRule.targets) &&
    modelRule.targets.some((t) => (t.providerId === prov.id || t.providerName === prov.name) && t.apiId);
  if (hasExplicitApiTargets) {
    return expanded;
  }

  const provStrategyType = prov.providerStrategy?.type || 'ordered';
  if (provStrategyType === 'ordered' || provStrategyType === 'fallback_chain') {
    expanded.sort((a, b) => (a.priority || 0) - (b.priority || 0));
    return expanded;
  }

  return sortByStrategy(expanded, provStrategyType, {
    usageStats,
    roundRobinCounters,
    rrKey: `prov:${prov.id}`,
    remainingBudgetUsd,
  });
}

/**
 * Pure data-driven 3-level strategy selector:
 * - Level 1: Provider & multi-API key pool (apiPool, providerStrategy, per-API hosts)
 * - Level 2: Virtual key / multi-model & cross-provider strategy (cheapest, ordered, round_robin, latency_first, budget_aware, quality_first, fallback_chain)
 * - Level 3: Same-model cross-provider/API & upstream host routing (modelStrategies + hostRouting)
 */
export function selectCandidates({
  key,
  clientModel = '',
  providers = [],
  modelRecords = [],
  usageStats = {},
  circuitBreaker = null,
  remainingBudgetUsd = Infinity,
  roundRobinCounters = new Map(),
}) {
  const strategy = key.strategy || {};
  const catalog = buildModelCatalog(providers);
  // Curated records whose model is missing from the provider listing (a custom
  // endpoint without a usable /models) still have to be routable.
  for (const rec of Array.isArray(modelRecords) ? modelRecords : []) {
    const recModel = String(rec?.modelId || '').trim().toLowerCase();
    if (!recModel) continue;
    if (catalog.some((c) => c.modelId.toLowerCase() === recModel || c.fullId.toLowerCase() === recModel)) continue;
    const extra = recordBackedCatalogEntry(recModel, providers, [rec]);
    if (extra) catalog.push(extra);
  }
  // Curated model records contribute hostRouting (hosts / plans / per-host keys)
  // to candidates whose modelId matches the record.
  const modelRecordByModelId = new Map(
    (Array.isArray(modelRecords) ? modelRecords : [])
      .filter((m) => m && m.modelId)
      .map((m) => [String(m.modelId).toLowerCase(), m])
  );
  const configuredSpecs = Array.isArray(strategy.models) ? strategy.models : [];
  const allowedProviderIds = new Set(
    [
      ...(Array.isArray(strategy.providerIds) ? strategy.providerIds : []),
      ...(Array.isArray(strategy.apiSelections) ? strategy.apiSelections.map((s) => s.providerId) : []),
    ].filter(Boolean)
  );

  let basePool = [];
  if (configuredSpecs.length > 0) {
    for (const spec of configuredSpecs) {
      basePool.push(...resolveSpecToCatalogEntries(spec, catalog, providers));
    }
    basePool = deduplicateCandidates(basePool);
  } else {
    basePool = [...catalog];
  }

  // Apply explicit providerIds / apiSelections filter when set on strategy
  if (allowedProviderIds.size > 0) {
    const filteredByProv = basePool.filter((c) => allowedProviderIds.has(c.provider.id));
    if (filteredByProv.length > 0) {
      basePool = filteredByProv;
    } else if (configuredSpecs.length === 0) {
      basePool = [];
    }
  }

  const reqModel = String(clientModel || '').trim();
  const hasExplicitClientModel = Boolean(reqModel && reqModel !== 'auto' && reqModel !== 'default');

  if (hasExplicitClientModel && !strategy.ignore_client_model) {
    const matched = resolveSpecToCatalogEntries(reqModel, catalog, providers);
    if (configuredSpecs.length > 0) {
      const allowedMatches = basePool.filter((c) => c.fullId === reqModel || c.modelId === reqModel);
      if (allowedMatches.length === 0) {
        return {
          candidates: [],
          skipped: [],
          error: {
            code: 'model_not_allowed',
            status: 400,
            message: `مدل درخواستی (${reqModel}) با فهرست مدل‌های کلید مجازی مطابقت ندارد. برای نادیده‌گرفتن مدل کلاینت، پرچم ignore_client_model را فعال کنید.`,
          },
        };
      }
      const rest = strategy.type === 'fallback_chain' ? basePool.filter((c) => !allowedMatches.includes(c)) : [];
      basePool = deduplicateCandidates([...allowedMatches, ...rest]);
    } else if (matched.length > 0) {
      const filteredMatched = allowedProviderIds.size > 0
        ? matched.filter((c) => allowedProviderIds.has(c.provider.id))
        : matched;
      basePool = deduplicateCandidates([...(filteredMatched.length > 0 ? filteredMatched : matched), ...basePool]);
    } else {
      return {
        candidates: [],
        skipped: [],
        error: {
          code: 'model_not_found',
          status: 404,
          message: `مدل درخواستی (${reqModel}) در هیچ provider فعالی یافت نشد.`,
        },
      };
    }
  }

  // Append free fallback models if fallback_chain + fallback_free
  if (strategy.type === 'fallback_chain' && strategy.fallback_free) {
    const freeCatalogModels = catalog.filter((c) => c.isFree);
    basePool = deduplicateCandidates([...basePool, ...freeCatalogModels]);
  }

  // Filter out circuit-open providers
  const healthy = [];
  const skipped = [];
  for (const cand of basePool) {
    if (circuitBreaker) {
      const check = circuitBreaker.canRequest(cand.provider.id, cand.provider.name);
      if (!check.allowed) {
        skipped.push({ candidate: cand, remainingSec: check.remainingSec });
        continue;
      }
    }
    healthy.push(cand);
  }

  if (healthy.length === 0) {
    return { candidates: [], skipped, error: null };
  }

  // Level 2: Order base (provider, model) candidates according to Key Strategy
  let orderedModels = sortByStrategy(healthy, strategy.type, {
    usageStats,
    roundRobinCounters,
    rrKey: key.id,
    remainingBudgetUsd,
  });

  // Level 1 + Level 3: Expand multi-API pool & apply per-model host/provider strategies
  const modelStrategies = Array.isArray(strategy.modelStrategies) ? strategy.modelStrategies : [];
  let expandedAll = [];

  if (modelStrategies.length === 0) {
    for (const cand of orderedModels) {
      expandedAll.push(
        ...expandCandidateApis(cand, {
          strategy,
          modelRule: null,
          modelRecord: modelRecordByModelId.get(String(cand.modelId || '').toLowerCase()) || null,
          usageStats,
          circuitBreaker,
          roundRobinCounters,
          remainingBudgetUsd,
        })
      );
    }
  } else {
    // Preserve model priority groups, applying Level-3 rule ordering within matching model groups
    const processedGroups = new Set();
    for (const cand of orderedModels) {
      const rule = findMatchingModelRule(modelStrategies, cand);
      if (!rule) {
        if (processedGroups.has(cand.fullId)) continue;
        processedGroups.add(cand.fullId);
        expandedAll.push(
          ...expandCandidateApis(cand, {
            strategy,
            modelRule: null,
            modelRecord: modelRecordByModelId.get(String(cand.modelId || '').toLowerCase()) || null,
            usageStats,
            circuitBreaker,
            roundRobinCounters,
            remainingBudgetUsd,
          })
        );
        continue;
      }

      const groupKey = `rule:${rule.modelPattern}:${cand.modelId}`;
      if (processedGroups.has(groupKey)) continue;
      processedGroups.add(groupKey);

      const groupMembers = orderedModels.filter(
        (m) => m.modelId === cand.modelId || findMatchingModelRule(modelStrategies, m) === rule
      );

      let orderedMembers = [...groupMembers];
      if (Array.isArray(rule.targets) && rule.targets.length > 0) {
        const orderIdx = new Map();
        rule.targets.forEach((t, idx) => {
          const keyId = t.providerId || t.providerName;
          if (!orderIdx.has(keyId)) orderIdx.set(keyId, idx);
        });
        orderedMembers = orderedMembers
          .filter((m) => orderIdx.has(m.provider.id) || orderIdx.has(m.provider.name))
          .sort((a, b) => {
            const ia = orderIdx.get(a.provider.id) ?? orderIdx.get(a.provider.name) ?? 999;
            const ib = orderIdx.get(b.provider.id) ?? orderIdx.get(b.provider.name) ?? 999;
            return ia - ib;
          });
      }

      const groupExpanded = [];
      for (const gm of orderedMembers) {
        groupExpanded.push(
          ...expandCandidateApis(gm, {
            strategy,
            modelRule: rule,
            modelRecord: modelRecordByModelId.get(String(gm.modelId || '').toLowerCase()) || null,
            usageStats,
            circuitBreaker,
            roundRobinCounters,
            remainingBudgetUsd,
          })
        );
      }

      const sortedGroupExpanded =
        rule.strategyType && rule.strategyType !== 'ordered' && rule.strategyType !== 'fallback_chain'
          ? sortByStrategy(groupExpanded, rule.strategyType, {
              usageStats,
              roundRobinCounters,
              rrKey: `${key.id}:model:${rule.modelPattern}`,
              remainingBudgetUsd,
            })
          : groupExpanded;

      expandedAll.push(...sortedGroupExpanded);
    }
  }

  return { candidates: deduplicateCandidates(expandedAll), skipped, error: null };
}

