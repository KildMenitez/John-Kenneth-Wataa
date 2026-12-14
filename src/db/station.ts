import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { desc, eq, ilike, or, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  customers,
  onlineOrders,
  stationSettings,
  transactions,
  users,
} from './schema.ts';
import { publishStationSync } from '../lib/realtime.ts';
import type {
  CustomerRecord,
  FulfillmentMethod,
  HistoryEntry,
  JohnKenAnswer,
  OnlineOrder,
  PublicCustomerAccount,
  StationState,
  ThemeMode,
  UserRole,
} from '../types.ts';

export const PRICE_PER_GALLON = 20.0;

export class StationValidationError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface DbUserRow {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  username: string;
  phone: string;
  address: string;
  passwordHash?: string | null;
  role: string;
  theme: string;
}

export function formatNowParts() {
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

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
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

export function verifyConstantTimeString(input: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function toPublicAccount(row: DbUserRow): PublicCustomerAccount {
  return {
    fullName: row.fullName,
    username: row.username,
    gmail: row.email,
    phone: row.phone,
    address: row.address,
    theme: row.theme === 'dark' ? 'dark' : 'light',
  };
}

function buildDefaultNames(uid: string, email: string, displayName?: string) {
  const cleanEmail = (email || '').trim().toLowerCase();
  const localPart = (cleanEmail.split('@')[0] || 'user').replace(/[^a-zA-Z0-9_]/g, '_');
  const safeName = (displayName || '').trim() || localPart || 'Customer';
  const suffix = uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toLowerCase() || 'acct';
  const username = `${localPart.slice(0, 18)}_${suffix}`;
  return { safeName, username, cleanEmail };
}

function wrapDbError(context: string, error: unknown): never {
  if (error instanceof StationValidationError) {
    throw error;
  }
  console.error(`${context}:`, error);
  throw new Error('Database operation failed. Please try again later.', { cause: error });
}

interface LegacyCustomerAccount {
  fullName?: string;
  username?: string;
  gmail?: string;
  phone?: string;
  address?: string;
  passwordHash?: string;
  theme?: string;
}

interface LegacyStationData {
  lifetimeSales?: number;
  lifetimeRefills?: number;
  adminPasswordHash?: string | null;
  activeCustomers?: CustomerRecord[];
  history?: HistoryEntry[];
  customerAccounts?: LegacyCustomerAccount[];
}

export async function ensureStationSettings() {
  try {
    const existing = await db
      .select()
      .from(stationSettings)
      .where(eq(stationSettings.id, 1))
      .limit(1);

    if (existing.length > 0) {
      return existing[0];
    }

    const legacyPath = path.resolve(process.cwd(), 'data', 'station_data.json');
    let seed: LegacyStationData | null = null;
    if (fs.existsSync(legacyPath)) {
      try {
        seed = JSON.parse(fs.readFileSync(legacyPath, 'utf8')) as LegacyStationData;
      } catch {
        seed = null;
      }
    }

    await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(stationSettings)
        .values({
          id: 1,
          revision: 1,
          lifetimeSales: Number(seed?.lifetimeSales) || 0,
          lifetimeRefills: Math.max(0, Math.floor(Number(seed?.lifetimeRefills) || 0)),
          adminPasswordHash:
            typeof seed?.adminPasswordHash === 'string' ? seed.adminPasswordHash : null,
        })
        .onConflictDoNothing()
        .returning();

      if (inserted.length > 0 && seed) {
        const customerIdMap = new Map<string, number>();
        if (Array.isArray(seed.activeCustomers)) {
          for (const c of seed.activeCustomers) {
            if (!c?.name) continue;
            const [row] = await tx
              .insert(customers)
              .values({
                name: c.name,
                roundCount: Math.max(0, Math.floor(Number(c.roundCount) || 0)),
                slimCount: Math.max(0, Math.floor(Number(c.slimCount) || 0)),
                totalAmountSpent: Number(c.totalAmountSpent) || 0,
                totalCashTendered: Number(c.totalCashTendered) || 0,
                totalChangeReceived: Number(c.totalChangeReceived) || 0,
                date: c.date || formatNowParts().date,
                time: c.time || formatNowParts().time,
                dateTime: c.dateTime || formatNowParts().dateTime,
              })
              .onConflictDoNothing()
              .returning();
            if (row) {
              customerIdMap.set(c.name.trim().toLowerCase(), row.id);
            }
          }
        }
        if (Array.isArray(seed.history)) {
          for (const h of [...seed.history].reverse()) {
            if (!h?.name) continue;
            await tx.insert(transactions).values({
              customerId: customerIdMap.get(h.name.trim().toLowerCase()) ?? null,
              name: h.name,
              items: Math.max(0, Math.floor(Number(h.items) || 0)),
              roundQty: Math.max(0, Math.floor(Number(h.roundQty) || 0)),
              slimQty: Math.max(0, Math.floor(Number(h.slimQty) || 0)),
              total: Number(h.total) || 0,
              status: h.status || 'Paid',
              note: h.note ?? null,
              date: h.date || formatNowParts().date,
              time: h.time || formatNowParts().time,
              dateTime: h.dateTime || formatNowParts().dateTime,
            });
          }
        }
        if (Array.isArray(seed.customerAccounts)) {
          for (const acc of seed.customerAccounts) {
            if (!acc?.username || !acc?.fullName || !acc?.gmail) continue;
            await tx
              .insert(users)
              .values({
                uid: `local_${crypto.randomUUID()}`,
                email: acc.gmail.trim(),
                fullName: acc.fullName.trim(),
                username: acc.username.trim(),
                phone: (acc.phone || '').trim(),
                address: (acc.address || '').trim(),
                passwordHash: typeof acc.passwordHash === 'string' ? acc.passwordHash : null,
                role: 'customer',
                theme: acc.theme === 'dark' ? 'dark' : 'light',
              })
              .onConflictDoNothing();
          }
        }
      }
    });

    const [row] = await db
      .select()
      .from(stationSettings)
      .where(eq(stationSettings.id, 1))
      .limit(1);
    return row;
  } catch (error) {
    wrapDbError('ensureStationSettings failed', error);
  }
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string
): Promise<DbUserRow> {
  try {
    const { safeName, username, cleanEmail } = buildDefaultNames(uid, email, displayName);
    const [row] = await db
      .insert(users)
      .values({
        uid,
        email: cleanEmail,
        fullName: safeName,
        username,
        phone: '',
        address: '',
        role: 'customer',
        theme: 'light',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email: cleanEmail },
      })
      .returning();
    return row;
  } catch (error) {
    wrapDbError('getOrCreateUser failed', error);
  }
}

