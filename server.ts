import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import type {
  CustomerRecord,
  HistoryEntry,
  OnlineOrder,
  PublicCustomerAccount,
  ThemeMode,
  UserRole,
  JohnKenAnswer,
  ApkInfo,
} from './src/types';

const PORT = 3000;
const PRICE = 20.0;
const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.resolve(DATA_DIR, 'station_data.json');
const APK_DIR = path.resolve(DATA_DIR, 'apk');
const APK_FILE = path.resolve(APK_DIR, 'app-package.bin');
const LEGACY_APK_FILE = path.resolve(APK_DIR, 'app-release.apk');
const APK_META_FILE = path.resolve(APK_DIR, 'apk_meta.json');
const APK_CHUNKS_DIR = path.resolve(DATA_DIR, 'apk_chunks');
const APK_CHUNK_SIZE = 512 * 1024;
const MAX_APK_BYTES = 250 * 1024 * 1024;
const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

interface StoredCustomerAccount {
  fullName: string;
  username: string;
  gmail: string;
  phone: string;
  address: string;
  passwordHash: string;
  theme: ThemeMode;
}

interface StationData {
  lifetimeSales: number;
  lifetimeRefills: number;
  activeCustomers: CustomerRecord[];
  history: HistoryEntry[];
  customerOrders: OnlineOrder[];
  customerAccounts: StoredCustomerAccount[];
  adminPasswordHash: string | null;
}

interface AuthSession {
  role: UserRole;
  username: string;
  exp: number;
}

interface AuthedRequest extends Request {
  auth?: AuthSession;
}

let revision = 1;
let data: StationData = {
  lifetimeSales: 0,
  lifetimeRefills: 0,
  activeCustomers: [],
  history: [],
  customerOrders: [],
  customerAccounts: [],
  adminPasswordHash: null,
};

function formatNowParts() {
  const now = new Date();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  const year = now.getFullYear();
  const date = `${month}/${day}/${year}`;

  let hours = now.getHours();
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  const time = `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;
  const dateTime = `${date}, ${time}`;
  return { date, time, dateTime };
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

function verifyConstantTimeString(input: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function signToken(role: UserRole, username: string): string {
  const payload: AuthSession = {
    role,
    username,
    exp: Date.now() + 24 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token: string): AuthSession | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as AuthSession;
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    if (parsed.role !== 'admin' && parsed.role !== 'customer') return null;
    return parsed;
  } catch {
    return null;
  }
}

function loadData() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StationData>;
      data = {
        lifetimeSales: Number(parsed.lifetimeSales) || 0,
        lifetimeRefills: Number(parsed.lifetimeRefills) || 0,
        activeCustomers: Array.isArray(parsed.activeCustomers) ? parsed.activeCustomers : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
        customerOrders: Array.isArray(parsed.customerOrders) ? parsed.customerOrders : [],
        customerAccounts: Array.isArray(parsed.customerAccounts) ? parsed.customerAccounts : [],
        adminPasswordHash: typeof parsed.adminPasswordHash === 'string' ? parsed.adminPasswordHash : null,
      };
    }
  } catch (err) {
    console.error('Failed to load station data:', err);
  }
}

function saveData() {
  revision += 1;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = `${DATA_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  } catch (err) {
    console.error('Failed to save station data:', err);
  }
}

function toPublicAccount(acc: StoredCustomerAccount): PublicCustomerAccount {
  return {
    fullName: acc.fullName,
    username: acc.username,
    gmail: acc.gmail,
    phone: acc.phone,
    address: acc.address,
    theme: acc.theme === 'dark' ? 'dark' : 'light',
  };
}

function findAccountByUsername(username: string): StoredCustomerAccount | undefined {
  const key = username.trim().toLowerCase();
  if (!key) return undefined;
  return data.customerAccounts.find((a) => a.username.toLowerCase() === key);
}

