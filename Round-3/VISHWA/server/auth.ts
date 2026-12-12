import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';

interface ClinicianSession {
  token: string;
  createdAt: number;
  expiresAt: number;
}

const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const activeSessions = new Map<string, ClinicianSession>();

function getEnvPasscode(): string | null {
  const raw = process.env.CLINICIAN_PASSCODE;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return null;
}

function getStoredCredential(): { password_hash: string; salt: string } | null {
  const row = db
    .prepare('SELECT password_hash, salt FROM clinician_auth WHERE id = 1')
    .get() as { password_hash: string; salt: string } | undefined;
  return row ?? null;
}

export function getAuthStatus(): { configured: boolean; source: 'env' | 'claimed' | 'unclaimed' } {
  if (getEnvPasscode()) {
    return { configured: true, source: 'env' };
  }
  if (getStoredCredential()) {
    return { configured: true, source: 'claimed' };
  }
  return { configured: false, source: 'unclaimed' };
}

export function claimFirstRunPasscode(passcode: string): { ok: boolean; error?: string } {
  const status = getAuthStatus();
  if (status.configured) {
    return { ok: false, error: 'Clinician passcode is already configured.' };
  }
  const trimmed = passcode.trim();
  if (trimmed.length < 6 || trimmed.length > 64) {
    return { ok: false, error: 'Passcode must be between 6 and 64 characters.' };
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(trimmed, salt, 64).toString('hex');

  try {
    db.prepare(
      'INSERT INTO clinician_auth (id, password_hash, salt, created_at) VALUES (1, ?, ?, ?)'
    ).run(hash, salt, new Date().toISOString());
    return { ok: true };
  } catch {
    return { ok: false, error: 'Clinician passcode has already been claimed.' };
  }
}

function verifyPasscode(passcode: string): boolean {
  const envPasscode = getEnvPasscode();
  if (envPasscode) {
    const expected = crypto.createHash('sha256').update(envPasscode).digest();
    const candidate = crypto.createHash('sha256').update(passcode.trim()).digest();
    return crypto.timingSafeEqual(expected, candidate);
  }

  const stored = getStoredCredential();
  if (!stored) {
    return false;
  }
  const candidateHash = crypto.scryptSync(passcode.trim(), stored.salt, 64);
  const storedBuf = Buffer.from(stored.password_hash, 'hex');
  if (candidateHash.length !== storedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateHash, storedBuf);
}

export function createClinicianSession(passcode: string): string | null {
  if (!verifyPasscode(passcode)) {
    return null;
  }
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  activeSessions.set(token, {
    token,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  return token;
}

export function revokeClinicianSession(token: string): void {
  activeSessions.delete(token);
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  return authHeader.slice('Bearer '.length).trim();
}

export function requireClinicianAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Clinician authentication required.' });
    return;
  }
  const session = activeSessions.get(token);
  if (!session || Date.now() > session.expiresAt) {
    if (session) activeSessions.delete(token);
    res.status(401).json({ error: 'Clinician session expired. Please sign in again.' });
    return;
  }
  next();
}
