import type { Express, NextFunction, Request, Response } from 'express';
import express from 'express';
import * as crypto from 'crypto';
import { prisma } from './prisma';

/**
 * Login protection. Every /api request needs a token from /api/auth/login, except the login itself
 * and the health check. Reps can only use the calls of their own app; everything else is for admins.
 */
const DAY = 86400000;
const TOKEN_DAYS = { ADMIN: 2, REP: 90 }; // reps work offline for long periods
const MIN_PASSWORD = 8;
/** Passwords printed in this public code: an admin using one must change it before anything else */
const DEFAULT_PASSWORDS = ['admin123', 'password123'];

// ---------------------------------------------------------------- passwords
const PREFIX = 'scrypt$';
const scrypt = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    crypto.scrypt(password, salt, 32, (err, key) => (err ? reject(err) : resolve(key))));

export const isPasswordHash = (value: unknown): value is string =>
  typeof value === 'string' && /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/.test(value);

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return `${PREFIX}${salt.toString('hex')}$${(await scrypt(password, salt)).toString('hex')}`;
}

/** A hash no password matches: the account needs a new password from an admin */
export const unusablePassword = () => hashPassword(crypto.randomBytes(32).toString('hex'));

const sameText = (a: string, b: string) => {
  const digest = (v: string) => crypto.createHash('sha256').update(v).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
};

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  // Plain text only exists until it is converted (at start-up, or at the first login after a script added it)
  if (!isPasswordHash(stored)) return sameText(password, stored);
  const [, salt, key] = stored.split('$');
  return crypto.timingSafeEqual(await scrypt(password, Buffer.from(salt, 'hex')), Buffer.from(key, 'hex'));
}

const newPasswordProblem = (password: string): string | null => {
  if (password.length < MIN_PASSWORD) return `The new password needs at least ${MIN_PASSWORD} characters.`;
  if (DEFAULT_PASSWORDS.includes(password.toLowerCase())) return 'Choose a password that is not a default one.';
  return null;
};

/** Runs before the server takes requests: no password stays readable in the database */
export async function secureStoredPasswords() {
  const users = await prisma.user.findMany({ select: { id: true, username: true, role: true, password: true } });
  const chosen = (process.env.ADMIN_PASSWORD || '').trim();
  let converted = 0;
  for (const u of users) {
    let password = u.password;
    // A hosted admin still on a default password gets the one set in ADMIN_PASSWORD
    if (chosen && u.role === 'ADMIN') {
      for (const d of DEFAULT_PASSWORDS) {
        if (await passwordMatches(d, u.password)) password = chosen;
      }
    }
    if (isPasswordHash(password)) continue;
    await prisma.user.update({ where: { id: u.id }, data: { password: await hashPassword(password) } });
    converted++;
  }
  if (converted) console.log(`[Auth] Secured ${converted} stored password(s)`);
}

/** Password of the first administrator on an empty database */
export async function firstAdminPassword(isHosted: boolean): Promise<string> {
  const chosen = (process.env.ADMIN_PASSWORD || '').trim();
  if (chosen) return chosen;
  if (!isHosted) return DEFAULT_PASSWORDS[0]; // on this computer only; must be changed at the first login
  const random = crypto.randomBytes(9).toString('base64url');
  console.log(`[Auth] First login: username "admin", password "${random}". Change it after logging in.`);
  return random;
}

// ---------------------------------------------------------------- tokens
interface TokenBody {
  u: string; // user id
  e: number; // expiry
  v: string; // password version: changing the password ends all older logins
  c?: 1; // must change the password first
}
export interface AuthUser { id: string; role: string; fullName: string }

let secretPromise: Promise<string> | null = null;
const secret = () => {
  secretPromise ||= (async () => {
    const key = 'auth:secret';
    const saved = await prisma.appSetting.findUnique({ where: { key } });
    if (saved) return saved.value;
    const row = await prisma.appSetting.upsert({
      where: { key }, update: {}, create: { key, value: crypto.randomBytes(32).toString('hex') }
    });
    return row.value;
  })().catch((err) => {
    secretPromise = null; // try again on the next request
    throw err;
  });
  return secretPromise;
};
const sign = async (data: string) => crypto.createHmac('sha256', await secret()).update(data).digest('base64url');
const versionOf = (hash: string) => crypto.createHash('sha256').update(hash).digest('base64url').slice(0, 16);

