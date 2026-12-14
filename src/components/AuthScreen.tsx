import { useEffect, useState, type FormEvent } from 'react';
import { Droplets, ShieldCheck, UserPlus, LogIn, Download, Smartphone } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { getFreshIdToken, signInWithGoogle } from '../lib/firebase';
import type { ApkInfo, PublicCustomerAccount, UserRole } from '../types';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

type AuthView = 'login' | 'register' | 'setup-admin';

interface AuthScreenProps {
  needsAdminSetup: boolean;
  onAuthSuccess: (payload: {
    role: UserRole;
    token: string;
    account: PublicCustomerAccount | null;
  }) => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export function AuthScreen({
  needsAdminSetup,
  onAuthSuccess,
  onNotify,
}: AuthScreenProps) {
  const [view, setView] = useState<AuthView>('login');
  const [submitting, setSubmitting] = useState(false);

  // Login form state
  const [identifier, setIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register form state
  const [fullName, setFullName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regGmail, setRegGmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regAddress, setRegAddress] = useState('');
  const [regPassword, setRegPassword] = useState('');

  // First-run admin setup state
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirm, setAdminConfirm] = useState('');

  // Hosted app package (.zip / .apk) info for Download App section
  const [apkInfo, setApkInfo] = useState<ApkInfo>({
    available: false,
    fileName: null,
    sizeBytes: 0,
    updatedAt: null,
  });

  useEffect(() => {
    let active = true;
    apiRequest<{ ok: true; apk: ApkInfo }>('/api/apk/info')
      .then((res) => {
        if (active) setApkInfo(res.apk);
      })
      .catch(() => {
        // ignore
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        ok: true;
        role: UserRole;
        token: string;
        account?: PublicCustomerAccount;
      }>('/api/login', {
        method: 'POST',
        body: { identifier: identifier.trim(), password: loginPassword },
      });
      onAuthSuccess({
        role: res.role,
        token: res.token,
        account: res.account ?? null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Login failed.';
      if (message.toLowerCase().includes('not been set up yet')) {
        setView('setup-admin');
      }
      onNotify('error', message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        ok: true;
        role: 'customer';
        token: string;
        account: PublicCustomerAccount;
      }>('/api/register', {
        method: 'POST',
        body: {
          fullName: fullName.trim(),
          username: regUsername.trim(),
          gmail: regGmail.trim(),
          phone: regPhone.trim(),
          address: regAddress.trim(),
          password: regPassword,
        },
      });
      onNotify('success', 'Account created successfully.');
      onAuthSuccess({
        role: 'customer',
        token: res.token,
        account: res.account,
      });
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAdminSetup(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        ok: true;
        role: 'admin';
        token: string;
      }>('/api/auth/setup-admin', {
        method: 'POST',
        body: { password: adminPassword, confirmPassword: adminConfirm },
      });
      onNotify('success', 'Station admin password saved.');
      onAuthSuccess({ role: 'admin', token: res.token, account: null });
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to set up admin.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGoogleLogin() {
    setSubmitting(true);
    try {
      await signInWithGoogle();
      const idToken = await getFreshIdToken(true);
      if (!idToken) {
        throw new Error('Could not complete Google sign-in.');
      }
      const res = await apiRequest<{
        ok: true;
        role: UserRole;
        account: PublicCustomerAccount;
      }>('/api/auth/session', {
        token: idToken,
      });
      onAuthSuccess({
        role: res.role,
        token: idToken,
        account: res.role === 'customer' ? res.account : null,
      });
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-700 via-blue-600 to-sky-700 px-4 py-8 flex items-center justify-center">
      <div className="w-full max-w-md rounded-2xl border border-white/15 bg-white p-7 shadow-2xl sm:p-8">
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
            <Droplets className="h-7 w-7" />
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900">
            John-Kenneth
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Water Refilling Station Portal
          </p>
        </div>

        {needsAdminSetup && view === 'login' && (
          <div className="mt-5 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-left">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div className="text-xs leading-relaxed text-amber-900">
                <p className="font-semibold">First-time station owner setup</p>
                <p className="mt-0.5 text-amber-800">
                  Set an admin password before signing in as{' '}
                  <span className="font-mono font-semibold">admin</span>.
                </p>
                <button
                  type="button"
                  onClick={() => setView('setup-admin')}
                  className="mt-2 font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-800"
                >
                  Set Up Admin Password
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="mt-6 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setView('login')}
            className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              view === 'login'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <LogIn className="h-3.5 w-3.5" />
            Sign In
          </button>
          <button
            type="button"
            onClick={() => setView('register')}
            className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              view === 'register'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" />
            Create Account
          </button>
        </div>

        {view === 'login' && (
          <form onSubmit={handleLogin} className="mt-5 space-y-3.5">
            <div>
              <label
                htmlFor="login-identifier"
                className="block text-xs font-semibold text-slate-600"
              >
                Username or Gmail
              </label>
              <input
                id="login-identifier"
                type="text"
                required
                autoComplete="username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="admin or customer@gmail.com"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-xs font-semibold text-slate-600"
              >
                Password
              </label>
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Enter password"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
            >
              {submitting ? 'Signing in...' : 'Login to System'}
            </button>

            <div className="relative py-1">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-slate-200" />
              </div>
              <div className="relative flex justify-center text-[11px] font-medium uppercase tracking-wider">
                <span className="bg-white px-2.5 text-slate-400">or</span>
              </div>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleGoogleLogin()}
              className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
              Continue with Google
            </button>
          </form>
        )}

        {view === 'register' && (
          <form onSubmit={handleRegister} className="mt-5 space-y-3">
            <div>
              <label
                htmlFor="reg-fullname"
                className="block text-xs font-semibold text-slate-600"
              >
                Full Name (matches station orders)
              </label>
              <input
                id="reg-fullname"
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Juan Dela Cruz"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="reg-username"
                  className="block text-xs font-semibold text-slate-600"
                >
                  Username
                </label>
                <input
                  id="reg-username"
                  type="text"
                  required
                  value={regUsername}
                  onChange={(e) => setRegUsername(e.target.value)}
                  placeholder="juan"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                />
              </div>
              <div>
                <label
                  htmlFor="reg-phone"
                  className="block text-xs font-semibold text-slate-600"
                >
                  Phone Number
                </label>
                <input
                  id="reg-phone"
                  type="tel"
                  required
                  value={regPhone}
                  onChange={(e) => setRegPhone(e.target.value)}
                  placeholder="09171234567"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="reg-gmail"
                className="block text-xs font-semibold text-slate-600"
              >
                Gmail
              </label>
              <input
                id="reg-gmail"
                type="email"
                required
                value={regGmail}
                onChange={(e) => setRegGmail(e.target.value)}
                placeholder="name@gmail.com"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </div>

            <div>
              <label
                htmlFor="reg-address"
                className="block text-xs font-semibold text-slate-600"
              >
                Delivery Address
              </label>
              <input
                id="reg-address"
                type="text"
                required
                value={regAddress}
                onChange={(e) => setRegAddress(e.target.value)}
                placeholder="House No., Street, Barangay"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </div>

            <div>
              <label
                htmlFor="reg-password"
                className="block text-xs font-semibold text-slate-600"
              >
                Password (min. 4 characters)
              </label>
              <input
                id="reg-password"
                type="password"
                required
                minLength={4}
                value={regPassword}
                onChange={(e) => setRegPassword(e.target.value)}
                placeholder="Create a password"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
            >
              {submitting ? 'Creating account...' : 'Create Customer Account'}
            </button>
          </form>
        )}

        {view === 'setup-admin' && (
          <form onSubmit={handleAdminSetup} className="mt-5 space-y-3.5">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
              Create the station owner password for username{' '}
              <span className="font-mono font-semibold text-slate-900">admin</span>.
            </div>
            <div>
              <label
                htmlFor="setup-admin-pass"
                className="block text-xs font-semibold text-slate-600"
              >
                Admin Password (min. 4 characters)
              </label>
              <input
                id="setup-admin-pass"
                type="password"
                required
                minLength={4}
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder="Choose admin password"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </div>
            <div>
              <label
                htmlFor="setup-admin-conf"
                className="block text-xs font-semibold text-slate-600"
              >
                Confirm Admin Password
              </label>
              <input
                id="setup-admin-conf"
                type="password"
                required
                minLength={4}
                value={adminConfirm}
                onChange={(e) => setAdminConfirm(e.target.value)}
                placeholder="Re-enter admin password"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </div>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setView('login')}
                className="w-1/3 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="w-2/3 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {submitting ? 'Saving...' : 'Save & Sign In'}
              </button>
            </div>
          </form>
        )}

        <div className="mt-6 border-t border-slate-200 pt-5">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-blue-600">
                <Smartphone className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-900">Download App</div>
                {apkInfo.available ? (
                  <div className="truncate font-mono text-[11px] text-slate-500 tabular-nums">
                    {apkInfo.fileName} · {formatBytes(apkInfo.sizeBytes)}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500">
                    App package (.zip / .apk) coming soon
                  </div>
                )}
              </div>
            </div>

            {apkInfo.available ? (
              <a
                href="/api/apk/download"
                download={apkInfo.fileName || 'JKWaterStation.zip'}
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                Download
              </a>
            ) : (
              <a
                href="/?download=app"
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-600 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                Download App
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
