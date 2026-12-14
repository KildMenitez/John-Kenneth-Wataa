import 'dotenv/config';
import express from 'express';
import type { Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { adminAuth } from './src/lib/firebase-admin.ts';
import { onStationSync, startPostgresSyncListener } from './src/lib/realtime.ts';
import {
  requireAuth,
  signStationToken,
  verifyStationToken,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  answerJohnKenFromDb,
  changeCustomerPassword,
  deleteCustomerRecord,
  deleteOnlineOrder,
  formatNowParts,
  getAllCustomersForExport,
  getAuthStatus,
  getOrCreateUser,
  getStateForUser,
  getStationRevision,
  getUserById,
  loginStationAccount,
  placeCustomerOrder,
  PRICE_PER_GALLON,
  recordStationSale,
  registerCustomerAccount,
  setupFirstAdmin,
  setupFirstAdminPublic,
  StationValidationError,
  submitOrderFeedback,
  switchUserRoleToCustomer,
  toPublicAccount,
  unlockAdminAccess,
  updateCustomerProfile,
  updateOnlineOrderStatus,
  updateUserTheme,
  type DbUserRow,
} from './src/db/station.ts';
import type { ApkInfo, HistoryEntry } from './src/types.ts';

const PORT = 3000;
const DATA_DIR = path.resolve(process.cwd(), 'data');
const APK_DIR = path.resolve(DATA_DIR, 'apk');
const APK_FILE = path.resolve(APK_DIR, 'app-package.bin');
const LEGACY_APK_FILE = path.resolve(APK_DIR, 'app-release.apk');
const APK_META_FILE = path.resolve(APK_DIR, 'apk_meta.json');
const APK_CHUNKS_DIR = path.resolve(DATA_DIR, 'apk_chunks');
const APK_CHUNK_SIZE = 512 * 1024;
const MAX_APK_BYTES = 250 * 1024 * 1024;

interface StationRequest extends AuthRequest {
  dbUser?: DbUserRow;
}

function handleRouteError(res: Response, err: unknown) {
  if (err instanceof StationValidationError) {
    res.status(err.status).json({ ok: false, error: err.message });
    return;
  }
  console.error('Route error:', err);
  res.status(500).json({ ok: false, error: 'Server error. Please try again later.' });
}

async function attachDbUser(req: StationRequest, res: Response, next: NextFunction) {
  try {
    if (req.stationToken) {
      const user = await getUserById(req.stationToken.userId);
      if (!user || user.uid !== req.stationToken.uid) {
        res.status(401).json({ ok: false, error: 'Session expired. Please sign in again.' });
        return;
      }
      req.dbUser = user;
      next();
      return;
    }

    if (!req.user?.uid) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    req.dbUser = await getOrCreateUser(
      req.user.uid,
      req.user.email ?? '',
      typeof req.user.name === 'string' ? req.user.name : undefined
    );
    next();
  } catch (err) {
    handleRouteError(res, err);
  }
}

function requireAdmin(req: StationRequest, res: Response, next: NextFunction) {
  if (!req.dbUser || req.dbUser.role !== 'admin') {
    res.status(403).json({ ok: false, error: 'Admin access required.' });
    return;
  }
  next();
}

function requireCustomer(req: StationRequest, res: Response, next: NextFunction) {
  if (!req.dbUser || req.dbUser.role !== 'customer') {
    res.status(403).json({ ok: false, error: 'Customer access required.' });
    return;
  }
  next();
}

function csvEscape(val: string): string {
  if (val.includes(',') || val.includes('"') || val.includes('\n')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

function resolveHostedPackagePath(): string | null {
  if (fs.existsSync(APK_FILE)) return APK_FILE;
  if (fs.existsSync(LEGACY_APK_FILE)) return LEGACY_APK_FILE;
  return null;
}

function getApkInfo(): ApkInfo {
  try {
    const pkgPath = resolveHostedPackagePath();
    if (!pkgPath) {
      return { available: false, fileName: null, sizeBytes: 0, updatedAt: null };
    }
    const stat = fs.statSync(pkgPath);
    let fileName = 'JKWaterStation.apk';
    let updatedAt = stat.mtime.toISOString();
    if (fs.existsSync(APK_META_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(APK_META_FILE, 'utf8')) as Partial<ApkInfo>;
      if (typeof parsed.fileName === 'string' && parsed.fileName.trim()) {
        fileName = parsed.fileName.trim();
      }
      if (typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()) {
        updatedAt = parsed.updatedAt.trim();
      }
    }
    return {
      available: true,
      fileName,
      sizeBytes: stat.size,
      updatedAt,
    };
  } catch {
    return { available: false, fileName: null, sizeBytes: 0, updatedAt: null };
  }
}

function safeUploadDir(uploadId: string): string | null {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) return null;
  const resolved = path.resolve(APK_CHUNKS_DIR, uploadId);
  if (!resolved.startsWith(APK_CHUNKS_DIR + path.sep)) return null;
  return resolved;
}

function sanitizeApkDisplayName(raw: string): string {
  const base = path.basename(raw || 'JKWaterStation.zip').replace(/[^a-zA-Z0-9._-]/g, '_');
  const lower = base.toLowerCase();
  if (lower.endsWith('.apk') || lower.endsWith('.zip')) return base;
  return `${base}.zip`;
}

async function verifySocketToken(token: string): Promise<boolean> {
  if (!token) return false;
  if (token.startsWith('jk.')) {
    const payload = verifyStationToken(token);
    if (!payload) return false;
    const user = await getUserById(payload.userId);
    return Boolean(user && user.uid === payload.uid);
  }
  try {
    await adminAuth.verifyIdToken(token);
    return true;
  } catch {
    return false;
  }
}

async function startServer() {
  const app = express();
  app.set('etag', false);
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
    next();
  });

  // Auth status (checks lazily on incoming request)
  app.get('/api/auth/status', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const status = await getAuthStatus();
      res.json({ ok: true, needsAdminSetup: status.needsAdminSetup });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Current authenticated session (Firebase ID token verified + atomic user upsert)
  app.get('/api/auth/session', requireAuth, attachDbUser, async (req: StationRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const user = req.dbUser!;
      const status = await getAuthStatus();
      const role = user.role === 'admin' ? 'admin' : 'customer';
      res.json({
        ok: true,
        role,
        needsAdminSetup: status.needsAdminSetup,
        account: toPublicAccount(user),
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Classic Username/Gmail + Password login (backed by Cloud SQL + scrypt)
  app.post('/api/login', async (req, res) => {
    try {
      const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const { role, user } = await loginStationAccount(identifier, password);
      const token = signStationToken(user.id, user.uid, role);
      res.json({
        ok: true,
        role,
        token,
        account: role === 'customer' ? toPublicAccount(user) : undefined,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // New customer account registration (backed by Cloud SQL + scrypt)
  app.post('/api/register', async (req, res) => {
    try {
      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
      const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const gmail = typeof req.body?.gmail === 'string' ? req.body.gmail.trim() : '';
      const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
      const address = typeof req.body?.address === 'string' ? req.body.address.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      const created = await registerCustomerAccount({
        fullName,
        username,
        gmail,
        phone,
        address,
        password,
      });
      const token = signStationToken(created.id, created.uid, 'customer');
      res.json({
        ok: true,
        role: 'customer',
        token,
        account: toPublicAccount(created),
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // First-time owner claim (works directly from Sign In screen or with Google session)
  app.post('/api/auth/setup-admin', async (req: StationRequest, res) => {
    try {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const confirmPassword =
        typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        await new Promise<void>((resolve, reject) => {
          requireAuth(req, res, (err?: unknown) => {
            if (err) reject(err);
            else resolve();
          });
        });
        if (res.headersSent) return;
        const uid = req.stationToken?.uid ?? req.user?.uid;
        if (uid) {
          await setupFirstAdmin(uid, password, confirmPassword);
          const updated = req.stationToken
            ? await getUserById(req.stationToken.userId)
            : await getOrCreateUser(
                req.user!.uid,
                req.user!.email ?? '',
                typeof req.user!.name === 'string' ? req.user!.name : undefined
              );
          res.json({
            ok: true,
            role: 'admin',
            token: req.stationToken
              ? signStationToken(updated!.id, updated!.uid, 'admin')
              : undefined,
            account: updated ? toPublicAccount(updated) : null,
          });
          return;
        }
      }

      const adminUser = await setupFirstAdminPublic(password, confirmPassword);
      const token = signStationToken(adminUser.id, adminUser.uid, 'admin');
      res.json({
        ok: true,
        role: 'admin',
        token,
        account: null,
      });
    } catch (err) {
      if (!res.headersSent) {
        handleRouteError(res, err);
      }
    }
  });

  // Unlock admin portal for an authenticated user using the station admin password
  app.post('/api/auth/admin-access', requireAuth, attachDbUser, async (req: StationRequest, res) => {
    try {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!password) {
        res.status(400).json({ ok: false, error: 'Please enter the station admin password.' });
        return;
      }
      await unlockAdminAccess(req.dbUser!.uid, password);
      const updated = (await getUserById(req.dbUser!.id))!;
      res.json({
        ok: true,
        role: 'admin',
        token: req.stationToken ? signStationToken(updated.id, updated.uid, 'admin') : undefined,
        account: toPublicAccount(updated),
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Allow an admin to switch back to customer view
  app.post(
    '/api/auth/switch-customer',
    requireAuth,
    attachDbUser,
    requireAdmin,
    async (req: StationRequest, res) => {
      try {
        await switchUserRoleToCustomer(req.dbUser!.uid);
        const updated = (await getUserById(req.dbUser!.id))!;
        res.json({
          ok: true,
          role: 'customer',
          token: req.stationToken
            ? signStationToken(updated.id, updated.uid, 'customer')
            : undefined,
          account: toPublicAccount(updated),
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Protected revision polling
  app.get('/api/rev', requireAuth, attachDbUser, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const rev = await getStationRevision();
      res.json({ rev });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Protected state endpoint (role-scoped)
  app.get('/api/state', requireAuth, attachDbUser, async (req: StationRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const state = await getStateForUser(req.dbUser!);
      res.json(state);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Admin POS Sale
  app.post('/api/pos/sale', requireAuth, attachDbUser, requireAdmin, async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const roundUnits = Math.max(0, Math.floor(Number(req.body?.roundUnits) || 0));
      const slimUnits = Math.max(0, Math.floor(Number(req.body?.slimUnits) || 0));
      const cash = Math.max(0, Number(req.body?.cash) || 0);

      const items = roundUnits + slimUnits;
      const total = items * PRICE_PER_GALLON;

      if (!name || items <= 0) {
        res.status(400).json({ ok: false, error: 'Enter customer name and at least 1 gallon.' });
        return;
      }
      if (cash < total) {
        res.status(400).json({ ok: false, error: 'Insufficient cash tendered.' });
        return;
      }

      await recordStationSale(name, roundUnits, slimUnits, cash, null);
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Customer Place Online Order
  app.post(
    '/api/orders/place',
    requireAuth,
    attachDbUser,
    requireCustomer,
    async (req: StationRequest, res) => {
      try {
        const qR = Math.max(0, Math.floor(Number(req.body?.roundQty) || 0));
        const qS = Math.max(0, Math.floor(Number(req.body?.slimQty) || 0));
        const fulfillment = req.body?.fulfillment === 'Pick-up' ? 'Pick-up' : 'Delivery';
        const address = typeof req.body?.address === 'string' ? req.body.address.trim() : '';
        const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
        const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';

        const items = qR + qS;
        if (items <= 0) {
          res.status(400).json({ ok: false, error: 'Please select at least 1 gallon to order.' });
          return;
        }
        if (!phone) {
          res.status(400).json({ ok: false, error: 'Please enter your contact phone number.' });
          return;
        }
        if (fulfillment === 'Delivery' && !address) {
          res.status(400).json({ ok: false, error: 'Please enter your delivery address.' });
          return;
        }

        await placeCustomerOrder(req.dbUser!, {
          roundQty: qR,
          slimQty: qS,
          fulfillment,
          address,
          phone,
          note,
        });
        res.json({ ok: true });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Update Order Status (Admin or owning Customer for Pending->Cancelled)
  app.post('/api/orders/status', requireAuth, attachDbUser, async (req: StationRequest, res) => {
    try {
      const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
      const newStatus = typeof req.body?.status === 'string' ? req.body.status.trim() : '';
      const result = await updateOnlineOrderStatus(req.dbUser!, orderId, newStatus);
      res.json({ ok: true, ...result });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Delete Online Order (Admin only, works for any status including Completed/Cancelled)
  app.post('/api/orders/delete', requireAuth, attachDbUser, requireAdmin, async (req, res) => {
    try {
      const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
      if (!orderId) {
        res.status(400).json({ ok: false, error: 'Order ID is required.' });
        return;
      }
      await deleteOnlineOrder(orderId);
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Submit Customer Feedback for a Completed Order
  app.post(
    '/api/orders/feedback',
    requireAuth,
    attachDbUser,
    requireCustomer,
    async (req: StationRequest, res) => {
      try {
        const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
        const rating = Math.floor(Number(req.body?.rating) || 0);
        const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
        await submitOrderFeedback(req.dbUser!, orderId, rating, comment);
        res.json({ ok: true });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Delete Customer Record (Admin only)
  app.post('/api/customers/delete', requireAuth, attachDbUser, requireAdmin, async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name) {
        res.status(400).json({ ok: false, error: 'Customer name is required.' });
        return;
      }
      await deleteCustomerRecord(name);
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Profile Update
  app.post(
    '/api/profile/update',
    requireAuth,
    attachDbUser,
    async (req: StationRequest, res) => {
      try {
        const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
        const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
        const gmail = typeof req.body?.gmail === 'string' ? req.body.gmail.trim() : '';
        const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
        const address = typeof req.body?.address === 'string' ? req.body.address.trim() : '';

        if (!fullName || !username || !gmail || !phone || !address) {
          res.status(400).json({ ok: false, error: 'All profile fields are required.' });
          return;
        }

        const updatedAccount = await updateCustomerProfile(req.dbUser!, {
          fullName,
          username,
          gmail,
          phone,
          address,
        });
        res.json({ ok: true, account: updatedAccount });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Customer Password Change
  app.post(
    '/api/profile/password',
    requireAuth,
    attachDbUser,
    async (req: StationRequest, res) => {
      try {
        const currPass = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
        const newPass = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
        const confPass = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
        await changeCustomerPassword(req.dbUser!.id, currPass, newPass, confPass);
        res.json({ ok: true });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Theme Preference
  app.post(
    '/api/profile/theme',
    requireAuth,
    attachDbUser,
    async (req: StationRequest, res) => {
      try {
        const theme = req.body?.theme === 'dark' ? 'dark' : 'light';
        await updateUserTheme(req.dbUser!.id, theme);
        res.json({ ok: true });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // JohnKen Station Assistant (Admin only)
  app.post('/api/johnken', requireAuth, attachDbUser, requireAdmin, async (req, res) => {
    try {
      const query = typeof req.body?.query === 'string' ? req.body.query : '';
      const answer = await answerJohnKenFromDb(query);
      res.json({ ok: true, answer });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Exports (Authenticated)
  app.get('/api/export/excel', requireAuth, attachDbUser, requireAdmin, async (_req, res) => {
    try {
      const activeCustomers = await getAllCustomersForExport();
      const lines = ['Name,Round,Slim,Total Amount,Cash Tendered,Total Change'];
      for (const c of activeCustomers) {
        lines.push(
          [
            csvEscape(c.name),
            c.roundCount,
            c.slimCount,
            c.totalAmountSpent.toFixed(2),
            c.totalCashTendered.toFixed(2),
            c.totalChangeReceived.toFixed(2),
          ].join(',')
        );
      }
      res.setHeader('Content-Type', 'text/csv; charset=UTF-8');
      res.setHeader('Content-Disposition', 'attachment; filename="JK_Water_Report.csv"');
      res.send(lines.join('\n'));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/export/notepad', requireAuth, attachDbUser, requireAdmin, async (_req, res) => {
    try {
      const activeCustomers = await getAllCustomersForExport();
      const generated = formatNowParts().dateTime;
      const chunks = [`JK WATER STATION LOG\nGenerated: ${generated}\n`];
      for (const c of activeCustomers) {
        chunks.push(
          `Name: ${c.name}\nRound: ${c.roundCount}\nSlim: ${c.slimCount}\nTotal: PHP ${c.totalAmountSpent.toFixed(2)}\n------------------------`
        );
      }
      res.setHeader('Content-Type', 'text/plain; charset=UTF-8');
      res.setHeader('Content-Disposition', 'attachment; filename="JK_Water_Log.txt"');
      res.send(chunks.join('\n'));
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get(
    '/api/export/customer',
    requireAuth,
    attachDbUser,
    requireCustomer,
    async (req: StationRequest, res) => {
      try {
        const user = req.dbUser!;
        const state = await getStateForUser(user);
        const record = state.activeCustomers[0];

        const myHist: HistoryEntry[] = [];
        for (const o of state.customerOrders) {
          if (o.status !== 'Completed') {
            myHist.push({
              name: o.customerName,
              items: o.items,
              roundQty: o.roundQty,
              slimQty: o.slimQty,
              total: o.total,
              status: o.status,
              note: `Online Order (${o.fulfillment} • Cash)`,
              date: o.date,
              time: o.time,
              dateTime: o.dateTime,
            });
          }
        }
        for (const h of state.history) {
          myHist.push(h);
        }

        const totalCashPaid = record ? record.totalAmountSpent : 0;
        const safeFileName = `JK_Statement_${user.fullName.replace(/[^a-zA-Z0-9_-]+/g, '_')}.txt`;
        const lines = [
          'JOHN-KENNETH WATER REFILLING STATION',
          'CUSTOMER ORDER STATEMENT',
          `Customer: ${user.fullName} (${user.email})`,
          `Phone: ${user.phone || 'N/A'}`,
          `Address: ${user.address || 'N/A'}`,
          `Generated: ${formatNowParts().dateTime}`,
          `Total Round Gallons: ${record ? record.roundCount : 0}`,
          `Total Slim Gallons: ${record ? record.slimCount : 0}`,
          `Total Cash Paid: PHP ${totalCashPaid.toFixed(2)}`,
          '========================================',
          '',
          ...myHist.map(
            (h) =>
              `${h.dateTime || 'N/A'} | ${h.note || 'Refill Order'} | ${h.items} unit(s) | PHP ${Number(h.total).toFixed(2)} | ${h.status}`
          ),
        ];

        res.setHeader('Content-Type', 'text/plain; charset=UTF-8');
        res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
        res.send(lines.join('\n'));
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Public APK metadata & direct download for Phone Download page
  app.get('/api/apk/info', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, apk: getApkInfo() });
  });

  app.get('/api/apk/download', (_req, res) => {
    const info = getApkInfo();
    const pkgPath = resolveHostedPackagePath();
    if (!info.available || !pkgPath) {
      res.status(404).send('No app package has been uploaded yet.');
      return;
    }
    const downloadName = sanitizeApkDisplayName(info.fileName || 'JKWaterStation.zip');
    const contentType = downloadName.toLowerCase().endsWith('.zip')
      ? 'application/zip'
      : 'application/vnd.android.package-archive';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('Content-Length', String(info.sizeBytes));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const stream = fs.createReadStream(pkgPath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).send('Failed to read app package.');
      }
    });
    stream.pipe(res);
  });

  // Admin 512 KB chunked APK/ZIP upload routes
  app.post('/api/apk/upload/init', requireAuth, attachDbUser, requireAdmin, (req, res) => {
    const rawName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
    const fileSize = Number(req.body?.fileSize) || 0;
    const totalChunks = Math.floor(Number(req.body?.totalChunks) || 0);
    const lowerName = rawName.toLowerCase();

    if (!rawName || (!lowerName.endsWith('.apk') && !lowerName.endsWith('.zip'))) {
      res.status(400).json({ ok: false, error: 'Please select a .zip or .apk app package.' });
      return;
    }
    if (fileSize <= 0 || fileSize > MAX_APK_BYTES) {
      res.status(400).json({ ok: false, error: 'Package size must be between 1 byte and 250 MB.' });
      return;
    }
    const expectedChunks = Math.ceil(fileSize / APK_CHUNK_SIZE);
    if (totalChunks !== expectedChunks || totalChunks < 1) {
      res.status(400).json({ ok: false, error: 'Invalid chunk count for 512 KB upload.' });
      return;
    }

    fs.mkdirSync(APK_DIR, { recursive: true });
    fs.mkdirSync(APK_CHUNKS_DIR, { recursive: true });

    const uploadId = crypto.randomBytes(16).toString('hex');
    const uploadDir = safeUploadDir(uploadId);
    if (!uploadDir) {
      res.status(500).json({ ok: false, error: 'Failed to allocate upload session.' });
      return;
    }

    fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(
      path.resolve(uploadDir, 'meta.json'),
      JSON.stringify({
        fileName: sanitizeApkDisplayName(rawName),
        fileSize,
        totalChunks,
        createdAt: Date.now(),
      }),
      'utf8'
    );

    res.json({ ok: true, uploadId, chunkSize: APK_CHUNK_SIZE });
  });

  app.post(
    '/api/apk/upload/chunk',
    requireAuth,
    attachDbUser,
    requireAdmin,
    express.raw({ type: 'application/octet-stream', limit: '600kb' }),
    (req, res) => {
      const uploadId = typeof req.query.uploadId === 'string' ? req.query.uploadId.trim() : '';
      const chunkIndex = Number(req.query.chunkIndex);
      const uploadDir = safeUploadDir(uploadId);
      if (!uploadDir || !fs.existsSync(uploadDir)) {
        res.status(404).json({ ok: false, error: 'Upload session not found.' });
        return;
      }

      const metaPath = path.resolve(uploadDir, 'meta.json');
      if (!fs.existsSync(metaPath)) {
        res.status(404).json({ ok: false, error: 'Upload metadata missing.' });
        return;
      }

      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
        fileName: string;
        fileSize: number;
        totalChunks: number;
      };

      if (
        !Number.isInteger(chunkIndex) ||
        chunkIndex < 0 ||
        chunkIndex >= meta.totalChunks
      ) {
        res.status(400).json({ ok: false, error: 'Invalid chunk index.' });
        return;
      }

      const buf = req.body as Buffer;
      if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > APK_CHUNK_SIZE) {
        res.status(400).json({ ok: false, error: 'Invalid chunk payload size (max 512 KB).' });
        return;
      }

      if (chunkIndex === 0) {
        const validMagic =
          buf.length >= 4 &&
          buf[0] === 0x50 &&
          buf[1] === 0x4b &&
          ((buf[2] === 0x03 && buf[3] === 0x04) || (buf[2] === 0x05 && buf[3] === 0x06));
        if (!validMagic) {
          fs.rmSync(uploadDir, { recursive: true, force: true });
          res.status(400).json({
            ok: false,
            error: 'Invalid package header. Please upload a valid .zip or .apk file.',
          });
          return;
        }
      }

      const chunkPath = path.resolve(uploadDir, `chunk_${chunkIndex}.part`);
      if (!chunkPath.startsWith(uploadDir + path.sep)) {
        res.status(400).json({ ok: false, error: 'Invalid chunk path.' });
        return;
      }

      fs.writeFileSync(chunkPath, buf);
      res.json({ ok: true, chunkIndex });
    }
  );

  app.post(
    '/api/apk/upload/complete',
    requireAuth,
    attachDbUser,
    requireAdmin,
    async (req, res) => {
      const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
      const uploadDir = safeUploadDir(uploadId);
      if (!uploadDir || !fs.existsSync(uploadDir)) {
        res.status(404).json({ ok: false, error: 'Upload session not found.' });
        return;
      }

      const metaPath = path.resolve(uploadDir, 'meta.json');
      if (!fs.existsSync(metaPath)) {
        res.status(404).json({ ok: false, error: 'Upload metadata missing.' });
        return;
      }

      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
        fileName: string;
        fileSize: number;
        totalChunks: number;
      };

      const tmpApk = path.resolve(APK_DIR, `app-package.${uploadId}.tmp`);
      try {
        let assembledSize = 0;
        const outFd = fs.openSync(tmpApk, 'w');
        try {
          for (let i = 0; i < meta.totalChunks; i++) {
            const chunkPath = path.resolve(uploadDir, `chunk_${i}.part`);
            if (!fs.existsSync(chunkPath)) {
              throw new Error(`Missing chunk ${i + 1} of ${meta.totalChunks}.`);
            }
            const chunkBuf = fs.readFileSync(chunkPath);
            fs.writeSync(outFd, chunkBuf);
            assembledSize += chunkBuf.length;
          }
        } finally {
          fs.closeSync(outFd);
        }

        if (assembledSize !== meta.fileSize) {
          throw new Error('Assembled package size mismatch. Please retry upload.');
        }

        fs.renameSync(tmpApk, APK_FILE);
        if (fs.existsSync(LEGACY_APK_FILE)) {
          fs.rmSync(LEGACY_APK_FILE, { force: true });
        }
        const updatedAt = formatNowParts().dateTime;
        fs.writeFileSync(
          APK_META_FILE,
          JSON.stringify({
            fileName: meta.fileName,
            sizeBytes: assembledSize,
            updatedAt,
          }),
          'utf8'
        );
        fs.rmSync(uploadDir, { recursive: true, force: true });

        res.json({ ok: true, apk: getApkInfo() });
      } catch (err) {
        if (fs.existsSync(tmpApk)) {
          fs.rmSync(tmpApk, { force: true });
        }
        res.status(400).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to finalize package upload.',
        });
      }
    }
  );

  app.post('/api/apk/delete', requireAuth, attachDbUser, requireAdmin, (_req, res) => {
    if (fs.existsSync(APK_FILE)) fs.rmSync(APK_FILE, { force: true });
    if (fs.existsSync(LEGACY_APK_FILE)) fs.rmSync(LEGACY_APK_FILE, { force: true });
    if (fs.existsSync(APK_META_FILE)) fs.rmSync(APK_META_FILE, { force: true });
    res.json({ ok: true, apk: getApkInfo() });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  const pingInterval = setInterval(() => {
    for (const client of wss.clients) {
      const tracked = client as WebSocket & { isAlive?: boolean };
      if (tracked.isAlive === false) {
        client.terminate();
        continue;
      }
      tracked.isAlive = false;
      try {
        client.ping();
      } catch {
        // ignore
      }
    }
  }, 25000);

  wss.on('close', () => {
    clearInterval(pingInterval);
  });

  wss.on('connection', (ws) => {
    const tracked = ws as WebSocket & { isAlive?: boolean };
    tracked.isAlive = true;
    let authenticated = false;
    let unsubscribeSync: (() => void) | null = null;

    const authTimer = setTimeout(() => {
      if (!authenticated) {
        try {
          ws.close(4001, 'Authentication timeout');
        } catch {
          // ignore
        }
      }
    }, 10000);

    ws.on('pong', () => {
      tracked.isAlive = true;
    });

    ws.on('message', (raw) => {
      void (async () => {
        try {
          const text = typeof raw === 'string' ? raw : raw.toString('utf8');
          const msg = JSON.parse(text) as { type?: string; token?: string };
          if (msg?.type === 'auth' && typeof msg.token === 'string') {
            const valid = await verifySocketToken(msg.token.trim());
            if (!valid) {
              try {
                ws.close(4003, 'Unauthorized');
              } catch {
                // ignore
              }
              return;
            }
            const firstAuth = !authenticated;
            authenticated = true;
            clearTimeout(authTimer);
            if (firstAuth && !unsubscribeSync) {
              unsubscribeSync = onStationSync((rev) => {
                if (authenticated && ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify({ type: 'sync', rev }));
                }
              });
            }
            if (ws.readyState === WebSocket.OPEN) {
              const rev = await getStationRevision().catch(() => 0);
              ws.send(JSON.stringify({ type: 'auth_ok', rev }));
            }
          }
        } catch {
          // ignore malformed frames
        }
      })();
    });

    const cleanup = () => {
      clearTimeout(authTimer);
      if (unsubscribeSync) {
        unsubscribeSync();
        unsubscribeSync = null;
      }
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const reqUrl = new URL(request.url || '/', 'http://localhost');
      if (reqUrl.pathname === '/ws/sync') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      } else if (process.env.NODE_ENV === 'production') {
        socket.destroy();
      }
    } catch {
      socket.destroy();
    }
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`John-Kenneth Water Refilling Station running on http://0.0.0.0:${PORT}`);
    startPostgresSyncListener();
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
