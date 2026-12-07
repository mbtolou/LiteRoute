import crypto from 'node:crypto';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = 'lr_session';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
  if (!password || !storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derived.length) return false;
    return crypto.timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

export function maskMasterKey(key) {
  if (!key) return '';
  if (key.length <= 12) return '••••' + key.slice(-4);
  return `${key.slice(0, 8)}...••••${key.slice(-4)}`;
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) {
      try {
        cookies[name] = decodeURIComponent(val);
      } catch {
        cookies[name] = val;
      }
    }
  }
  return cookies;
}

function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class AuthManager {
  constructor(storage, options = {}) {
    this.storage = storage;
    this.masterKey =
      options.masterKey ||
      process.env.LITEROUTE_MASTER_KEY ||
      `sk-lr-master-${crypto.randomBytes(20).toString('hex')}`;
    this.sessions = new Map();
    this._rateBuckets = new Map();

    // Optional env-configured initial admin password
    const envAdminPass = process.env.LITEROUTE_ADMIN_PASS;
    if (envAdminPass && envAdminPass.trim().length >= 4) {
      const users = this.storage.getUsers();
      const hasAdmin = users.some((u) => u.role === 'admin');
      if (!hasAdmin) {
        users.push({
          username: 'admin',
          role: 'admin',
          passwordHash: hashPassword(envAdminPass.trim()),
          createdAt: new Date().toISOString(),
        });
        this.storage.saveUsers(users);
      }
    }
  }

  getMasterKey() {
    return this.masterKey;
  }

  getMaskedMasterKey() {
    return maskMasterKey(this.masterKey);
  }

  hasAnyUsers() {
    return this.storage.getUsers().length > 0;
  }

  listUsersSafe() {
    return this.storage.getUsers().map((u) => ({
      username: u.username,
      role: u.role,
      createdAt: u.createdAt,
    }));
  }

  createUser({ username, password, role = 'viewer' }) {
    const cleanUsername = String(username || '').trim();
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(cleanUsername)) {
      throw new Error('نام کاربری باید بین ۳ تا ۳۲ کاراکتر (حروف انگلیسی، عدد، نقطه یا خط تیره) باشد.');
    }
    if (typeof password !== 'string' || password.length < 6) {
      throw new Error('رمز عبور باید حداقل ۶ کاراکتر باشد.');
    }
    if (role !== 'admin' && role !== 'viewer') {
      throw new Error('نقش کاربر فقط می‌تواند admin یا viewer باشد.');
    }

    const users = this.storage.getUsers();
    if (users.some((u) => u.username.toLowerCase() === cleanUsername.toLowerCase())) {
      throw new Error('این نام کاربری قبلاً ثبت شده است.');
    }

    const user = {
      username: cleanUsername,
      role,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    this.storage.saveUsers(users);
    return { username: user.username, role: user.role, createdAt: user.createdAt };
  }

  deleteUser(username, actingUsername) {
    const users = this.storage.getUsers();
    const target = users.find((u) => u.username === username);
    if (!target) {
      throw new Error('کاربر مورد نظر یافت نشد.');
    }
    if (target.username === actingUsername) {
      throw new Error('امکان حذف حساب کاربری فعلی خودتان وجود ندارد.');
    }
    if (target.role === 'admin' && users.filter((u) => u.role === 'admin').length <= 1) {
      throw new Error('حداقل یک کاربر با نقش admin باید باقی بماند.');
    }
    const next = users.filter((u) => u.username !== username);
    this.storage.saveUsers(next);
    // Invalidate sessions for deleted user
    for (const [tok, sess] of this.sessions.entries()) {
      if (sess.username === username) {
        this.sessions.delete(tok);
      }
    }
  }

  createSession(user) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    this.sessions.set(token, {
      username: user.username,
      role: user.role,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
    });
    return token;
  }

  getSession(token) {
    if (!token) return null;
    const sess = this.sessions.get(token);
    if (!sess) return null;
    if (Date.now() > sess.expiresAt) {
      this.sessions.delete(token);
      return null;
    }
    return sess;
  }

  destroySession(token) {
    if (token) this.sessions.delete(token);
  }

  authenticateCredentials({ username, password, masterKey }) {
    if (masterKey && typeof masterKey === 'string') {
      if (safeTimingEqual(masterKey.trim(), this.masterKey)) {
        return { username: 'master', role: 'admin', via: 'master_key' };
      }
      return null;
    }
    if (!username || !password) return null;
    const users = this.storage.getUsers();
    const user = users.find((u) => u.username.toLowerCase() === String(username).trim().toLowerCase());
    if (!user) return null;
    if (!verifyPassword(String(password), user.passwordHash)) return null;
    return { username: user.username, role: user.role, via: 'password' };
  }

  buildSetCookieHeader(req, token, clear = false) {
    const isHttps =
      req.secure ||
      String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';

    if (clear) {
      const base = `${COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0`;
      return isHttps ? `${base}; Secure; SameSite=None; Partitioned` : `${base}; SameSite=Strict`;
    }

    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    const base = `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Max-Age=${maxAgeSec}`;
    // In HTTPS iframe preview (e.g. Cloud Run), SameSite=None; Secure; Partitioned keeps HttpOnly session working;
    // on local HTTP, strict SameSite=Strict is enforced as specified.
    return isHttps ? `${base}; Secure; SameSite=None; Partitioned` : `${base}; SameSite=Strict`;
  }

  resolveRequestUser(req) {
    // 1. Check x-master-key or Authorization: Bearer <masterKey|sessionToken>
    const headerMaster = req.headers['x-master-key'];
    if (typeof headerMaster === 'string' && safeTimingEqual(headerMaster.trim(), this.masterKey)) {
      return { username: 'master', role: 'admin', authType: 'master' };
    }

    const authHeader = req.headers['authorization'];
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const bearer = authHeader.slice(7).trim();
      if (safeTimingEqual(bearer, this.masterKey)) {
        return { username: 'master', role: 'admin', authType: 'master' };
      }
      const sess = this.getSession(bearer);
      if (sess) {
        return { username: sess.username, role: sess.role, authType: 'bearer_session', token: bearer };
      }
    }

    // 2. Check HttpOnly cookie session
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[COOKIE_NAME];
    if (cookieToken) {
      const sess = this.getSession(cookieToken);
      if (sess) {
        return { username: sess.username, role: sess.role, authType: 'cookie', token: cookieToken };
      }
    }

    return null;
  }

  checkRateLimit(bucket, { max, windowMs }) {
    const now = Date.now();
    const arr = (this._rateBuckets.get(bucket) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      this._rateBuckets.set(bucket, arr);
      return { ok: false, retryAfterSec: Math.ceil((arr[0] + windowMs - now) / 1000) };
    }
    arr.push(now);
    this._rateBuckets.set(bucket, arr);
    return { ok: true, retryAfterSec: 0 };
  }

  countRateLimit(bucket, windowMs = 15 * 60 * 1000) {
    const now = Date.now();
    return (this._rateBuckets.get(bucket) || []).filter((t) => now - t < windowMs).length;
  }

  resetRateLimit(bucket) {
    this._rateBuckets.delete(bucket);
  }

  verifyCsrfIfCookie(req, user) {
    if (!user || user.authType !== 'cookie') return true;
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;

    // A custom header cannot be attached to a cross-origin browser request
    // without a CORS preflight, so its presence is a same-origin signal.
    if (req.headers['x-requested-with'] === 'LiteRoute') return true;
    const origin = req.headers.origin;
    if (!origin) return false; // non-browser request with a cookie but no CSRF signal
    try {
      const originHost = new URL(origin).host;
      const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      return originHost === expectedHost;
    } catch {
      return false;
    }
  }

  requireAuth() {
    return (req, res, next) => {
      const user = this.resolveRequestUser(req);
      if (!user) {
        return res.status(401).json({
          error: {
            code: 'unauthorized',
            message: 'احراز هویت الزامی است. لطفاً وارد شوید یا کلید Master معتبر ارسال کنید.',
          },
        });
      }
      if (!this.verifyCsrfIfCookie(req, user)) {
        return res.status(403).json({
          error: {
            code: 'csrf_rejected',
            message: 'درخواست نامعتبر است (بررسی مبدأ ناموفق بود).',
          },
        });
      }
      req.user = user;
      next();
    };
  }

  requireAdmin() {
    return (req, res, next) => {
      if (!req.user) {
        return res.status(401).json({
          error: {
            code: 'unauthorized',
            message: 'احراز هویت الزامی است.',
          },
        });
      }
      if (req.user.role !== 'admin') {
        return res.status(403).json({
          error: {
            code: 'forbidden',
            message: 'دسترسی کافی ندارید. این عملیات فقط برای نقش admin مجاز است.',
          },
        });
      }
      next();
    };
  }
}