function recordTransactionToStation(
  name: string,
  roundUnits: number,
  slimUnits: number,
  cash: number,
  note: string | null
) {
  const items = roundUnits + slimUnits;
  const total = Math.round(items * PRICE * 100) / 100;
  const changeValue = cash >= total ? Math.round((cash - total) * 100) / 100 : 0;
  const { date, time, dateTime } = formatNowParts();

  let customer = data.activeCustomers.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (!customer) {
    customer = {
      name,
      roundCount: 0,
      slimCount: 0,
      totalAmountSpent: 0,
      totalCashTendered: 0,
      totalChangeReceived: 0,
      date,
      time,
      dateTime,
    };
    data.activeCustomers.push(customer);
  }

  customer.roundCount += roundUnits;
  customer.slimCount += slimUnits;
  customer.totalAmountSpent = Math.round((customer.totalAmountSpent + total) * 100) / 100;
  customer.totalCashTendered = Math.round((customer.totalCashTendered + cash) * 100) / 100;
  customer.totalChangeReceived = Math.round((customer.totalChangeReceived + changeValue) * 100) / 100;
  customer.date = date;
  customer.time = time;
  customer.dateTime = dateTime;

  data.lifetimeSales = Math.round((data.lifetimeSales + total) * 100) / 100;
  data.lifetimeRefills = Math.round((data.lifetimeRefills + items) * 100) / 100;

  data.history.unshift({
    name,
    items,
    roundQty: roundUnits,
    slimQty: slimUnits,
    total,
    status: 'Paid',
    note,
    date,
    time,
    dateTime,
  });
}

