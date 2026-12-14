import { useCallback, useEffect, useRef, useState } from 'react';
import { AuthScreen } from './components/AuthScreen';
import { AdminPortal } from './components/AdminPortal';
import { CustomerPortal } from './components/CustomerPortal';
import { PhoneDownloadPage } from './components/PhoneDownloadPage';
import {
  ConfirmDialog,
  ToastBanner,
  type ConfirmState,
  type ToastMessage,
} from './components/ToastAndConfirm';
import { ApiError, apiRequest } from './lib/api';
import { getFreshIdToken, logOut, subscribeToAuth } from './lib/firebase';
import type { PublicCustomerAccount, StationState, UserRole } from './types';

const EMPTY_STATE: StationState = {
  rev: 0,
  lifetime: { sales: 0, refills: 0 },
  activeCustomers: [],
  history: [],
  customerOrders: [],
  account: null,
};

const LOCAL_SYNC_STORAGE_KEY = 'jk_station_sync_ping';

export default function App() {
  const isPhoneDownloadPage =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('download') === 'app';

  const [authReady, setAuthReady] = useState(false);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [authRole, setAuthRole] = useState<UserRole | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [customerAccount, setCustomerAccount] = useState<PublicCustomerAccount | null>(null);
  const [stationState, setStationState] = useState<StationState>(EMPTY_STATE);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const lastRevRef = useRef(0);
  const syncChannelRef = useRef<BroadcastChannel | null>(null);
  const authTokenRef = useRef<string | null>(null);
  authTokenRef.current = authToken;

  const syncInFlightRef = useRef(false);
  const pendingForceRef = useRef(false);
  const wsConnectedRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);

  const notify = useCallback((type: 'success' | 'error', text: string) => {
    setToast({ id: Date.now(), type, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const checkAuthStatus = useCallback(async () => {
    try {
      const res = await apiRequest<{ ok: true; needsAdminSetup: boolean }>('/api/auth/status');
      setNeedsAdminSetup(res.needsAdminSetup);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void checkAuthStatus();
  }, [checkAuthStatus]);

  const resolveActiveToken = useCallback(
    async (overrideToken?: string, forceRefresh = false): Promise<string | null> => {
      if (overrideToken) return overrideToken;
      const current = authTokenRef.current;
      if (current && current.startsWith('jk.')) return current;
      return (await getFreshIdToken(forceRefresh)) ?? current;
    },
    []
  );

  const handleSessionExpired = useCallback(() => {
    document.documentElement.classList.remove('dark');
    authTokenRef.current = null;
    lastRevRef.current = 0;
    setAuthRole(null);
    setAuthToken(null);
    setCustomerAccount(null);
    setStationState(EMPTY_STATE);
    void checkAuthStatus();
    notify('error', 'Your session expired. Please sign in again.');
  }, [checkAuthStatus, notify]);

  const syncFromServer = useCallback(
    async (force = false, overrideToken?: string) => {
      if (syncInFlightRef.current) {
        if (force) pendingForceRef.current = true;
        return;
      }

      syncInFlightRef.current = true;
      let runForce = force;
      let tokenOverride = overrideToken;

      try {
        while (true) {
          pendingForceRef.current = false;
          const activeToken = await resolveActiveToken(tokenOverride);
          tokenOverride = undefined;
          if (!activeToken) break;

          try {
            let shouldFetchState = runForce || lastRevRef.current === 0;
            if (!shouldFetchState) {
              const revRes = await apiRequest<{ rev: number }>('/api/rev', {
                token: activeToken,
              });
              shouldFetchState = revRes.rev !== lastRevRef.current;
            }

            if (shouldFetchState) {
              const nextState = await apiRequest<StationState>('/api/state', {
                token: activeToken,
              });
              const nextRev = nextState.rev || 0;
              if (runForce || nextRev >= lastRevRef.current || nextRev !== lastRevRef.current) {
                lastRevRef.current = nextRev;
                setStationState(nextState);
                if (nextState.account) {
                  setCustomerAccount(nextState.account);
                }
              }
              if (!activeToken.startsWith('jk.') && activeToken !== authTokenRef.current) {
                authTokenRef.current = activeToken;
                setAuthToken(activeToken);
              }
            }
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
              if (activeToken.startsWith('jk.')) {
                handleSessionExpired();
                break;
              }
              const refreshed = await resolveActiveToken(undefined, true);
              if (!refreshed) {
                handleSessionExpired();
                break;
              }
              authTokenRef.current = refreshed;
              setAuthToken(refreshed);
            }
          }

          if (!pendingForceRef.current) break;
          runForce = true;
        }
      } finally {
        syncInFlightRef.current = false;
      }
    },
    [handleSessionExpired, resolveActiveToken]
  );

  // Restore Firebase Google session if one exists on load
  useEffect(() => {
    if (isPhoneDownloadPage) {
      setAuthReady(true);
      return;
    }

    const unsubscribe = subscribeToAuth(async (firebaseUser) => {
      if (!firebaseUser) {
        if (!authTokenRef.current?.startsWith('jk.')) {
          setAuthRole(null);
          setAuthToken(null);
          setCustomerAccount(null);
          setStationState(EMPTY_STATE);
        }
        setAuthReady(true);
        return;
      }

      if (authTokenRef.current?.startsWith('jk.')) {
        setAuthReady(true);
        return;
      }

      try {
        const idToken = await firebaseUser.getIdToken();
        const session = await apiRequest<{
          ok: true;
          role: UserRole;
          needsAdminSetup: boolean;
          account: PublicCustomerAccount;
        }>('/api/auth/session', { token: idToken });
        setNeedsAdminSetup(session.needsAdminSetup);
        setAuthRole(session.role);
        authTokenRef.current = idToken;
        setAuthToken(idToken);
        setCustomerAccount(session.role === 'customer' ? session.account : null);
        setSessionEpoch((n) => n + 1);
        lastRevRef.current = 0;
        await syncFromServer(true, idToken);
      } catch {
        // Let user sign in normally
      } finally {
        setAuthReady(true);
      }
    });

    return () => unsubscribe();
  }, [isPhoneDownloadPage, syncFromServer]);

  const broadcastSync = useCallback(() => {
    try {
      syncChannelRef.current?.postMessage({ t: Date.now() });
    } catch {
      // ignore
    }
    try {
      window.localStorage.setItem(LOCAL_SYNC_STORAGE_KEY, String(Date.now()));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOCAL_SYNC_STORAGE_KEY) {
        void syncFromServer(true);
      }
    };
    window.addEventListener('storage', onStorage);

    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel('jk_station_sync');
      syncChannelRef.current = ch;
      ch.onmessage = () => {
        void syncFromServer(true);
      };
    }

    return () => {
      window.removeEventListener('storage', onStorage);
      if (ch) {
        ch.close();
        syncChannelRef.current = null;
      }
    };
  }, [syncFromServer]);

  // Real-time WebSocket push + resilient fallback polling
  const isAuthenticated = Boolean(authToken && authRole) && !isPhoneDownloadPage;

  useEffect(() => {
    if (!isAuthenticated) return;

    let disposed = false;
    let reconnectTimer: number | null = null;
    let pollTimer: number | null = null;
    let backoffMs = 1000;

    const schedulePoll = () => {
      if (disposed) return;
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
      }
      const delay = wsConnectedRef.current ? 4000 : 1500;
      pollTimer = window.setTimeout(() => {
        void syncFromServer(false).finally(schedulePoll);
      }, delay);
    };

    const connectSocket = async () => {
      if (disposed) return;
      const token = await resolveActiveToken();
      if (!token || disposed) return;

      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsProtocol}//${window.location.host}/ws/sync`;

      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (disposed) {
            ws.close();
            return;
          }
          backoffMs = 1000;
          void resolveActiveToken().then((fresh) => {
            if (fresh && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'auth', token: fresh }));
            }
          });
        };

        ws.onmessage = (event) => {
          if (disposed) return;
          try {
            const msg = JSON.parse(String(event.data || '{}')) as {
              type?: string;
              rev?: number;
            };
            if (msg.type === 'auth_ok') {
              wsConnectedRef.current = true;
              const serverRev = Number(msg.rev) || 0;
              if (serverRev === 0 || serverRev !== lastRevRef.current) {
                void syncFromServer(true);
              }
            } else if (msg.type === 'sync') {
              const serverRev = Number(msg.rev) || 0;
              if (serverRev === 0 || serverRev !== lastRevRef.current) {
                void syncFromServer(true);
              }
            }
          } catch {
            // ignore
          }
        };

        ws.onclose = () => {
          wsConnectedRef.current = false;
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          if (!disposed) {
            const wait = backoffMs;
            backoffMs = Math.min(10000, backoffMs * 2);
            reconnectTimer = window.setTimeout(() => {
              void connectSocket();
            }, wait);
          }
        };

        ws.onerror = () => {
          wsConnectedRef.current = false;
        };
      } catch {
        wsConnectedRef.current = false;
        if (!disposed) {
          const wait = backoffMs;
          backoffMs = Math.min(10000, backoffMs * 2);
          reconnectTimer = window.setTimeout(() => {
            void connectSocket();
          }, wait);
        }
      }
    };

    void connectSocket();
    schedulePoll();

    const onFocus = () => {
      void syncFromServer(true);
      if (!wsConnectedRef.current && !wsRef.current) {
        void connectSocket();
      }
    };
    const onVisibility = () => {
      if (!document.hidden) {
        void syncFromServer(true);
        if (!wsConnectedRef.current && !wsRef.current) {
          void connectSocket();
        }
      }
    };
    const onOnline = () => {
      void syncFromServer(true);
      if (!wsConnectedRef.current && !wsRef.current) {
        void connectSocket();
      }
    };

    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      wsConnectedRef.current = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isAuthenticated, sessionEpoch, resolveActiveToken, syncFromServer]);

  // Keep open WebSocket updated if token rotates (e.g. Firebase refresh)
  useEffect(() => {
    if (!authToken || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'auth', token: authToken }));
  }, [authToken]);

  async function handleAuthSuccess(payload: {
    role: UserRole;
    token: string;
    account: PublicCustomerAccount | null;
  }) {
    setAuthRole(payload.role);
    authTokenRef.current = payload.token;
    setAuthToken(payload.token);
    setCustomerAccount(payload.account);
    setNeedsAdminSetup(false);
    setSessionEpoch((n) => n + 1);
    lastRevRef.current = 0;
    await syncFromServer(true, payload.token);
  }

  async function handleLogout() {
    document.documentElement.classList.remove('dark');
    try {
      await logOut();
    } catch {
      // ignore
    }
    authTokenRef.current = null;
    setAuthRole(null);
    setAuthToken(null);
    setCustomerAccount(null);
    setStationState(EMPTY_STATE);
    lastRevRef.current = 0;
    void checkAuthStatus();
  }

  async function handleConfirmAction() {
    if (!confirmState) return;
    setConfirmBusy(true);
    try {
      await confirmState.onConfirm();
    } finally {
      setConfirmBusy(false);
      setConfirmState(null);
    }
  }

  return (
    <>
      {isPhoneDownloadPage ? (
        <PhoneDownloadPage />
      ) : !authReady ? (
        <div className="min-h-screen bg-gradient-to-br from-blue-700 via-blue-600 to-sky-700 flex items-center justify-center">
          <div className="rounded-xl bg-white/95 px-6 py-4 text-sm font-semibold text-slate-700 shadow-lg">
            Loading station portal...
          </div>
        </div>
      ) : !authToken || !authRole ? (
        <AuthScreen
          needsAdminSetup={needsAdminSetup}
          onAuthSuccess={(p) => void handleAuthSuccess(p)}
          onNotify={notify}
        />
      ) : authRole === 'admin' ? (
        <AdminPortal
          token={authToken}
          state={stationState}
          onRefresh={() => syncFromServer(true)}
          onBroadcastSync={broadcastSync}
          onLogout={() => void handleLogout()}
          onNotify={notify}
          onRequestConfirm={setConfirmState}
        />
      ) : customerAccount ? (
        <CustomerPortal
          token={authToken}
          account={customerAccount}
          state={stationState}
          onAccountUpdate={(acc, newToken) => {
            setCustomerAccount(acc);
            if (newToken) {
              authTokenRef.current = newToken;
              setAuthToken(newToken);
            }
          }}
          onRefresh={() => syncFromServer(true)}
          onBroadcastSync={broadcastSync}
          onLogout={() => void handleLogout()}
          onNotify={notify}
          onRequestConfirm={setConfirmState}
        />
      ) : null}

      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
      <ConfirmDialog
        confirmState={confirmState}
        busy={confirmBusy}
        onCancel={() => setConfirmState(null)}
      />
    </>
  );
}
