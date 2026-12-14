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
import { apiRequest } from './lib/api';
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

export default function App() {
  const isPhoneDownloadPage =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('download') === 'app';

  const [authReady, setAuthReady] = useState(false);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [authRole, setAuthRole] = useState<UserRole | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [customerAccount, setCustomerAccount] = useState<PublicCustomerAccount | null>(null);
  const [stationState, setStationState] = useState<StationState>(EMPTY_STATE);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const lastRevRef = useRef(0);
  const syncChannelRef = useRef<BroadcastChannel | null>(null);
  const authTokenRef = useRef<string | null>(null);
  authTokenRef.current = authToken;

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

  const resolveActiveToken = useCallback(async (overrideToken?: string): Promise<string | null> => {
    if (overrideToken) return overrideToken;
    const current = authTokenRef.current;
    if (current && current.startsWith('jk.')) return current;
    return (await getFreshIdToken()) ?? current;
  }, []);

  const syncFromServer = useCallback(
    async (force = false, overrideToken?: string) => {
      const activeToken = await resolveActiveToken(overrideToken);
      if (!activeToken) return;
      try {
        if (!force) {
          const revRes = await apiRequest<{ rev: number }>('/api/rev', { token: activeToken });
          if (revRes.rev === lastRevRef.current) return;
        }
        const nextState = await apiRequest<StationState>('/api/state', { token: activeToken });
        lastRevRef.current = nextState.rev || 0;
        setAuthToken(activeToken);
        setStationState(nextState);
        if (nextState.account) {
          setCustomerAccount(nextState.account);
        }
      } catch {
        // ignore transient polling failure
      }
    },
    [resolveActiveToken]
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
        setAuthToken(idToken);
        setCustomerAccount(session.role === 'customer' ? session.account : null);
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
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel('jk_station_sync');
    syncChannelRef.current = ch;
    ch.onmessage = () => {
      void syncFromServer(true);
    };
    return () => {
      ch.close();
      syncChannelRef.current = null;
    };
  }, [syncFromServer]);

  useEffect(() => {
    if (!authToken) return;
    const interval = window.setInterval(() => {
      void syncFromServer(false);
    }, 2000);

    const onFocus = () => void syncFromServer(false);
    const onVisibility = () => {
      if (!document.hidden) void syncFromServer(false);
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [authToken, syncFromServer]);

  async function handleAuthSuccess(payload: {
    role: UserRole;
    token: string;
    account: PublicCustomerAccount | null;
  }) {
    setAuthRole(payload.role);
    setAuthToken(payload.token);
    setCustomerAccount(payload.account);
    setNeedsAdminSetup(false);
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
            if (newToken) setAuthToken(newToken);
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