async function issueToken(user: { id: string; role: string; password: string }, mustChange = false) {
  const days = user.role === 'ADMIN' ? TOKEN_DAYS.ADMIN : TOKEN_DAYS.REP;
  const body: TokenBody = { u: user.id, e: Date.now() + days * DAY, v: versionOf(user.password), ...(mustChange ? { c: 1 } : {}) };
  const data = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${data}.${await sign(data)}`;
}

async function readToken(token: string) {
  const [data, signature, extra] = token.split('.');
  if (!data || !signature || extra !== undefined) return null;
  if (!sameText(signature, await sign(data))) return null;
  const body: TokenBody = JSON.parse(Buffer.from(data, 'base64url').toString());
  if (!(body.e > Date.now())) return null;
  const user = await prisma.user.findUnique({
    where: { id: body.u }, select: { id: true, role: true, status: true, fullName: true, password: true }
  });
  if (!user || user.status !== 'ACTIVE' || versionOf(user.password) !== body.v) return null;
  return { user: { id: user.id, role: user.role, fullName: user.fullName }, mustChange: body.c === 1 };
}

/** The logged-in user of this request, from the token (never from what the client says) */
export const authUser = (req: Request): AuthUser => (req as any).authUser;

// ---------------------------------------------------------------- who may call what
const ID = '[^/]+';
const REP_CALLS: Array<[string, RegExp]> = ([
  ['GET', 'settings|products|routes|orders|expenses|customers|customer-payments|lorries|reps/my-targets'],
  ['GET', `orders/${ID}|lorries/${ID}|lorries/${ID}/current-loading`],
  ['GET', `customers/${ID}/(?:orders|payments|billed-products|unpaid-bills)`],
  ['POST', `orders|customers|expenses|rep-locations|lorries/${ID}/bills|customers/${ID}/payments`],
  ['PUT', `customers/${ID}`],
  ['DELETE', `expenses/${ID}`]
] as Array<[string, string]>).map(([method, paths]) => [method, new RegExp(`^/(?:${paths})/?$`)]);

const repMayCall = (method: string, path: string) =>
  // "lorries/transfers" would otherwise look like a lorry id
  !path.startsWith('/lorries/transfers') && REP_CALLS.some(([m, re]) => m === method && re.test(path));

async function guard(req: Request, res: Response, next: NextFunction) {
  const path = req.path.replace(/\/$/, '');
  if ((req.method === 'GET' && path === '/health') || (req.method === 'POST' && path === '/auth/login')) return next();
  try {
    const header = req.headers.authorization || '';
    const session = header.startsWith('Bearer ') ? await readToken(header.slice(7)).catch(() => null) : null;
    if (!session) return res.status(401).json({ error: 'Please log in again.', code: 'LOGIN_REQUIRED' });
    (req as any).authUser = session.user;
    if (path === '/auth/change-password') return next();
    if (session.mustChange) {
      return res.status(403).json({ error: 'Change your password first.', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    if (session.user.role !== 'ADMIN' && !repMayCall(req.method, path)) {
      return res.status(403).json({ error: 'Only an administrator can do this.', code: 'ADMIN_ONLY' });
    }
    next();
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------- wrong password limits
const WINDOW = 15 * 60 * 1000;
const failures = new Map<string, { count: number; until: number }>();
const blockedMinutes = (key: string, max: number) => {
  const f = failures.get(key);
  return f && f.until > Date.now() && f.count >= max ? Math.ceil((f.until - Date.now()) / 60000) : 0;
};
const addFailure = (key: string) => {
  const now = Date.now();
  if (failures.size > 5000) for (const [k, f] of failures) if (f.until <= now) failures.delete(k);
  const f = failures.get(key);
  if (f && f.until > now) f.count++;
  else failures.set(key, { count: 1, until: now + WINDOW });
};

/** Call before any other /api route or body parser, so nothing is read or run for a stranger */
export function protectApi(app: Express) {
  // Railway puts one proxy in front; without it, X-Forwarded-For could be faked to dodge the limits
  if (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID) app.set('trust proxy', 1);
  // Passwords never leave the server, whichever route includes a user
  app.set('json replacer', (key: string, value: unknown) => (key === 'password' ? undefined : value));
  app.use('/api/auth', express.json({ limit: '10kb' }));
  app.use('/api', guard);

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const username = String(req.body?.username || '').trim();
      const password = String(req.body?.password || '').trim();
      if (!username || !password) return res.status(400).json({ error: 'Username and password are required' });

      const ipKey = `ip:${req.ip}`;
      const userKey = `${req.ip}:${username.toLowerCase()}`;
      const wait = blockedMinutes(userKey, 8) || blockedMinutes(ipKey, 40);
      if (wait) return res.status(429).json({ error: `Too many wrong passwords. Try again in ${wait} minute${wait === 1 ? '' : 's'}.` });

      const user = await prisma.user.findFirst({
        where: { username: { equals: username }, status: 'ACTIVE' },
        include: { lorry: { include: { route: true } } }
      });
      // Same work for an unknown username, so the reply time does not reveal which names exist
      const ok = user ? await passwordMatches(password, user.password) : (await hashPassword(password), false);
      if (!user || !ok) {
        addFailure(userKey);
        addFailure(ipKey);
        return res.status(401).json({ error: 'Invalid username or password' });
      }
      failures.delete(userKey);

      if (!isPasswordHash(user.password)) {
        user.password = await hashPassword(password);
        await prisma.user.update({ where: { id: user.id }, data: { password: user.password } });
      }
      const mustChangePassword = user.role === 'ADMIN' && DEFAULT_PASSWORDS.includes(password.toLowerCase());
      return res.json({
        token: await issueToken(user, mustChangePassword),
        mustChangePassword,
        user: {
          id: user.id,
          username: user.username,
          fullName: user.fullName,
          role: user.role, // 'ADMIN' | 'REP'
          phone: user.phone,
          lorryId: user.lorryId,
          lorry: user.lorry ? {
            id: user.lorry.id,
            vehicleNumber: user.lorry.vehicleNumber,
            driverName: user.lorry.driverName,
            routeId: user.lorry.routeId,
            routeName: user.lorry.route?.name || 'Assigned Route',
            routeCode: user.lorry.route?.code || ''
          } : null
        }
      });
    } catch (err: any) {
      console.error('[API Auth] Login error:', err);
      return res.status(500).json({ error: 'Authentication failed' });
    }
  });

  app.post('/api/auth/change-password', async (req: Request, res: Response) => {
    try {
      const current = String(req.body?.currentPassword || '').trim();
      const next = String(req.body?.newPassword || '').trim();
      const key = `change:${authUser(req).id}`;
      const wait = blockedMinutes(key, 8);
      if (wait) return res.status(429).json({ error: `Too many wrong passwords. Try again in ${wait} minutes.` });
      const user = await prisma.user.findUniqueOrThrow({ where: { id: authUser(req).id } });
      if (!(await passwordMatches(current, user.password))) {
        addFailure(key);
        return res.status(400).json({ error: 'The current password is not correct.' });
      }
      const problem = newPasswordProblem(next) || (next === current ? 'The new password must be different.' : null);
      if (problem) return res.status(400).json({ error: problem });
      const updated = await prisma.user.update({ where: { id: user.id }, data: { password: await hashPassword(next) } });
      return res.json({ token: await issueToken(updated) });
    } catch (err: any) {
      console.error('[API Auth] Password change error:', err);
      return res.status(500).json({ error: 'Could not change the password.' });
    }
  });
}

/** True if this admin is the only one who can still log in */
export async function isLastAdmin(id: string) {
  const admins = await prisma.user.findMany({ where: { role: 'ADMIN', status: 'ACTIVE' }, select: { id: true } });
  return admins.length === 1 && admins[0].id === id;
}