function answerJohnKenQuery(rawQuery: string): JohnKenAnswer {
  const query = rawQuery.toLowerCase().trim();
  let totalRound = 0;
  let totalSlim = 0;
  for (const c of data.activeCustomers) {
    totalRound += c.roundCount;
    totalSlim += c.slimCount;
  }

  const pendingOrders = data.customerOrders.filter(
    (o) => o.status === 'Pending' || o.status === 'Out for Delivery'
  );

  if (
    query.includes('how much') ||
    query.includes('status') ||
    query.includes('record') ||
    query.includes('customer')
  ) {
    for (const c of data.activeCustomers) {
      if (query.includes(c.name.toLowerCase())) {
        return {
          title: `Customer Record for ${c.name}`,
          bullets: [
            `Total Spent: PHP ${c.totalAmountSpent.toFixed(2)}`,
            `Gallons Ordered: ${c.roundCount} Round, ${c.slimCount} Slim (${c.roundCount + c.slimCount} total)`,
            `Cash Tendered: PHP ${c.totalCashTendered.toFixed(2)} | Change Received: PHP ${c.totalChangeReceived.toFixed(2)}`,
          ],
        };
      }
    }
  }

  if (query.includes('pending') || query.includes('online order') || query.includes('delivery')) {
    if (pendingOrders.length === 0) {
      return {
        title: 'All Caught Up',
        bullets: ['There are currently 0 pending online orders.'],
      };
    }
    return {
      title: `Pending Online Orders (${pendingOrders.length})`,
      bullets: pendingOrders.map(
        (o) => `${o.customerName} — ${o.items} unit(s) (PHP ${o.total.toFixed(2)}) [${o.status}]`
      ),
    };
  }

  if (query.includes('today') || query.includes('recent sale') || query.includes('sales today')) {
    const todayStr = formatNowParts().date;
    let count = 0;
    let sessionSales = 0;
    let sessionItems = 0;
    for (const h of data.history) {
      if ((!h.date || h.date === todayStr) && h.status === 'Paid') {
        count += 1;
        sessionSales += h.total;
        sessionItems += h.items;
      }
    }
    return {
      title: `Today's Sales Analysis (${todayStr})`,
      bullets: [
        `Completed Orders Today: ${count}`,
        `Refills Completed Today: ${sessionItems} units`,
        `Today's Sales Revenue: PHP ${sessionSales.toFixed(2)}`,
        `All-Time Lifetime Sales: PHP ${data.lifetimeSales.toFixed(2)}`,
      ],
    };
  }

  if (
    query.includes('summary') ||
    query.includes('overview') ||
    query.includes('report') ||
    query.includes('performance')
  ) {
    return {
      title: 'Station Performance Summary',
      bullets: [
        `Lifetime Sales: PHP ${data.lifetimeSales.toFixed(2)}`,
        `Total Refills Sold: ${data.lifetimeRefills} gallons`,
        `Gallon Breakdown: ${totalRound} Round & ${totalSlim} Slim`,
        `Active Customers: ${data.activeCustomers.length} recorded`,
        `Pending Online Orders: ${pendingOrders.length}`,
      ],
    };
  }

  if (
    query.includes('round') ||
    query.includes('slim') ||
    query.includes('gallon') ||
    query.includes('bottle')
  ) {
    const totalGallons = totalRound + totalSlim;
    const roundPct = totalGallons > 0 ? ((totalRound * 100) / totalGallons).toFixed(1) : '0.0';
    const slimPct = totalGallons > 0 ? ((totalSlim * 100) / totalGallons).toFixed(1) : '0.0';
    return {
      title: 'Gallon Type Breakdown',
      bullets: [
        `Round Gallons: ${totalRound} units (${roundPct}%)`,
        `Slim Gallons: ${totalSlim} units (${slimPct}%)`,
        `Total Tracked: ${totalGallons} gallons ordered by customers.`,
      ],
    };
  }

  if (
    query.includes('top') ||
    query.includes('best') ||
    query.includes('vip') ||
    query.includes('highest')
  ) {
    if (data.activeCustomers.length === 0) {
      return {
        title: 'Top Customers',
        bullets: ['No customer records have been saved yet.'],
      };
    }
    const sorted = [...data.activeCustomers].sort((a, b) => b.totalAmountSpent - a.totalAmountSpent);
    return {
      title: 'Top Customers by Spend',
      bullets: sorted.slice(0, 3).map(
        (c, idx) =>
          `${idx + 1}. ${c.name} — PHP ${c.totalAmountSpent.toFixed(2)} (${c.roundCount + c.slimCount} refills)`
      ),
    };
  }

  if (
    query.includes('sales') ||
    query.includes('revenue') ||
    query.includes('income') ||
    query.includes('money')
  ) {
    return {
      title: 'Sales Information',
      bullets: [
        `Lifetime Total Sales: PHP ${data.lifetimeSales.toFixed(2)}`,
        `Paid Gallons Dispensed: ${data.lifetimeRefills} units (at PHP ${PRICE.toFixed(2)} each)`,
      ],
    };
  }

  return {
    title: 'How I Can Help',
    bullets: [
      'Ask: "Give me a station summary"',
      'Ask: "How much sales today?"',
      'Ask: "How many pending online orders?"',
      'Ask: "How many round vs slim gallons sold?"',
      'Or ask about a customer: "Status of [Customer Name]"',
    ],
  };
}

function csvEscape(val: string): string {
  if (val.includes(',') || val.includes('"') || val.includes('\n')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ ok: false, error: 'Authentication required.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const session = verifyToken(token);
  if (!session) {
    res.status(401).json({ ok: false, error: 'Invalid or expired session.' });
    return;
  }
  req.auth = session;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.auth || req.auth.role !== 'admin') {
    res.status(403).json({ ok: false, error: 'Admin access required.' });
    return;
  }
  next();
}

function requireCustomer(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.auth || req.auth.role !== 'customer') {
    res.status(403).json({ ok: false, error: 'Customer access required.' });
    return;
  }
  next();
}

