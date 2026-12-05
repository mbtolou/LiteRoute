import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT_RETRY_POLICY } from './retry.js';

export function defaultConfig() {
  return {
    version: 1,
    setupCompleted: false,
    providers: [],
    keys: [],
    staticModels: [],
    staticHosts: [],
    strategies: [],
    settings: {
      publicUrl: '',
      assistantModel: '',
      circuitBreaker: {
        failureThreshold: 3,
        cooldownSeconds: 60,
      },
      defaultBudgetAlertPct: 80,
      retryPolicy: { ...DEFAULT_RETRY_POLICY },
      upstreamProxy: {
        enabled: false,
        url: '',
      },
    },
  };
}

export class Storage {
  constructor(options = {}) {
    const cwd = process.cwd();
    if (options.configPath) {
      const resolvedConfig = path.resolve(cwd, options.configPath);
      this.configPath = resolvedConfig;
      this.baseDir = path.dirname(resolvedConfig);
    } else {
      this.baseDir = path.resolve(cwd, options.dataDir || 'data');
      this.configPath = path.join(this.baseDir, 'config.json');
    }

    // Fixed whitelisted filenames only — never built from user input
    this.usagePath = path.join(this.baseDir, 'usage.jsonl');
    this.usersPath = path.join(this.baseDir, 'users.json');

    this.ensureDir();
    this.ensureInitialFiles();
  }

  ensureDir() {
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true, mode: 0o750 });
    }
  }

  ensureInitialFiles() {
    if (!fs.existsSync(this.configPath)) {
      this.atomicWriteJson(this.configPath, defaultConfig());
    }
    if (!fs.existsSync(this.usersPath)) {
      this.atomicWriteJson(this.usersPath, { users: [] });
    }
    if (!fs.existsSync(this.usagePath)) {
      fs.writeFileSync(this.usagePath, '', { encoding: 'utf8', mode: 0o640 });
    }
  }

  atomicWriteJson(targetPath, data) {
    this.ensureDir();
    const dir = path.dirname(targetPath);
    const base = path.basename(targetPath);
    const tmpName = `.${base}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const tmpPath = path.join(dir, tmpName);
    const content = JSON.stringify(data, null, 2) + '\n';
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
  }

  readJson(targetPath, fallback) {
    try {
      if (!fs.existsSync(targetPath)) return fallback;
      const raw = fs.readFileSync(targetPath, 'utf8');
      if (!raw.trim()) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  getConfig() {
    const cfg = this.readJson(this.configPath, defaultConfig());
    const def = defaultConfig();
    return {
      version: cfg.version || 1,
      setupCompleted: Boolean(cfg.setupCompleted),
      providers: Array.isArray(cfg.providers) ? cfg.providers : [],
      keys: Array.isArray(cfg.keys) ? cfg.keys : [],
      staticModels: Array.isArray(cfg.staticModels) ? cfg.staticModels : [],
      staticHosts: Array.isArray(cfg.staticHosts) ? cfg.staticHosts : [],
      strategies: Array.isArray(cfg.strategies) ? cfg.strategies : [],
      settings: {
        ...def.settings,
        ...(cfg.settings || {}),
        circuitBreaker: {
          ...def.settings.circuitBreaker,
          ...((cfg.settings && cfg.settings.circuitBreaker) || {}),
        },
        retryPolicy: {
          ...def.settings.retryPolicy,
          ...((cfg.settings && cfg.settings.retryPolicy) || {}),
        },
        upstreamProxy: {
          ...def.settings.upstreamProxy,
          ...((cfg.settings && cfg.settings.upstreamProxy) || {}),
        },
      },
    };
  }

  saveConfig(config) {
    this.atomicWriteJson(this.configPath, config);
  }

  getUsers() {
    const data = this.readJson(this.usersPath, { users: [] });
    return Array.isArray(data.users) ? data.users : [];
  }

  saveUsers(users) {
    this.atomicWriteJson(this.usersPath, { users });
  }

  appendUsage(record) {
    this.ensureDir();
    const line = JSON.stringify(record) + '\n';
    fs.appendFileSync(this.usagePath, line, { encoding: 'utf8', mode: 0o640 });
  }

  readUsageRecords() {
    try {
      if (!fs.existsSync(this.usagePath)) return [];
      const raw = fs.readFileSync(this.usagePath, 'utf8');
      if (!raw) return [];
      const lines = raw.split('\n');
      const records = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          records.push(JSON.parse(trimmed));
        } catch {
          // Ignore corrupted trailing line
        }
      }
      return records;
    } catch {
      return [];
    }
  }

  resetAll() {
    this.atomicWriteJson(this.configPath, defaultConfig());
    this.atomicWriteJson(this.usersPath, { users: [] });
  }
}
