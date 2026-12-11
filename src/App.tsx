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

  const syncFromServer = useCallback(
    async (force = false, overrideToken?: string) => {
      const token = overrideToken ?? authToken;
      if (!token) return;
      try {
        if (!force) {
          const revRes = await apiRequest<{ rev: number }>('/api/rev', { token });
          if (revRes.rev === lastRevRef.current) return;
        }
        const nextState = await apiRequest<StationState>('/api/state', { token });
        lastRevRef.current = nextState.rev || 0;
        setStationState(nextState);
        if (nextState.account) {
          setCustomerAccount(nextState.account);
        }
      } catch {
        // ignore transient polling failure
      }
    },
    [authToken]
  );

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

  function handleLogout() {
    document.documentElement.classList.remove('dark');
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
          onLogout={handleLogout}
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
          onLogout={handleLogout}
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