function needsAdminSetup(): boolean {
  const envPass = process.env.ADMIN_PASSWORD?.trim();
  return !envPass && !data.adminPasswordHash;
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

async function startServer() {
  loadData();

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Auth status & initial admin claim
  app.get('/api/auth/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, needsAdminSetup: needsAdminSetup() });
  });

  app.post('/api/auth/setup-admin', (req, res) => {
    if (!needsAdminSetup()) {
      res.status(409).json({ ok: false, error: 'Admin password is already configured.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
    if (password.length < 4) {
      res.status(400).json({ ok: false, error: 'Admin password must be at least 4 characters.' });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ ok: false, error: 'Passwords do not match.' });
      return;
    }
    data.adminPasswordHash = hashPassword(password);
    saveData();
    const token = signToken('admin', 'admin');
    res.json({ ok: true, role: 'admin', token });
  });

  app.post('/api/login', (req, res) => {
    const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!identifier || !password) {
      res.status(400).json({ ok: false, error: 'Please enter your username/Gmail and password.' });
      return;
    }

    if (identifier.toLowerCase() === 'admin') {
      const envPass = process.env.ADMIN_PASSWORD?.trim();
      if (envPass) {
        if (verifyConstantTimeString(password, envPass)) {
          res.json({ ok: true, role: 'admin', token: signToken('admin', 'admin') });
          return;
        }
        res.status(401).json({ ok: false, error: 'Invalid username/Gmail or password.' });
        return;
      }

      if (!data.adminPasswordHash) {
        res.status(403).json({
          ok: false,
          error: 'Admin password has not been set up yet. Use First-Run Admin Setup below.',
          needsAdminSetup: true,
        });
        return;
      }

      if (verifyPassword(password, data.adminPasswordHash)) {
        res.json({ ok: true, role: 'admin', token: signToken('admin', 'admin') });
        return;
      }

      res.status(401).json({ ok: false, error: 'Invalid username/Gmail or password.' });
      return;
    }

    const lowerId = identifier.toLowerCase();
    const matched = data.customerAccounts.find(
      (a) => a.username.toLowerCase() === lowerId || a.gmail.toLowerCase() === lowerId
    );
    if (matched && verifyPassword(password, matched.passwordHash)) {
      res.json({
        ok: true,
        role: 'customer',
        token: signToken('customer', matched.username),
        account: toPublicAccount(matched),
      });
      return;
    }

    res.status(401).json({ ok: false, error: 'Invalid username/Gmail or password.' });
  });

  app.post('/api/register', (req, res) => {
    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const gmail = typeof req.body?.gmail === 'string' ? req.body.gmail.trim() : '';
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const address = typeof req.body?.address === 'string' ? req.body.address.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!fullName || !username || !gmail || !phone || !address || !password) {
      res.status(400).json({ ok: false, error: 'Please fill in all fields.' });
      return;
    }
    if (password.length < 4) {
      res.status(400).json({ ok: false, error: 'Password must be at least 4 characters.' });
      return;
    }
    if (username.toLowerCase() === 'admin' || gmail.toLowerCase() === 'admin') {
      res.status(400).json({ ok: false, error: 'This username is reserved. Please choose another one.' });
      return;
    }

    const duplicate = data.customerAccounts.find(
      (a) =>
        a.username.toLowerCase() === username.toLowerCase() ||
        a.gmail.toLowerCase() === gmail.toLowerCase()
    );
    if (duplicate) {
      res.status(409).json({ ok: false, error: 'Username or Gmail is already registered.' });
      return;
    }

    const created: StoredCustomerAccount = {
      fullName,
      username,
      gmail,
      phone,
      address,
      passwordHash: hashPassword(password),
      theme: 'light',
    };
    data.customerAccounts.push(created);
    saveData();

    res.json({
      ok: true,
      role: 'customer',
      token: signToken('customer', created.username),
      account: toPublicAccount(created),
    });
  });

  // Protected revision polling
  app.get('/api/rev', requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ rev: revision });
  });

  // Protected state endpoint (role-scoped)
  app.get('/api/state', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.auth?.role === 'admin') {
      res.json({
        rev: revision,
        lifetime: {
          sales: data.lifetimeSales,
          refills: data.lifetimeRefills,
        },
        activeCustomers: data.activeCustomers,
        history: data.history,
        customerOrders: data.customerOrders,
        account: null,
      });
      return;
    }

    const acc = findAccountByUsername(req.auth?.username || '');
    if (!acc) {
      res.status(404).json({ ok: false, error: 'Customer account not found.' });
      return;
    }

    const full = acc.fullName.trim().toLowerCase();
    const user = acc.username.trim().toLowerCase();

    const matchedCustomers = data.activeCustomers.filter((c) => {
      const cn = c.name.trim().toLowerCase();
      return cn === full || cn === user;
    });
    const matchedHistory = data.history.filter((h) => {
      const hn = h.name.trim().toLowerCase();
      return hn === full || hn === user;
    });
    const matchedOrders = data.customerOrders.filter((o) => {
      const on = (o.customerName || '').trim().toLowerCase();
      const ou = (o.customerUsername || '').trim().toLowerCase();
      return on === full || on === user || ou === user;
    });

    res.json({
      rev: revision,
      lifetime: { sales: 0, refills: 0 },
      activeCustomers: matchedCustomers,
      history: matchedHistory,
      customerOrders: matchedOrders,
      account: toPublicAccount(acc),
    });
  });

  // Admin POS Sale
  app.post('/api/pos/sale', requireAuth, requireAdmin, (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const roundUnits = Math.max(0, Math.floor(Number(req.body?.roundUnits) || 0));
    const slimUnits = Math.max(0, Math.floor(Number(req.body?.slimUnits) || 0));
    const cash = Math.max(0, Number(req.body?.cash) || 0);

    const items = roundUnits + slimUnits;
    const total = items * PRICE;

    if (!name || items <= 0) {
      res.status(400).json({ ok: false, error: 'Enter customer name and at least 1 gallon.' });
      return;
    }
    if (cash < total) {
      res.status(400).json({ ok: false, error: 'Insufficient cash tendered.' });
      return;
    }

    recordTransactionToStation(name, roundUnits, slimUnits, cash, null);
    saveData();
    res.json({ ok: true });
  });

  // Customer Place Online Order
  app.post('/api/orders/place', requireAuth, requireCustomer, (req: AuthedRequest, res) => {
    const acc = findAccountByUsername(req.auth?.username || '');
    if (!acc) {
      res.status(404).json({ ok: false, error: 'Customer account not found.' });
      return;
    }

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

    const { date, time, dateTime } = formatNowParts();
    const order: OnlineOrder = {
      id: `ORD-${Date.now()}-${crypto.randomInt(100, 999)}`,
      customerName: acc.fullName,
      customerUsername: acc.username,
      phone,
      address: fulfillment === 'Delivery' ? address : 'Station Pick-up',
      roundQty: qR,
      slimQty: qS,
      items,
      total: Math.round(items * PRICE * 100) / 100,
      fulfillment,
      paymentMethod: 'Cash',
      note,
      status: 'Pending',
      date,
      time,
      dateTime,
      timestamp: Date.now(),
    };

    data.customerOrders.unshift(order);
    saveData();
    res.json({ ok: true });
  });

  // Update Order Status (Admin or owning Customer for Pending->Cancelled)
  app.post('/api/orders/status', requireAuth, (req: AuthedRequest, res) => {
    const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
    const newStatus = typeof req.body?.status === 'string' ? req.body.status.trim() : '';

    const order = data.customerOrders.find((o) => o.id === orderId);
    if (!order) {
      res.status(404).json({ ok: false, error: 'Order not found.' });
      return;
    }

    if (req.auth?.role === 'customer') {
      const acc = findAccountByUsername(req.auth.username);
      if (
        !acc ||
        (order.customerUsername.toLowerCase() !== acc.username.toLowerCase() &&
          order.customerName.toLowerCase() !== acc.fullName.toLowerCase())
      ) {
        res.status(403).json({ ok: false, error: 'Unauthorized.' });
        return;
      }
      if (newStatus !== 'Cancelled' || order.status !== 'Pending') {
        res.status(400).json({ ok: false, error: 'Only pending orders can be cancelled.' });
        return;
      }
      order.status = 'Cancelled';
      saveData();
      res.json({ ok: true });
      return;
    }

    if (req.auth?.role !== 'admin') {
      res.status(403).json({ ok: false, error: 'Unauthorized.' });
      return;
    }

    if (newStatus === 'Cancelled') {
      if (order.status === 'Completed') {
        res.status(400).json({ ok: false, error: 'Completed orders cannot be cancelled.' });
        return;
      }
      order.status = 'Cancelled';
      saveData();
      res.json({ ok: true });
      return;
    }

    if (newStatus === 'Out for Delivery') {
      if (order.status !== 'Pending') {
        res.status(400).json({ ok: false, error: 'Only pending orders can be marked Out for Delivery.' });
        return;
      }
      order.status = 'Out for Delivery';
      saveData();
      res.json({ ok: true });
      return;
    }

    if (newStatus === 'Completed') {
      if (order.status === 'Completed' || order.status === 'Cancelled') {
        res.status(400).json({ ok: false, error: 'Order already finalized.' });
        return;
      }
      const labelNote = `Online Order (${order.fulfillment} • Cash)`;
      recordTransactionToStation(order.customerName, order.roundQty, order.slimQty, order.total, labelNote);
      order.status = 'Completed';
      order.completedAt = formatNowParts().dateTime;
      saveData();
      res.json({ ok: true, customerName: order.customerName });
      return;
    }

    res.status(400).json({ ok: false, error: 'Invalid status update.' });
  });

  // Delete Customer Record (Admin only)
  app.post('/api/customers/delete', requireAuth, requireAdmin, (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const targetIdx = data.activeCustomers.findIndex(
      (c) => c.name.toLowerCase() === name.toLowerCase()
    );
    if (targetIdx === -1) {
      res.status(404).json({ ok: false, error: 'Customer not found.' });
      return;
    }

    const target = data.activeCustomers[targetIdx];
    const totalUnits = target.roundCount + target.slimCount;
    data.lifetimeSales = Math.max(0, Math.round((data.lifetimeSales - target.totalAmountSpent) * 100) / 100);
    data.lifetimeRefills = Math.max(0, Math.round((data.lifetimeRefills - totalUnits) * 100) / 100);
    data.history = data.history.filter((h) => h.name.toLowerCase() !== target.name.toLowerCase());
    data.activeCustomers.splice(targetIdx, 1);

    saveData();
    res.json({ ok: true });
  });

  // Customer Profile Update
  app.post('/api/profile/update', requireAuth, requireCustomer, (req: AuthedRequest, res) => {
    const acc = findAccountByUsername(req.auth?.username || '');
    if (!acc) {
      res.status(404).json({ ok: false, error: 'Account not found.' });
      return;
    }

    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const gmail = typeof req.body?.gmail === 'string' ? req.body.gmail.trim() : '';
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const address = typeof req.body?.address === 'string' ? req.body.address.trim() : '';

    if (!fullName || !username || !gmail || !phone || !address) {
      res.status(400).json({ ok: false, error: 'All profile fields are required.' });
      return;
    }
    if (username.toLowerCase() === 'admin' || gmail.toLowerCase() === 'admin') {
      res.status(400).json({ ok: false, error: 'This username is reserved. Please choose another one.' });
      return;
    }

    const conflict = data.customerAccounts.find(
      (a) =>
        a !== acc &&
        (a.username.toLowerCase() === username.toLowerCase() ||
          a.gmail.toLowerCase() === gmail.toLowerCase())
    );
    if (conflict) {
      res.status(409).json({ ok: false, error: 'Username or Gmail is already used by another account.' });
      return;
    }

    acc.fullName = fullName;
    acc.username = username;
    acc.gmail = gmail;
    acc.phone = phone;
    acc.address = address;
    saveData();

    const newToken = signToken('customer', acc.username);
    res.json({ ok: true, account: toPublicAccount(acc), token: newToken });
  });

  // Customer Password Change
  app.post('/api/profile/password', requireAuth, requireCustomer, (req: AuthedRequest, res) => {
    const acc = findAccountByUsername(req.auth?.username || '');
    if (!acc) {
      res.status(404).json({ ok: false, error: 'Account not found.' });
      return;
    }

    const currPass = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPass = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    const confPass = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

    if (!verifyPassword(currPass, acc.passwordHash)) {
      res.status(400).json({ ok: false, error: 'Current password is incorrect.' });
      return;
    }
    if (newPass.length < 4) {
      res.status(400).json({ ok: false, error: 'New password must be at least 4 characters.' });
      return;
    }
    if (newPass !== confPass) {
      res.status(400).json({ ok: false, error: 'New password and confirmation do not match.' });
      return;
    }

    acc.passwordHash = hashPassword(newPass);
    saveData();
    res.json({ ok: true });
  });

  // Customer Theme Preference
  app.post('/api/profile/theme', requireAuth, requireCustomer, (req: AuthedRequest, res) => {
    const acc = findAccountByUsername(req.auth?.username || '');
    if (!acc) {
      res.status(404).json({ ok: false, error: 'Account not found.' });
      return;
    }
    acc.theme = req.body?.theme === 'dark' ? 'dark' : 'light';
    saveData();
    res.json({ ok: true });
  });

  // JohnKen Station Assistant (Admin only)
  app.post('/api/johnken', requireAuth, requireAdmin, (req, res) => {
    const query = typeof req.body?.query === 'string' ? req.body.query : '';
    const answer = answerJohnKenQuery(query);
    res.json({ ok: true, answer });
  });

  // Exports (Authenticated)
  app.get('/api/export/excel', requireAuth, requireAdmin, (_req, res) => {
    const lines = ['Name,Round,Slim,Total Amount,Cash Tendered,Total Change'];
    for (const c of data.activeCustomers) {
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
  });

  app.get('/api/export/notepad', requireAuth, requireAdmin, (_req, res) => {
    const generated = formatNowParts().dateTime;
    const chunks = [`JK WATER STATION LOG\nGenerated: ${generated}\n`];
    for (const c of data.activeCustomers) {
      chunks.push(
        `Name: ${c.name}\nRound: ${c.roundCount}\nSlim: ${c.slimCount}\nTotal: PHP ${c.totalAmountSpent.toFixed(2)}\n------------------------`
      );
    }
    res.setHeader('Content-Type', 'text/plain; charset=UTF-8');
    res.setHeader('Content-Disposition', 'attachment; filename="JK_Water_Log.txt"');
    res.send(chunks.join('\n'));
  });

  app.get('/api/export/customer', requireAuth, requireCustomer, (req: AuthedRequest, res) => {
    const acc = findAccountByUsername(req.auth?.username || '');
    if (!acc) {
      res.status(404).send('Account not found.');
      return;
    }

    const full = acc.fullName.trim().toLowerCase();
    const user = acc.username.trim().toLowerCase();
    const record = data.activeCustomers.find((c) => {
      const cn = c.name.trim().toLowerCase();
      return cn === full || cn === user;
    });

    const myHist: HistoryEntry[] = [];
    for (const o of data.customerOrders) {
      const on = (o.customerName || '').trim().toLowerCase();
      const ou = (o.customerUsername || '').trim().toLowerCase();
      if ((on === full || on === user || ou === user) && o.status !== 'Completed') {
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
    for (const h of data.history) {
      const hn = (h.name || '').trim().toLowerCase();
      if (hn === full || hn === user) {
        myHist.push(h);
      }
    }

    const totalCashPaid = record ? record.totalAmountSpent : 0;
    const safeFileName = `JK_Statement_${acc.fullName.replace(/[^a-zA-Z0-9_-]+/g, '_')}.txt`;
    const lines = [
      'JOHN-KENNETH WATER REFILLING STATION',
      'CUSTOMER ORDER STATEMENT',
      `Customer: ${acc.fullName} (${acc.gmail})`,
      `Phone: ${acc.phone || 'N/A'}`,
      `Address: ${acc.address || 'N/A'}`,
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
  });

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
  app.post('/api/apk/upload/init', requireAuth, requireAdmin, (req, res) => {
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

      // Verify ZIP/APK magic bytes (PK\x03\x04 or PK\x05\x06) on the first chunk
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

  app.post('/api/apk/upload/complete', requireAuth, requireAdmin, async (req, res) => {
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
  });

  app.post('/api/apk/delete', requireAuth, requireAdmin, (_req, res) => {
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
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`John-Kenneth Water Refilling Station running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
