import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import type { UserRole } from '../types.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  return (
    process.env['SESSION_SECRET']?.trim() ||
    process.env['SQL_ADMIN_PASSWORD']?.trim() ||
    process.env['SQL_PASSWORD']?.trim() ||
    EPHEMERAL_SECRET
  );
}

export interface StationTokenPayload {
  userId: number;
  uid: string;
  role: UserRole;
  exp: number;
}

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  stationToken?: StationTokenPayload;
}

export function signStationToken(userId: number, uid: string, role: UserRole): string {
  const payload: StationTokenPayload = {
    userId,
    uid,
    role,
    exp: Date.now() + 24 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `jk.${encoded}.${sig}`;
}

export function verifyStationToken(token: string): StationTokenPayload | null {
  if (!token.startsWith('jk.')) return null;
  const rest = token.slice(3);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = rest.slice(0, dotIdx);
  const sig = rest.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as StationTokenPayload;
    if (
      !parsed ||
      typeof parsed.userId !== 'number' ||
      typeof parsed.uid !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now()
    ) {
      return null;
    }
    if (parsed.role !== 'admin' && parsed.role !== 'customer') return null;
    return parsed;
  } catch {
    return null;
  }
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ ok: false, error: 'Authentication required.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ ok: false, error: 'Authentication required.' });
    return;
  }

  if (token.startsWith('jk.')) {
    const stationPayload = verifyStationToken(token);
    if (!stationPayload) {
      res.status(401).json({ ok: false, error: 'Invalid or expired session. Please sign in again.' });
      return;
    }
    req.stationToken = stationPayload;
    next();
    return;
  }

  try {
    req.user = await adminAuth.verifyIdToken(token);
    next();
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ ok: false, error: 'Invalid or expired session. Please sign in again.' });
  }
};
