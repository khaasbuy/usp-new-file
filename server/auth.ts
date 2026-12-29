import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from './db';

const SESSION_DURATION_HOURS = 24;

export interface AuthenticatedUser {
  id: number;
  username: string;
  full_name: string;
  email: string;
  role_id: number;
  role_name: string;
  permissions: string[];
  is_active: number;
  last_login_at: string | null;
  created_at: string;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
      sessionTokenHash?: string;
    }
  }
}

export function hashPassword(password: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, storedHash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(storedHash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(userId: number): string {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_DURATION_HOURS * 60 * 60 * 1000).toISOString();

  // Prune expired sessions opportunistically
  db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(new Date().toISOString());
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)`
  ).run(tokenHash, userId, expiresAt);

  return rawToken;
}

export function revokeSession(tokenHash: string): void {
  const db = getDb();
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}

export function revokeUserSessions(userId: number): void {
  const db = getDb();
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
}

export function loadUserWithPermissions(userId: number): AuthenticatedUser | null {
  const db = getDb();
  const userRow = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.email, u.role_id, r.name AS role_name,
              u.is_active, u.last_login_at, u.created_at
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`
    )
    .get(userId);

  if (!userRow) return null;

  const permRows = db
    .prepare(
      `SELECT p.code
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = ?
       ORDER BY p.code ASC`
    )
    .all(Number(userRow.role_id));

  return {
    id: Number(userRow.id),
    username: String(userRow.username),
    full_name: String(userRow.full_name),
    email: String(userRow.email),
    role_id: Number(userRow.role_id),
    role_name: String(userRow.role_name),
    permissions: permRows.map((p) => String(p.code)),
    is_active: Number(userRow.is_active),
    last_login_at: userRow.last_login_at ? String(userRow.last_login_at) : null,
    created_at: String(userRow.created_at),
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const rawToken = match[1].trim();
  const tokenHash = hashSessionToken(rawToken);
  const db = getDb();

  const session = db
    .prepare(`SELECT user_id, expires_at FROM sessions WHERE token_hash = ?`)
    .get(tokenHash);

  if (!session || String(session.expires_at) <= new Date().toISOString()) {
    if (session) {
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
    }
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }

  const user = loadUserWithPermissions(Number(session.user_id));
  if (!user || user.is_active !== 1) {
    res.status(403).json({ error: 'Account is disabled or unavailable' });
    return;
  }

  req.authUser = user;
  req.sessionTokenHash = tokenHash;
  next();
}

export function requirePermission(permissionCode: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (user.role_name === 'Administrator' || user.permissions.includes(permissionCode)) {
      next();
      return;
    }
    res.status(403).json({ error: `Permission denied: requires ${permissionCode}` });
  };
}

export function requireAnyPermission(permissionCodes: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (
      user.role_name === 'Administrator' ||
      permissionCodes.some((code) => user.permissions.includes(code))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: `Permission denied: requires one of ${permissionCodes.join(', ')}` });
  };
}

/**
 * Optionally provisions or updates the env-configured Administrator account when ADMIN_PASSWORD is set.
 */
export function syncEnvAdminAccount(): void {
  const envPassword = process.env.ADMIN_PASSWORD?.trim();
  if (!envPassword) return;

  const envUsername = (process.env.ADMIN_USERNAME?.trim() || 'admin').toLowerCase();
  const db = getDb();
  const adminRole = db.prepare(`SELECT id FROM roles WHERE name = 'Administrator'`).get();
  if (!adminRole) return;

  const { hash, salt } = hashPassword(envPassword);
  const existing = db.prepare(`SELECT id FROM users WHERE lower(username) = ?`).get(envUsername);
  if (existing) {
    db.prepare(
      `UPDATE users SET password_hash = ?, password_salt = ?, role_id = ?, is_active = 1, updated_at = datetime('now') WHERE id = ?`
    ).run(hash, salt, Number(adminRole.id), Number(existing.id));
  } else {
    db.prepare(
      `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active)
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    ).run(envUsername, 'System Administrator', '', hash, salt, Number(adminRole.id));
  }
}
