import { EventEmitter } from 'node:events';
import { Client } from 'pg';
import { createPool } from '../db/index.ts';

const CHANNEL_NAME = 'station_sync';
const syncBus = new EventEmitter();
syncBus.setMaxListeners(200);

let listenerStarted = false;
let activeClient: Client | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

export function emitStationSync(rev = 0): void {
  syncBus.emit('sync', rev);
}

export function onStationSync(listener: (rev: number) => void): () => void {
  syncBus.on('sync', listener);
  return () => {
    syncBus.off('sync', listener);
  };
}

export async function publishStationSync(rev?: number): Promise<void> {
  const safeRev = typeof rev === 'number' && Number.isFinite(rev) ? rev : 0;
  emitStationSync(safeRev);

  if (!process.env['SQL_HOST']) return;
  try {
    const pool = createPool();
    await pool.query('SELECT pg_notify($1, $2)', [CHANNEL_NAME, String(safeRev)]);
  } catch {
    // Local event bus still fired; polling & reconnect cover transient pg_notify failures
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectListenerClient();
  }, 5000);
}

async function connectListenerClient(): Promise<void> {
  if (!process.env['SQL_HOST']) return;

  if (activeClient) {
    try {
      await activeClient.end();
    } catch {
      // ignore
    }
    activeClient = null;
  }

  const client = new Client({
    host: process.env['SQL_HOST'],
    user: process.env['SQL_USER'],
    password: process.env['SQL_PASSWORD'],
    database: process.env['SQL_DB_NAME'],
    connectionTimeoutMillis: 15000,
    keepAlive: true,
  });

  activeClient = client;

  client.on('notification', (msg) => {
    if (msg.channel === CHANNEL_NAME) {
      const parsedRev = Number(msg.payload) || 0;
      emitStationSync(parsedRev);
    }
  });

  client.on('error', () => {
    if (activeClient === client) {
      activeClient = null;
    }
    scheduleReconnect();
  });

  client.on('end', () => {
    if (activeClient === client) {
      activeClient = null;
    }
    scheduleReconnect();
  });

  try {
    await client.connect();
    await client.query(`LISTEN ${CHANNEL_NAME}`);
  } catch {
    if (activeClient === client) {
      activeClient = null;
    }
    try {
      await client.end();
    } catch {
      // ignore
    }
    scheduleReconnect();
  }
}

export function startPostgresSyncListener(): void {
  if (listenerStarted) return;
  listenerStarted = true;
  void connectListenerClient();
}