export async function getUserByUid(uid: string): Promise<DbUserRow | null> {
  try {
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] ?? null;
  } catch (error) {
    wrapDbError('getUserByUid failed', error);
  }
}

export async function getUserById(id: number): Promise<DbUserRow | null> {
  try {
    const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0] ?? null;
  } catch (error) {
    wrapDbError('getUserById failed', error);
  }
}

export async function getOrCreateLocalAdminUser(): Promise<DbUserRow> {
  try {
    const [row] = await db
      .insert(users)
      .values({
        uid: 'local_admin',
        email: 'admin@jkwater.local',
        fullName: 'Station Administrator',
        username: 'admin',
        phone: '',
        address: '',
        role: 'admin',
        theme: 'light',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { role: 'admin' },
      })
      .returning();
    return row;
  } catch (error) {
    wrapDbError('getOrCreateLocalAdminUser failed', error);
  }
}

export async function getAuthStatus() {
  try {
    const settings = await ensureStationSettings();
    const envPass = process.env['ADMIN_PASSWORD']?.trim();
    const needsAdminSetup = !envPass && !settings.adminPasswordHash;
    return { needsAdminSetup };
  } catch (error) {
    wrapDbError('getAuthStatus failed', error);
  }
}

export async function setupFirstAdmin(uid: string, password: string, confirmPassword: string) {
  try {
    const settings = await ensureStationSettings();
    const envPass = process.env['ADMIN_PASSWORD']?.trim();
    if (envPass || settings.adminPasswordHash) {
      throw new StationValidationError(409, 'Admin password is already configured.');
    }
    if (password.length < 4) {
      throw new StationValidationError(400, 'Admin password must be at least 4 characters.');
    }
    if (password !== confirmPassword) {
      throw new StationValidationError(400, 'Passwords do not match.');
    }

    const passwordHash = hashPassword(password);
    let nextRev = 0;
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(stationSettings)
        .set({
          adminPasswordHash: passwordHash,
          revision: sql`${stationSettings.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(stationSettings.id, 1))
        .returning({ revision: stationSettings.revision });
      nextRev = updated?.revision ?? 0;

      await tx.update(users).set({ role: 'admin' }).where(eq(users.uid, uid));
    });
    void publishStationSync(nextRev);
  } catch (error) {
    wrapDbError('setupFirstAdmin failed', error);
  }
}

export async function setupFirstAdminPublic(
  password: string,
  confirmPassword: string
): Promise<DbUserRow> {
  try {
    const settings = await ensureStationSettings();
    const envPass = process.env['ADMIN_PASSWORD']?.trim();
    if (envPass || settings.adminPasswordHash) {
      throw new StationValidationError(409, 'Admin password is already configured.');
    }
    if (password.length < 4) {
      throw new StationValidationError(400, 'Admin password must be at least 4 characters.');
    }
    if (password !== confirmPassword) {
      throw new StationValidationError(400, 'Passwords do not match.');
    }

    const passwordHash = hashPassword(password);
    const [updated] = await db
      .update(stationSettings)
      .set({
        adminPasswordHash: passwordHash,
        revision: sql`${stationSettings.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(stationSettings.id, 1))
      .returning({ revision: stationSettings.revision });

    void publishStationSync(updated?.revision ?? 0);
    return await getOrCreateLocalAdminUser();
  } catch (error) {
    wrapDbError('setupFirstAdminPublic failed', error);
  }
}

export async function loginStationAccount(
  identifier: string,
  password: string
): Promise<{ role: UserRole; user: DbUserRow }> {
  try {
    const cleanId = identifier.trim();
    if (!cleanId || !password) {
      throw new StationValidationError(
        400,
        'Please enter your username/Gmail and password.'
      );
    }

    const settings = await ensureStationSettings();

    if (cleanId.toLowerCase() === 'admin') {
      const envPass = process.env['ADMIN_PASSWORD']?.trim();
      if (envPass) {
        if (!verifyConstantTimeString(password, envPass)) {
          throw new StationValidationError(401, 'Invalid username/Gmail or password.');
        }
        return { role: 'admin', user: await getOrCreateLocalAdminUser() };
      }

      if (!settings.adminPasswordHash) {
        throw new StationValidationError(
          403,
          'Admin password has not been set up yet. Use First-Run Admin Setup below.'
        );
      }

      if (!verifyPassword(password, settings.adminPasswordHash)) {
        throw new StationValidationError(401, 'Invalid username/Gmail or password.');
      }

      return { role: 'admin', user: await getOrCreateLocalAdminUser() };
    }

    const matches = await db
      .select()
      .from(users)
      .where(or(ilike(users.username, cleanId), ilike(users.email, cleanId)));

    const matched = matches.find(
      (u) => typeof u.passwordHash === 'string' && verifyPassword(password, u.passwordHash)
    );

    if (!matched) {
      throw new StationValidationError(401, 'Invalid username/Gmail or password.');
    }

    return { role: matched.role === 'admin' ? 'admin' : 'customer', user: matched };
  } catch (error) {
    wrapDbError('loginStationAccount failed', error);
  }
}

export async function registerCustomerAccount(params: {
  fullName: string;
  username: string;
  gmail: string;
  phone: string;
  address: string;
  password: string;
}): Promise<DbUserRow> {
  try {
    await ensureStationSettings();
    const { fullName, username, gmail, phone, address, password } = params;

    if (!fullName || !username || !gmail || !phone || !address || !password) {
      throw new StationValidationError(400, 'Please fill in all fields.');
    }
    if (password.length < 4) {
      throw new StationValidationError(400, 'Password must be at least 4 characters.');
    }
    if (username.toLowerCase() === 'admin' || gmail.toLowerCase() === 'admin') {
      throw new StationValidationError(
        400,
        'This username is reserved. Please choose another one.'
      );
    }

    const duplicates = await db
      .select()
      .from(users)
      .where(or(ilike(users.username, username), ilike(users.email, gmail)));

    if (duplicates.length > 0) {
      throw new StationValidationError(409, 'Username or Gmail is already registered.');
    }

    const [created] = await db
      .insert(users)
      .values({
        uid: `local_${crypto.randomUUID()}`,
        email: gmail,
        fullName,
        username,
        phone,
        address,
        passwordHash: hashPassword(password),
        role: 'customer',
        theme: 'light',
      })
      .returning();

    const [updatedSettings] = await db
      .update(stationSettings)
      .set({ revision: sql`${stationSettings.revision} + 1`, updatedAt: new Date() })
      .where(eq(stationSettings.id, 1))
      .returning({ revision: stationSettings.revision });

    void publishStationSync(updatedSettings?.revision ?? 0);
    return created;
  } catch (error) {
    wrapDbError('registerCustomerAccount failed', error);
  }
}

export async function changeCustomerPassword(
  userId: number,
  currentPassword: string,
  newPassword: string,
  confirmPassword: string
) {
  try {
    const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    const user = rows[0];
    if (!user) {
      throw new StationValidationError(404, 'Account not found.');
    }
    if (user.passwordHash && !verifyPassword(currentPassword, user.passwordHash)) {
      throw new StationValidationError(400, 'Current password is incorrect.');
    }
    if (newPassword.length < 4) {
      throw new StationValidationError(400, 'New password must be at least 4 characters.');
    }
    if (newPassword !== confirmPassword) {
      throw new StationValidationError(400, 'New password and confirmation do not match.');
    }

    await db
      .update(users)
      .set({ passwordHash: hashPassword(newPassword) })
      .where(eq(users.id, userId));
  } catch (error) {
    wrapDbError('changeCustomerPassword failed', error);
  }
}

export async function unlockAdminAccess(uid: string, password: string) {
  try {
    const settings = await ensureStationSettings();
    const envPass = process.env['ADMIN_PASSWORD']?.trim();

    if (envPass) {
      if (!verifyConstantTimeString(password, envPass)) {
        throw new StationValidationError(401, 'Invalid admin password.');
      }
    } else if (!settings.adminPasswordHash) {
      throw new StationValidationError(
        403,
        'Admin password has not been set up yet. Use First-Run Admin Setup.'
      );
    } else if (!verifyPassword(password, settings.adminPasswordHash)) {
      throw new StationValidationError(401, 'Invalid admin password.');
    }

    await db.update(users).set({ role: 'admin' }).where(eq(users.uid, uid));
  } catch (error) {
    wrapDbError('unlockAdminAccess failed', error);
  }
}

export async function switchUserRoleToCustomer(uid: string) {
  try {
    await db.update(users).set({ role: 'customer' }).where(eq(users.uid, uid));
  } catch (error) {
    wrapDbError('switchUserRoleToCustomer failed', error);
  }
}

export async function getStationRevision(): Promise<number> {
  try {
    const settings = await ensureStationSettings();
    return settings.revision;
  } catch (error) {
    wrapDbError('getStationRevision failed', error);
  }
}

function mapCustomerRow(row: typeof customers.$inferSelect): CustomerRecord {
  return {
    name: row.name,
    roundCount: row.roundCount,
    slimCount: row.slimCount,
    totalAmountSpent: Number(row.totalAmountSpent) || 0,
    totalCashTendered: Number(row.totalCashTendered) || 0,
    totalChangeReceived: Number(row.totalChangeReceived) || 0,
    date: row.date,
    time: row.time,
    dateTime: row.dateTime,
  };
}

function mapHistoryRow(row: typeof transactions.$inferSelect): HistoryEntry {
  return {
    name: row.name,
    items: row.items,
    roundQty: row.roundQty,
    slimQty: row.slimQty,
    total: Number(row.total) || 0,
    status: row.status,
    note: row.note ?? null,
    date: row.date,
    time: row.time,
    dateTime: row.dateTime,
  };
}

function mapOrderRow(row: typeof onlineOrders.$inferSelect): OnlineOrder {
  return {
    id: row.orderCode,
    customerName: row.customerName,
    customerUsername: row.customerUsername,
    phone: row.phone,
    address: row.address,
    roundQty: row.roundQty,
    slimQty: row.slimQty,
    items: row.items,
    total: Number(row.total) || 0,
    fulfillment: row.fulfillment === 'Pick-up' ? 'Pick-up' : 'Delivery',
    paymentMethod: row.paymentMethod,
    note: row.note,
    status:
      row.status === 'Out for Delivery' ||
      row.status === 'Completed' ||
      row.status === 'Cancelled'
        ? row.status
        : 'Pending',
    date: row.date,
    time: row.time,
    dateTime: row.dateTime,
    completedAt: row.completedAt ?? undefined,
    timestamp: Number(row.timestampMs) || 0,
    feedbackRating: row.feedbackRating ?? null,
    feedbackComment: row.feedbackComment ?? null,
    feedbackAt: row.feedbackAt ?? null,
  };
}

export async function getStateForUser(user: DbUserRow): Promise<StationState> {
  try {
    const settings = await ensureStationSettings();

    if (user.role === 'admin') {
      const [custRows, histRows, orderRows] = await Promise.all([
        db.select().from(customers).orderBy(customers.id),
        db.select().from(transactions).orderBy(desc(transactions.id)),
        db.select().from(onlineOrders).orderBy(desc(onlineOrders.id)),
      ]);

      return {
        rev: settings.revision,
        lifetime: {
          sales: Number(settings.lifetimeSales) || 0,
          refills: settings.lifetimeRefills,
        },
        activeCustomers: custRows.map(mapCustomerRow),
        history: histRows.map(mapHistoryRow),
        customerOrders: orderRows.map(mapOrderRow),
        account: null,
      };
    }

    const fullName = user.fullName.trim();
    const username = user.username.trim();

    const [custRows, histRows, orderRows] = await Promise.all([
      db
        .select()
        .from(customers)
        .where(
          or(
            eq(customers.userId, user.id),
            ilike(customers.name, fullName),
            ilike(customers.name, username)
          )
        ),
      db
        .select()
        .from(transactions)
        .where(
          or(
            eq(transactions.userId, user.id),
            ilike(transactions.name, fullName),
            ilike(transactions.name, username)
          )
        )
        .orderBy(desc(transactions.id)),
      db
        .select()
        .from(onlineOrders)
        .where(
          or(
            eq(onlineOrders.userId, user.id),
            ilike(onlineOrders.customerName, fullName),
            ilike(onlineOrders.customerUsername, username)
          )
        )
        .orderBy(desc(onlineOrders.id)),
    ]);

    return {
      rev: settings.revision,
      lifetime: { sales: 0, refills: 0 },
      activeCustomers: custRows.map(mapCustomerRow),
      history: histRows.map(mapHistoryRow),
      customerOrders: orderRows.map(mapOrderRow),
      account: toPublicAccount(user),
    };
  } catch (error) {
    wrapDbError('getStateForUser failed', error);
  }
}

export async function recordStationSale(
  name: string,
  roundUnits: number,
  slimUnits: number,
  cash: number,
  note: string | null,
  linkedUserId: number | null = null
) {
  try {
    await ensureStationSettings();
    const items = roundUnits + slimUnits;
    const total = Math.round(items * PRICE_PER_GALLON * 100) / 100;
    const changeValue = cash >= total ? Math.round((cash - total) * 100) / 100 : 0;
    const { date, time, dateTime } = formatNowParts();

    let nextRev = 0;
    await db.transaction(async (tx) => {
      const existingCust = await tx
        .select()
        .from(customers)
        .where(ilike(customers.name, name))
        .limit(1);

      let customerId: number;
      if (existingCust.length > 0) {
        const current = existingCust[0];
        const [updated] = await tx
          .update(customers)
          .set({
            userId: current.userId ?? linkedUserId,
            roundCount: current.roundCount + roundUnits,
            slimCount: current.slimCount + slimUnits,
            totalAmountSpent: Math.round((current.totalAmountSpent + total) * 100) / 100,
            totalCashTendered: Math.round((current.totalCashTendered + cash) * 100) / 100,
            totalChangeReceived:
              Math.round((current.totalChangeReceived + changeValue) * 100) / 100,
            date,
            time,
            dateTime,
            updatedAt: new Date(),
          })
          .where(eq(customers.id, current.id))
          .returning();
        customerId = updated.id;
      } else {
        const [inserted] = await tx
          .insert(customers)
          .values({
            userId: linkedUserId,
            name,
            roundCount: roundUnits,
            slimCount: slimUnits,
            totalAmountSpent: total,
            totalCashTendered: cash,
            totalChangeReceived: changeValue,
            date,
            time,
            dateTime,
          })
          .returning();
        customerId = inserted.id;
      }

      await tx.insert(transactions).values({
        customerId,
        userId: linkedUserId,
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

      const [updatedSettings] = await tx
        .update(stationSettings)
        .set({
          lifetimeSales: sql`ROUND((${stationSettings.lifetimeSales} + ${total})::numeric, 2)::double precision`,
          lifetimeRefills: sql`${stationSettings.lifetimeRefills} + ${items}`,
          revision: sql`${stationSettings.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(stationSettings.id, 1))
        .returning({ revision: stationSettings.revision });
      nextRev = updatedSettings?.revision ?? 0;
    });
    void publishStationSync(nextRev);
  } catch (error) {
    wrapDbError('recordStationSale failed', error);
  }
}

export async function placeCustomerOrder(
  user: DbUserRow,
  params: {
    roundQty: number;
    slimQty: number;
    fulfillment: FulfillmentMethod;
    address: string;
    phone: string;
    note: string;
  }
) {
  try {
    await ensureStationSettings();
    const items = params.roundQty + params.slimQty;
    const total = Math.round(items * PRICE_PER_GALLON * 100) / 100;
    const { date, time, dateTime } = formatNowParts();
    const orderCode = `ORD-${Date.now()}-${crypto.randomInt(100, 999)}`;

    let nextRev = 0;
    await db.transaction(async (tx) => {
      await tx.insert(onlineOrders).values({
        orderCode,
        userId: user.id,
        customerName: user.fullName,
        customerUsername: user.username,
        phone: params.phone,
        address: params.fulfillment === 'Delivery' ? params.address : 'Station Pick-up',
        roundQty: params.roundQty,
        slimQty: params.slimQty,
        items,
        total,
        fulfillment: params.fulfillment,
        paymentMethod: 'Cash',
        note: params.note,
        status: 'Pending',
        date,
        time,
        dateTime,
        timestampMs: Date.now(),
      });

      const [updatedSettings] = await tx
        .update(stationSettings)
        .set({
          revision: sql`${stationSettings.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(stationSettings.id, 1))
        .returning({ revision: stationSettings.revision });
      nextRev = updatedSettings?.revision ?? 0;
    });
    void publishStationSync(nextRev);
  } catch (error) {
    wrapDbError('placeCustomerOrder failed', error);
  }
}

export async function updateOnlineOrderStatus(
  user: DbUserRow,
  orderCode: string,
  newStatus: string
): Promise<{ customerName?: string }> {
  try {
    await ensureStationSettings();
    const rows = await db
      .select()
      .from(onlineOrders)
      .where(eq(onlineOrders.orderCode, orderCode))
      .limit(1);

    const order = rows[0];
    if (!order) {
      throw new StationValidationError(404, 'Order not found.');
    }

    if (user.role !== 'admin') {
      const ownsOrder =
        order.userId === user.id ||
        order.customerUsername.toLowerCase() === user.username.toLowerCase() ||
        order.customerName.toLowerCase() === user.fullName.toLowerCase();
      if (!ownsOrder) {
        throw new StationValidationError(403, 'Unauthorized.');
      }
      if (newStatus !== 'Cancelled' || order.status !== 'Pending') {
        throw new StationValidationError(400, 'Only pending orders can be cancelled.');
      }
      let nextRev = 0;
      await db.transaction(async (tx) => {
        await tx
          .update(onlineOrders)
          .set({ status: 'Cancelled' })
          .where(eq(onlineOrders.id, order.id));
        const [updatedSettings] = await tx
          .update(stationSettings)
          .set({ revision: sql`${stationSettings.revision} + 1`, updatedAt: new Date() })
          .where(eq(stationSettings.id, 1))
          .returning({ revision: stationSettings.revision });
        nextRev = updatedSettings?.revision ?? 0;
      });
      void publishStationSync(nextRev);
      return {};
    }

    if (newStatus === 'Cancelled') {
      if (order.status === 'Completed') {
        throw new StationValidationError(400, 'Completed orders cannot be cancelled.');
      }
      let nextRev = 0;
      await db.transaction(async (tx) => {
        await tx
          .update(onlineOrders)
          .set({ status: 'Cancelled' })
          .where(eq(onlineOrders.id, order.id));
        const [updatedSettings] = await tx
          .update(stationSettings)
          .set({ revision: sql`${stationSettings.revision} + 1`, updatedAt: new Date() })
          .where(eq(stationSettings.id, 1))
          .returning({ revision: stationSettings.revision });
        nextRev = updatedSettings?.revision ?? 0;
      });
      void publishStationSync(nextRev);
      return {};
    }

    if (newStatus === 'Out for Delivery') {
      if (order.status !== 'Pending') {
        throw new StationValidationError(400, 'Only pending orders can be marked Out for Delivery.');
      }
      let nextRev = 0;
      await db.transaction(async (tx) => {
        await tx
          .update(onlineOrders)
          .set({ status: 'Out for Delivery' })
          .where(eq(onlineOrders.id, order.id));
        const [updatedSettings] = await tx
          .update(stationSettings)
          .set({ revision: sql`${stationSettings.revision} + 1`, updatedAt: new Date() })
          .where(eq(stationSettings.id, 1))
          .returning({ revision: stationSettings.revision });
        nextRev = updatedSettings?.revision ?? 0;
      });
      void publishStationSync(nextRev);
      return {};
    }

    if (newStatus === 'Completed') {
      if (order.status === 'Completed' || order.status === 'Cancelled') {
        throw new StationValidationError(400, 'Order already finalized.');
      }
      const labelNote = `Online Order (${order.fulfillment} • Cash)`;
      await recordStationSale(
        order.customerName,
        order.roundQty,
        order.slimQty,
        Number(order.total),
        labelNote,
        order.userId
      );
      let nextRev = 0;
      await db.transaction(async (tx) => {
        await tx
          .update(onlineOrders)
          .set({
            status: 'Completed',
            completedAt: formatNowParts().dateTime,
          })
          .where(eq(onlineOrders.id, order.id));
        const [updatedSettings] = await tx
          .update(stationSettings)
          .set({ revision: sql`${stationSettings.revision} + 1`, updatedAt: new Date() })
          .where(eq(stationSettings.id, 1))
          .returning({ revision: stationSettings.revision });
        nextRev = updatedSettings?.revision ?? 0;
      });
      void publishStationSync(nextRev);
      return { customerName: order.customerName };
    }

    throw new StationValidationError(400, 'Invalid status update.');
  } catch (error) {
    wrapDbError('updateOnlineOrderStatus failed', error);
  }
}

export async function deleteOnlineOrder(orderCode: string) {
  try {
    await ensureStationSettings();
    const rows = await db
      .select()
      .from(onlineOrders)
      .where(eq(onlineOrders.orderCode, orderCode))
      .limit(1);

    const order = rows[0];
    if (!order) {
      throw new StationValidationError(404, 'Order not found.');
    }

    let nextRev = 0;
    await db.transaction(async (tx) => {
      await tx.delete(onlineOrders).where(eq(onlineOrders.id, order.id));
      const [updatedSettings] = await tx
        .update(stationSettings)
        .set({ revision: sql`${stationSettings.revision} + 1`, updatedAt: new Date() })
        .where(eq(stationSettings.id, 1))
        .returning({ revision: stationSettings.revision });
      nextRev = updatedSettings?.revision ?? 0;
    });
    void publishStationSync(nextRev);
  } catch (error) {
    wrapDbError('deleteOnlineOrder failed', error);
  }
}

export async function submitOrderFeedback(
  user: DbUserRow,
  orderCode: string,
  rating: number,
  comment: string
) {
  try {
    await ensureStationSettings();
    if (!orderCode) {
      throw new StationValidationError(400, 'Order ID is required.');
    }
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw new StationValidationError(400, 'Please select a star rating from 1 to 5.');
    }
    const cleanComment = comment.trim();
    if (!cleanComment) {
      throw new StationValidationError(400, 'Please share your experience or feedback.');
    }
    if (cleanComment.length > 500) {
      throw new StationValidationError(400, 'Feedback must be 500 characters or fewer.');
    }

    const rows = await db
      .select()
      .from(onlineOrders)
      .where(eq(onlineOrders.orderCode, orderCode))
      .limit(1);

    const order = rows[0];
    if (!order) {
      throw new StationValidationError(404, 'Order not found.');
    }

    const ownsOrder =
      order.userId === user.id ||
      order.customerUsername.toLowerCase() === user.username.toLowerCase() ||
      order.customerName.toLowerCase() === user.fullName.toLowerCase();
    if (!ownsOrder) {
      throw new StationValidationError(403, 'Unauthorized.');
    }

    if (order.status !== 'Completed') {
      throw new StationValidationError(400, 'Feedback can only be submitted for completed orders.');
    }

    const feedbackAt = formatNowParts().dateTime;
    let nextRev = 0;
    await db.transaction(async (tx) => {
      await tx
        .update(onlineOrders)
        .set({
          feedbackRating: rating,
          feedbackComment: cleanComment,
          feedbackAt,
        })
        .where(eq(onlineOrders.id, order.id));
      const [updatedSettings] = await tx
        .update(stationSettings)
        .set({ revision: sql`${stationSettings.revision} + 1`, updatedAt: new Date() })
        .where(eq(stationSettings.id, 1))
        .returning({ revision: stationSettings.revision });
      nextRev = updatedSettings?.revision ?? 0;
    });
    void publishStationSync(nextRev);
  } catch (error) {
    wrapDbError('submitOrderFeedback failed', error);
  }
}

export async function deleteCustomerRecord(name: string) {
  try {
    await ensureStationSettings();
    const found = await db
      .select()
      .from(customers)
      .where(ilike(customers.name, name))
      .limit(1);

    const target = found[0];
    if (!target) {
      throw new StationValidationError(404, 'Customer not found.');
    }

    const totalUnits = target.roundCount + target.slimCount;

    let nextRev = 0;
    await db.transaction(async (tx) => {
      await tx.delete(transactions).where(ilike(transactions.name, target.name));
      await tx.delete(customers).where(eq(customers.id, target.id));
      const [updatedSettings] = await tx
        .update(stationSettings)
        .set({
          lifetimeSales: sql`GREATEST(0, ROUND((${stationSettings.lifetimeSales} - ${target.totalAmountSpent})::numeric, 2)::double precision)`,
          lifetimeRefills: sql`GREATEST(0, ${stationSettings.lifetimeRefills} - ${totalUnits})`,
          revision: sql`${stationSettings.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(stationSettings.id, 1))
        .returning({ revision: stationSettings.revision });
      nextRev = updatedSettings?.revision ?? 0;
    });
    void publishStationSync(nextRev);
  } catch (error) {
    wrapDbError('deleteCustomerRecord failed', error);
  }
}

export async function updateCustomerProfile(
  user: DbUserRow,
  params: {
    fullName: string;
    username: string;
    gmail: string;
    phone: string;
    address: string;
  }
): Promise<PublicCustomerAccount> {
  try {
    if (
      params.username.toLowerCase() === 'admin' ||
      params.gmail.toLowerCase() === 'admin'
    ) {
      throw new StationValidationError(
        400,
        'This username is reserved. Please choose another one.'
      );
    }

    const existing = await db
      .select()
      .from(users)
      .where(ilike(users.username, params.username));

    const conflict = existing.find((u) => u.id !== user.id);
    if (conflict) {
      throw new StationValidationError(
        409,
        'Username is already used by another account.'
      );
    }

    const [updated] = await db
      .update(users)
      .set({
        fullName: params.fullName,
        username: params.username,
        email: params.gmail,
        phone: params.phone,
        address: params.address,
      })
      .where(eq(users.id, user.id))
      .returning();

    const [updatedSettings] = await db
      .update(stationSettings)
      .set({ revision: sql`${stationSettings.revision} + 1`, updatedAt: new Date() })
      .where(eq(stationSettings.id, 1))
      .returning({ revision: stationSettings.revision });

    void publishStationSync(updatedSettings?.revision ?? 0);
    return toPublicAccount(updated);
  } catch (error) {
    wrapDbError('updateCustomerProfile failed', error);
  }
}

export async function updateUserTheme(userId: number, theme: ThemeMode) {
  try {
    await db
      .update(users)
      .set({ theme: theme === 'dark' ? 'dark' : 'light' })
      .where(eq(users.id, userId));
  } catch (error) {
    wrapDbError('updateUserTheme failed', error);
  }
}

export async function getAllCustomersForExport(): Promise<CustomerRecord[]> {
  try {
    const rows = await db.select().from(customers).orderBy(customers.id);
    return rows.map(mapCustomerRow);
  } catch (error) {
    wrapDbError('getAllCustomersForExport failed', error);
  }
}

export async function answerJohnKenFromDb(rawQuery: string): Promise<JohnKenAnswer> {
  try {
    const settings = await ensureStationSettings();
    const [custRows, histRows, orderRows] = await Promise.all([
      db.select().from(customers),
      db.select().from(transactions).orderBy(desc(transactions.id)),
      db.select().from(onlineOrders).orderBy(desc(onlineOrders.id)),
    ]);

    const query = rawQuery.toLowerCase().trim();
    let totalRound = 0;
    let totalSlim = 0;
    for (const c of custRows) {
      totalRound += c.roundCount;
      totalSlim += c.slimCount;
    }

    const pendingOrders = orderRows.filter(
      (o) => o.status === 'Pending' || o.status === 'Out for Delivery'
    );

    if (
      query.includes('how much') ||
      query.includes('status') ||
      query.includes('record') ||
      query.includes('customer')
    ) {
      for (const c of custRows) {
        if (query.includes(c.name.toLowerCase())) {
          return {
            title: `Customer Record for ${c.name}`,
            bullets: [
              `Total Spent: PHP ${Number(c.totalAmountSpent).toFixed(2)}`,
              `Gallons Ordered: ${c.roundCount} Round, ${c.slimCount} Slim (${c.roundCount + c.slimCount} total)`,
              `Cash Tendered: PHP ${Number(c.totalCashTendered).toFixed(2)} | Change Received: PHP ${Number(c.totalChangeReceived).toFixed(2)}`,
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
          (o) =>
            `${o.customerName} — ${o.items} unit(s) (PHP ${Number(o.total).toFixed(2)}) [${o.status}]`
        ),
      };
    }

    if (query.includes('today') || query.includes('recent sale') || query.includes('sales today')) {
      const todayStr = formatNowParts().date;
      let count = 0;
      let sessionSales = 0;
      let sessionItems = 0;
      for (const h of histRows) {
        if ((!h.date || h.date === todayStr) && h.status === 'Paid') {
          count += 1;
          sessionSales += Number(h.total);
          sessionItems += h.items;
        }
      }
      return {
        title: `Today's Sales Analysis (${todayStr})`,
        bullets: [
          `Completed Orders Today: ${count}`,
          `Refills Completed Today: ${sessionItems} units`,
          `Today's Sales Revenue: PHP ${sessionSales.toFixed(2)}`,
          `All-Time Lifetime Sales: PHP ${Number(settings.lifetimeSales).toFixed(2)}`,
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
          `Lifetime Sales: PHP ${Number(settings.lifetimeSales).toFixed(2)}`,
          `Total Refills Sold: ${settings.lifetimeRefills} gallons`,
          `Gallon Breakdown: ${totalRound} Round & ${totalSlim} Slim`,
          `Active Customers: ${custRows.length} recorded`,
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
      if (custRows.length === 0) {
        return {
          title: 'Top Customers',
          bullets: ['No customer records have been saved yet.'],
        };
      }
      const sorted = [...custRows].sort(
        (a, b) => Number(b.totalAmountSpent) - Number(a.totalAmountSpent)
      );
      return {
        title: 'Top Customers by Spend',
        bullets: sorted
          .slice(0, 3)
          .map(
            (c, idx) =>
              `${idx + 1}. ${c.name} — PHP ${Number(c.totalAmountSpent).toFixed(2)} (${c.roundCount + c.slimCount} refills)`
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
          `Lifetime Total Sales: PHP ${Number(settings.lifetimeSales).toFixed(2)}`,
          `Paid Gallons Dispensed: ${settings.lifetimeRefills} units (at PHP ${PRICE_PER_GALLON.toFixed(2)} each)`,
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
  } catch (error) {
    wrapDbError('answerJohnKenFromDb failed', error);
  }
}

export type RoleCheck = UserRole;
