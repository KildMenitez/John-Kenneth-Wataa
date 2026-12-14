import { useEffect, useState, type FormEvent } from 'react';
import {
  Droplets,
  PieChart,
  ShoppingCart,
  History,
  UserCog,
  FileText,
  LogOut,
  Menu,
  X,
  ChevronDown,
  Truck,
  Store,
  Banknote,
  Send,
  Plus,
  Minus,
  Search,
  Download,
  Clock,
  Save,
  KeyRound,
  ArrowRight,
  MessageSquare,
  Star,
} from 'lucide-react';
import {
  apiRequest,
  downloadAuthenticatedFile,
  formatPeso,
  PRICE_PER_GALLON,
} from '../lib/api';
import type { ConfirmState } from './ToastAndConfirm';
import type {
  FulfillmentMethod,
  HistoryEntry,
  OnlineOrder,
  PublicCustomerAccount,
  StationState,
} from '../types';

type CustomerSection =
  | 'cust-dashboard'
  | 'cust-order'
  | 'cust-history'
  | 'cust-feedback'
  | 'cust-profile';
type OrderTab = 'place' | 'requests';

interface CustomerPortalProps {
  token: string;
  account: PublicCustomerAccount;
  state: StationState;
  onAccountUpdate: (account: PublicCustomerAccount, newToken?: string) => void;
  onRefresh: () => Promise<void>;
  onBroadcastSync: () => void;
  onLogout: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
  onRequestConfirm: (confirm: ConfirmState) => void;
}

function getBadgeStyle(status: string): string {
  if (status === 'Pending') {
    return 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800';
  }
  if (status === 'Out for Delivery') {
    return 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-200 dark:border-sky-800';
  }
  if (status === 'Cancelled') {
    return 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/50 dark:text-red-200 dark:border-red-800';
  }
  return 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-800';
}

function formatUnitsLabel(roundQty?: number, slimQty?: number, items?: number): string {
  const r = roundQty || 0;
  const s = slimQty || 0;
  const total = items || r + s;
  if (r > 0 || s > 0) {
    const parts: string[] = [];
    if (r > 0) parts.push(`${r} Round`);
    if (s > 0) parts.push(`${s} Slim`);
    return `${total} units (${parts.join(', ')})`;
  }
  return `${total} units`;
}

export function CustomerPortal({
  token,
  account,
  state,
  onAccountUpdate,
  onRefresh,
  onBroadcastSync,
  onLogout,
  onNotify,
  onRequestConfirm,
}: CustomerPortalProps) {
  const [section, setSection] = useState<CustomerSection>('cust-dashboard');
  const [orderTab, setOrderTab] = useState<OrderTab>('place');
  const [orderMenuOpen, setOrderMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Order Water form state
  const [checkRound, setCheckRound] = useState(false);
  const [checkSlim, setCheckSlim] = useState(false);
  const [qtyRound, setQtyRound] = useState(0);
  const [qtySlim, setQtySlim] = useState(0);
  const [fulfillment, setFulfillment] = useState<FulfillmentMethod>('Delivery');
  const [orderAddress, setOrderAddress] = useState(account.address || '');
  const [orderPhone, setOrderPhone] = useState(account.phone || '');
  const [orderNote, setOrderNote] = useState('');
  const [orderBusy, setOrderBusy] = useState(false);

  // History filters
  const [histStatus, setHistStatus] = useState('all');
  const [histSearch, setHistSearch] = useState('');

  // Profile form
  const [profFullName, setProfFullName] = useState(account.fullName);
  const [profUsername, setProfUsername] = useState(account.username);
  const [profGmail, setProfGmail] = useState(account.gmail);
  const [profPhone, setProfPhone] = useState(account.phone);
  const [profAddress, setProfAddress] = useState(account.address);
  const [profBusy, setProfBusy] = useState(false);

  // Password form
  const [currPass, setCurrPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confPass, setConfPass] = useState('');
  const [passBusy, setPassBusy] = useState(false);

  // Order feedback modal state
  const [feedbackOrder, setFeedbackOrder] = useState<OnlineOrder | null>(null);
  const [feedbackRating, setFeedbackRating] = useState(5);
  const [feedbackComment, setFeedbackComment] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);

  useEffect(() => {
    setProfFullName(account.fullName);
    setProfUsername(account.username);
    setProfGmail(account.gmail);
    setProfPhone(account.phone);
    setProfAddress(account.address);
  }, [account]);

  useEffect(() => {
    document.documentElement.classList.remove('dark');
  }, []);

  const fullLower = account.fullName.trim().toLowerCase();
  const userLower = account.username.trim().toLowerCase();

  const record =
    state.activeCustomers.find((c) => {
      const cn = c.name.trim().toLowerCase();
      return cn === fullLower || cn === userLower;
    }) || null;

  const myOrders = state.customerOrders.filter((o) => {
    const on = (o.customerName || '').trim().toLowerCase();
    const ou = (o.customerUsername || '').trim().toLowerCase();
    return on === fullLower || on === userLower || ou === userLower;
  });

  const activeReqList = myOrders.filter(
    (o) => o.status === 'Pending' || o.status === 'Out for Delivery'
  );

  const completedOrders = myOrders.filter((o) => o.status === 'Completed');
  const pendingFeedbackCount = completedOrders.filter((o) => !o.feedbackRating).length;

  const onlineHist: HistoryEntry[] = myOrders
    .filter((o) => o.status !== 'Completed')
    .map((o) => ({
      name: o.customerName,
      items: o.items,
      roundQty: o.roundQty,
      slimQty: o.slimQty,
      total: o.total,
      status: o.status,
      note: `Online Order (${o.fulfillment} · Cash)`,
      date: o.date,
      time: o.time,
      dateTime: o.dateTime,
    }));

  const stationHist = state.history.filter((h) => {
    const hn = (h.name || '').trim().toLowerCase();
    return hn === fullLower || hn === userLower;
  });

  const myHistory = [...onlineHist, ...stationHist];

  const filteredHistory = myHistory.filter((h) => {
    const matchesStatus = histStatus === 'all' || h.status === histStatus;
    const q = histSearch.trim().toLowerCase();
    const hay = `${h.dateTime || ''} ${h.date || ''} ${h.status || ''} ${h.note || ''}`.toLowerCase();
    return matchesStatus && (!q || hay.includes(q));
  });

  const filteredTotal = filteredHistory.reduce((sum, h) => sum + Number(h.total || 0), 0);

  const roundUnits = checkRound ? Math.max(0, qtyRound) : 0;
  const slimUnits = checkSlim ? Math.max(0, qtySlim) : 0;
  const grandTotal = (roundUnits + slimUnits) * PRICE_PER_GALLON;

  function navigateSection(next: CustomerSection) {
    setSection(next);
    setOrderMenuOpen(false);
    setMobileMenuOpen(false);
  }

  function openOrderTab(tab: OrderTab) {
    setOrderTab(tab);
    setSection('cust-order');
    setOrderMenuOpen(true);
    setMobileMenuOpen(false);
  }

  function stepQty(type: 'round' | 'slim', delta: number) {
    if (type === 'round') {
      const next = Math.max(0, qtyRound + delta);
      setQtyRound(next);
      setCheckRound(next > 0);
    } else {
      const next = Math.max(0, qtySlim + delta);
      setQtySlim(next);
      setCheckSlim(next > 0);
    }
  }

  async function handlePlaceOrder(e: FormEvent) {
    e.preventDefault();
    setOrderBusy(true);
    try {
      await apiRequest('/api/orders/place', {
        method: 'POST',
        token,
        body: {
          roundQty: roundUnits,
          slimQty: slimUnits,
          fulfillment,
          phone: orderPhone.trim(),
          address: orderAddress.trim(),
          note: orderNote.trim(),
        },
      });
      setCheckRound(false);
      setCheckSlim(false);
      setQtyRound(0);
      setQtySlim(0);
      setOrderNote('');
      onBroadcastSync();
      await onRefresh();
      onNotify('success', 'Order placed successfully!');
      openOrderTab('requests');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to place order.');
    } finally {
      setOrderBusy(false);
    }
  }

  function handleCancelOrder(order: OnlineOrder) {
    onRequestConfirm({
      title: 'Cancel Pending Order',
      message: 'Are you sure you want to cancel this pending order?',
      confirmLabel: 'Cancel Order',
      tone: 'danger',
      onConfirm: async () => {
        try {
          await apiRequest('/api/orders/status', {
            method: 'POST',
            token,
            body: { orderId: order.id, status: 'Cancelled' },
          });
          onBroadcastSync();
          await onRefresh();
          onNotify('success', 'Pending order cancelled.');
        } catch (err) {
          onNotify('error', err instanceof Error ? err.message : 'Failed to cancel order.');
        }
      },
    });
  }

  function openFeedbackModal(order: OnlineOrder) {
    setFeedbackOrder(order);
    setFeedbackRating(order.feedbackRating ?? 5);
    setFeedbackComment(order.feedbackComment ?? '');
  }

  async function handleSubmitFeedback(e: FormEvent) {
    e.preventDefault();
    if (!feedbackOrder || feedbackBusy) return;
    setFeedbackBusy(true);
    try {
      await apiRequest('/api/orders/feedback', {
        method: 'POST',
        token,
        body: {
          orderId: feedbackOrder.id,
          rating: feedbackRating,
          comment: feedbackComment.trim(),
        },
      });
      onBroadcastSync();
      await onRefresh();
      onNotify('success', 'Thank you for your feedback!');
      setFeedbackOrder(null);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to submit feedback.');
    } finally {
      setFeedbackBusy(false);
    }
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setProfBusy(true);
    try {
      const res = await apiRequest<{
        ok: true;
        account: PublicCustomerAccount;
      }>('/api/profile/update', {
        method: 'POST',
        token,
        body: {
          fullName: profFullName.trim(),
          username: profUsername.trim(),
          gmail: profGmail.trim(),
          phone: profPhone.trim(),
          address: profAddress.trim(),
        },
      });
      onAccountUpdate(res.account);
      setOrderPhone(res.account.phone);
      setOrderAddress(res.account.address);
      onBroadcastSync();
      await onRefresh();
      onNotify('success', 'Profile information updated.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update profile.');
    } finally {
      setProfBusy(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setPassBusy(true);
    try {
      await apiRequest('/api/profile/password', {
        method: 'POST',
        token,
        body: {
          currentPassword: currPass,
          newPassword: newPass,
          confirmPassword: confPass,
        },
      });
      setCurrPass('');
      setNewPass('');
      setConfPass('');
      onNotify('success', 'Password changed successfully.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update password.');
    } finally {
      setPassBusy(false);
    }
  }

  async function handleExportStatement() {
    if (myHistory.length === 0) {
      onNotify('error', 'No order history available to export.');
      return;
    }
    try {
      await downloadAuthenticatedFile(
        '/api/export/customer',
        token,
        `JK_Statement_${account.fullName.replace(/\s+/g, '_')}.txt`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Export failed.');
    }
  }

  function renderOrderRequestCards(list: OnlineOrder[], showCancel = false) {
    return (
      <div className="space-y-3">
        {list.map((o) => (
          <div key={o.id} className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                    <Clock className="h-3.5 w-3.5 text-slate-400" />
                    {o.dateTime}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{o.fulfillment} (Cash)</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono font-semibold text-slate-800 tabular-nums">
                    {formatPeso(o.total)}
                  </span>
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900">
                  {formatUnitsLabel(o.roundQty, o.slimQty, o.items)}
                </div>
                {(o.address || o.note) && (
                  <div className="mt-0.5 text-xs text-slate-500">
                    {o.address}
                    {o.note ? ` · Note: ${o.note}` : ''}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={`inline-block rounded-md border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${getBadgeStyle(
                    o.status
                  )}`}
                >
                  {o.status}
                </span>
                {showCancel && o.status === 'Pending' && (
                  <button
                    type="button"
                    onClick={() => handleCancelOrder(o)}
                    className="rounded-md bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 whitespace-nowrap"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  const todayLabel = new Date().toLocaleDateString();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 md:flex">
      {/* Mobile Header */}
      <header className="fixed inset-x-0 top-0 z-30 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900 md:hidden">
        <div className="flex items-center gap-2 font-display text-base font-bold text-blue-600 dark:text-blue-400">
          <Droplets className="h-5 w-5" />
          <span className="whitespace-nowrap">John-Kenneth</span>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          aria-label="Toggle Menu"
          className="rounded-lg p-2 text-blue-600 hover:bg-slate-100 dark:text-blue-400 dark:hover:bg-slate-800"
        >
          {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </header>

      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-30 bg-slate-950/50 md:hidden"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 shrink-0 flex-col border-r border-slate-200 bg-white p-5 transition-transform duration-200 dark:border-slate-800 dark:bg-slate-900 md:sticky md:top-0 md:h-screen md:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="mb-7 flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-950/70 dark:text-blue-400">
            <Droplets className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="font-display text-base font-bold leading-tight text-blue-600 dark:text-blue-400">
              John-Kenneth
            </div>
            <div className="truncate text-xs text-slate-500 dark:text-slate-400">
              Customer: {account.fullName}
            </div>
          </div>
        </div>

        <nav className="flex flex-1 flex-col gap-1">
          <button
            type="button"
            onClick={() => navigateSection('cust-dashboard')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'cust-dashboard'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-blue-400'
            }`}
          >
            <PieChart className="h-4 w-4 shrink-0" />
            <span>Dashboard</span>
          </button>

          <div>
            <button
              type="button"
              onClick={() => {
                if (section === 'cust-order') {
                  setOrderMenuOpen((v) => !v);
                } else {
                  openOrderTab(orderTab);
                }
              }}
              className={`flex w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
                section === 'cust-order'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-blue-400'
              }`}
            >
              <ShoppingCart className="h-4 w-4 shrink-0" />
              <span className="flex-1">Order Water</span>
              <ChevronDown
                className={`h-4 w-4 transition-transform ${
                  orderMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {orderMenuOpen && (
              <div className="mt-1 flex flex-col gap-1 pl-6">
                <button
                  type="button"
                  onClick={() => openOrderTab('place')}
                  className={`rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
                    section === 'cust-order' && orderTab === 'place'
                      ? 'bg-blue-50 font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                  }`}
                >
                  Place Order
                </button>
                <button
                  type="button"
                  onClick={() => openOrderTab('requests')}
                  className={`flex items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
                    section === 'cust-order' && orderTab === 'requests'
                      ? 'bg-blue-50 font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                  }`}
                >
                  <span>Recent Order Requests</span>
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-800 tabular-nums dark:bg-amber-950 dark:text-amber-200">
                    {activeReqList.length}
                  </span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => navigateSection('cust-history')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'cust-history'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-blue-400'
            }`}
          >
            <History className="h-4 w-4 shrink-0" />
            <span>Order History</span>
          </button>

          <button
            type="button"
            onClick={() => navigateSection('cust-feedback')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'cust-feedback'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-blue-400'
            }`}
          >
            <MessageSquare className="h-4 w-4 shrink-0" />
            <span className="flex-1">Feedback</span>
            {pendingFeedbackCount > 0 && (
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                  section === 'cust-feedback'
                    ? 'bg-white/20 text-white'
                    : 'bg-blue-100 text-blue-700'
                }`}
              >
                {pendingFeedbackCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => navigateSection('cust-profile')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'cust-profile'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-blue-400'
            }`}
          >
            <UserCog className="h-4 w-4 shrink-0" />
            <span>Profile</span>
          </button>
        </nav>

        <div className="mt-6 flex flex-col gap-1 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button
            type="button"
            onClick={() => void handleExportStatement()}
            className="flex items-center gap-3 rounded-lg px-3.5 py-2 text-left text-sm font-medium text-indigo-700 transition-colors hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <FileText className="h-4 w-4 shrink-0" />
            <span>Export My History</span>
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="flex items-center gap-3 rounded-lg px-3.5 py-2 text-left text-sm font-medium text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 px-4 pb-10 pt-20 sm:px-6 md:px-8 md:pt-8">
        <div className="mx-auto max-w-6xl">
          {section === 'cust-dashboard' && (
            <section>
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                    Welcome, {account.fullName}
                  </h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Your personal water refilling order overview · {todayLabel}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openOrderTab('place')}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap shrink-0"
                >
                  <ShoppingCart className="h-4 w-4" />
                  Order Water
                </button>
              </div>

              <div className="mx-auto mb-6 grid max-w-xl grid-cols-3 gap-2.5 sm:gap-4">
                <div className="flex aspect-square flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white p-2.5 text-center sm:p-5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-medium leading-tight text-slate-500 sm:text-xs dark:text-slate-400">
                    Total Round Gallons
                  </div>
                  <div className="mt-1.5 font-mono text-lg font-bold text-slate-900 tabular-nums sm:mt-2 sm:text-2xl dark:text-slate-100">
                    {record ? record.roundCount : 0}
                  </div>
                </div>
                <div className="flex aspect-square flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white p-2.5 text-center sm:p-5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-medium leading-tight text-slate-500 sm:text-xs dark:text-slate-400">
                    Total Slim Gallons
                  </div>
                  <div className="mt-1.5 font-mono text-lg font-bold text-slate-900 tabular-nums sm:mt-2 sm:text-2xl dark:text-slate-100">
                    {record ? record.slimCount : 0}
                  </div>
                </div>
                <div className="flex aspect-square flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white p-2.5 text-center sm:p-5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-medium leading-tight text-slate-500 sm:text-xs dark:text-slate-400">
                    Total Cash Paid
                  </div>
                  <div className="mt-1.5 max-w-full truncate font-mono text-[15px] font-bold text-slate-900 tabular-nums sm:mt-2 sm:text-2xl dark:text-slate-100">
                    {formatPeso(record ? record.totalAmountSpent : 0)}
                  </div>
                </div>
              </div>

              {activeReqList.length > 0 && (
                <div className="mb-6">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                      Active Order Requests
                    </h3>
                    <button
                      type="button"
                      onClick={() => openOrderTab('requests')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
                    >
                      Manage Requests
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {renderOrderRequestCards(activeReqList, true)}
                </div>
              )}

              <div className="space-y-3">
                {completedOrders.length > 0 && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3.5 dark:border-slate-800 dark:bg-slate-900">
                    <h3 className="text-sm font-bold text-slate-900 sm:text-base dark:text-slate-100">
                      Previous Completed Orders
                    </h3>
                    <button
                      type="button"
                      onClick={() => navigateSection('cust-feedback')}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0"
                    >
                      Give Feedback
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3.5 dark:border-slate-800 dark:bg-slate-900">
                  <h3 className="text-sm font-bold text-slate-900 sm:text-base dark:text-slate-100">
                    Recent Transactions
                  </h3>
                  <button
                    type="button"
                    onClick={() => navigateSection('cust-history')}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0"
                  >
                    View Full History
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </section>
          )}

          {section === 'cust-order' && (
            <section>
              <div className="mb-6">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  Order Water
                </h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  {formatPeso(PRICE_PER_GALLON)} per gallon — place a new order or track recent requests
                </p>
              </div>

              <div className="mb-6 inline-flex rounded-lg border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => openOrderTab('place')}
                  className={`rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                    orderTab === 'place'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  Place Order
                </button>
                <button
                  type="button"
                  onClick={() => openOrderTab('requests')}
                  className={`rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                    orderTab === 'requests'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  Recent Order Requests ({myOrders.length})
                </button>
              </div>

              {orderTab === 'place' ? (
                <form
                  onSubmit={handlePlaceOrder}
                  className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_360px]"
                >
                  <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5 dark:border-slate-800 dark:bg-slate-900">
                    <div>
                      <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Select Gallons
                      </div>
                      <div className="mt-2.5 space-y-3">
                        <div
                          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 transition-colors ${
                            checkRound
                              ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30'
                              : 'border-slate-200 dark:border-slate-800'
                          }`}
                        >
                          <label className="flex cursor-pointer items-center gap-3">
                            <input
                              type="checkbox"
                              checked={checkRound}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setCheckRound(checked);
                                if (checked && qtyRound === 0) setQtyRound(1);
                              }}
                              className="h-4 w-4 rounded border-slate-300 text-blue-600"
                            />
                            <div>
                              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                Round Gallon
                              </div>
                              <div className="text-xs text-slate-500 dark:text-slate-400">
                                {formatPeso(PRICE_PER_GALLON)} / refill
                              </div>
                            </div>
                          </label>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => stepQty('round', -1)}
                              aria-label="Decrease round gallons"
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-500 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              <Minus className="h-4 w-4" />
                            </button>
                            <input
                              type="number"
                              min={0}
                              aria-label="Round gallon count"
                              value={qtyRound}
                              onChange={(e) => {
                                const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                                setQtyRound(val);
                                setCheckRound(val > 0);
                              }}
                              className="w-16 rounded-lg border border-slate-200 bg-white py-2 text-center font-mono text-sm tabular-nums outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                            <button
                              type="button"
                              onClick={() => stepQty('round', 1)}
                              aria-label="Increase round gallons"
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-500 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                          </div>
                        </div>

                        <div
                          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 transition-colors ${
                            checkSlim
                              ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30'
                              : 'border-slate-200 dark:border-slate-800'
                          }`}
                        >
                          <label className="flex cursor-pointer items-center gap-3">
                            <input
                              type="checkbox"
                              checked={checkSlim}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setCheckSlim(checked);
                                if (checked && qtySlim === 0) setQtySlim(1);
                              }}
                              className="h-4 w-4 rounded border-slate-300 text-blue-600"
                            />
                            <div>
                              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                Slim Gallon
                              </div>
                              <div className="text-xs text-slate-500 dark:text-slate-400">
                                {formatPeso(PRICE_PER_GALLON)} / refill
                              </div>
                            </div>
                          </label>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => stepQty('slim', -1)}
                              aria-label="Decrease slim gallons"
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-500 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              <Minus className="h-4 w-4" />
                            </button>
                            <input
                              type="number"
                              min={0}
                              aria-label="Slim gallon count"
                              value={qtySlim}
                              onChange={(e) => {
                                const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                                setQtySlim(val);
                                setCheckSlim(val > 0);
                              }}
                              className="w-16 rounded-lg border border-slate-200 bg-white py-2 text-center font-mono text-sm tabular-nums outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                            <button
                              type="button"
                              onClick={() => stepQty('slim', 1)}
                              aria-label="Increase slim gallons"
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-500 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Fulfillment Method
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={() => setFulfillment('Delivery')}
                          className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-sm font-semibold transition-colors ${
                            fulfillment === 'Delivery'
                              ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                              : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          <Truck className="h-4 w-4" />
                          Delivery
                        </button>
                        <button
                          type="button"
                          onClick={() => setFulfillment('Pick-up')}
                          className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-sm font-semibold transition-colors ${
                            fulfillment === 'Pick-up'
                              ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                              : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          <Store className="h-4 w-4" />
                          Station Pick-up
                        </button>
                      </div>
                    </div>

                    {fulfillment === 'Delivery' && (
                      <div>
                        <label
                          htmlFor="cust-order-address"
                          className="block text-xs font-semibold text-slate-500 dark:text-slate-400"
                        >
                          Delivery Address
                        </label>
                        <input
                          id="cust-order-address"
                          type="text"
                          required
                          value={orderAddress}
                          onChange={(e) => setOrderAddress(e.target.value)}
                          placeholder="Enter complete delivery address"
                          className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="cust-order-phone"
                        className="block text-xs font-semibold text-slate-500 dark:text-slate-400"
                      >
                        Contact Phone Number
                      </label>
                      <input
                        id="cust-order-phone"
                        type="tel"
                        required
                        value={orderPhone}
                        onChange={(e) => setOrderPhone(e.target.value)}
                        placeholder="09XX XXX XXXX"
                        className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>

                    <div>
                      <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Payment Method
                      </div>
                      <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-sm font-semibold text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300">
                        <Banknote className="h-4 w-4" />
                        Cash (On Delivery / Pick-up)
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="cust-order-note"
                        className="block text-xs font-semibold text-slate-500 dark:text-slate-400"
                      >
                        Order Notes (Optional)
                      </label>
                      <input
                        id="cust-order-note"
                        type="text"
                        value={orderNote}
                        onChange={(e) => setOrderNote(e.target.value)}
                        placeholder="e.g. Gate color, bring bottle caps..."
                        className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-900 p-6 text-white dark:border dark:border-slate-800">
                    <h3 className="text-lg font-bold">Order Summary</h3>
                    <div className="mt-5 space-y-3 text-sm">
                      <div className="flex justify-between text-slate-300">
                        <span>Round Gallons ({roundUnits})</span>
                        <span className="font-mono tabular-nums">
                          {formatPeso(roundUnits * PRICE_PER_GALLON)}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-300">
                        <span>Slim Gallons ({slimUnits})</span>
                        <span className="font-mono tabular-nums">
                          {formatPeso(slimUnits * PRICE_PER_GALLON)}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-300">
                        <span>Fulfillment</span>
                        <span>{fulfillment}</span>
                      </div>
                      <div className="flex justify-between text-slate-300">
                        <span>Payment</span>
                        <span>Cash</span>
                      </div>
                    </div>
                    <div className="mt-5 flex items-baseline justify-between border-t border-slate-700 pt-4">
                      <span className="text-base font-bold">Total</span>
                      <span className="font-mono text-2xl font-bold text-sky-400 tabular-nums">
                        {formatPeso(grandTotal)}
                      </span>
                    </div>
                    <button
                      type="submit"
                      disabled={orderBusy}
                      className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                    >
                      <Send className="h-4 w-4" />
                      {orderBusy ? 'Submitting...' : 'Place Order'}
                    </button>
                  </div>
                </form>
              ) : (
                <div>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                      My Recent Order Requests
                    </h3>
                    <button
                      type="button"
                      onClick={() => openOrderTab('place')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      New Order
                    </button>
                  </div>
                  {myOrders.length === 0 ? (
                    <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                      No online order requests placed yet.
                    </div>
                  ) : (
                    renderOrderRequestCards(myOrders)
                  )}
                </div>
              )}
            </section>
          )}

          {section === 'cust-history' && (
            <section>
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                    My Order History
                  </h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Complete record of your refills and online order requests
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleExportStatement()}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
                >
                  <Download className="h-4 w-4" />
                  Export Statement
                </button>
              </div>

              <div className="mb-4 flex flex-wrap items-center gap-3">
                <select
                  aria-label="Filter order history by status"
                  value={histStatus}
                  onChange={(e) => setHistStatus(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-800 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option value="all">All Records</option>
                  <option value="Pending">Pending Orders</option>
                  <option value="Out for Delivery">Out for Delivery</option>
                  <option value="Paid">Paid Only</option>
                  <option value="Cancelled">Cancelled</option>
                </select>

                <div className="relative flex-1 min-w-[220px] max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={histSearch}
                    onChange={(e) => setHistSearch(e.target.value)}
                    placeholder="Search by date, status, or note..."
                    className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-9 pr-9 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                  {histSearch && (
                    <button
                      type="button"
                      onClick={() => setHistSearch('')}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-red-600"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-900">
                <span className="text-slate-600 dark:text-slate-300">
                  Showing <strong className="font-mono tabular-nums">{filteredHistory.length}</strong>{' '}
                  record(s)
                </span>
                <span className="text-slate-600 dark:text-slate-300">
                  Filtered Total:{' '}
                  <strong className="font-mono text-blue-600 tabular-nums dark:text-blue-400">
                    {formatPeso(filteredTotal)}
                  </strong>
                </span>
              </div>

              {filteredHistory.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                  {histSearch || histStatus !== 'all'
                    ? 'No matching orders found.'
                    : 'No order history yet.'}
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredHistory.map((h, idx) => (
                    <div
                      key={`${h.dateTime}-${idx}`}
                      className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                              <Clock className="h-3.5 w-3.5 text-slate-400" />
                              {h.dateTime || 'N/A'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono font-semibold text-slate-800 tabular-nums">
                              {formatPeso(h.total)}
                            </span>
                          </div>
                          <div className="mt-1 text-sm font-semibold text-slate-900">
                            {h.note || 'Refill Order'}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500">
                            {formatUnitsLabel(h.roundQty, h.slimQty, h.items)}
                          </div>
                        </div>

                        <span
                          className={`inline-block rounded-md border px-2.5 py-1 text-xs font-semibold whitespace-nowrap shrink-0 ${getBadgeStyle(
                            h.status
                          )}`}
                        >
                          {h.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {section === 'cust-feedback' && (
            <section>
              <div className="mb-6">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                  Order Feedback
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Share your opinions and delivery experience for your completed orders
                </p>
              </div>

              {completedOrders.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                  You have no completed orders yet. Once an order is completed, you can leave feedback here.
                </div>
              ) : (
                <div className="space-y-3">
                  {completedOrders.map((o) => (
                    <div
                      key={o.id}
                      className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                              <Clock className="h-3.5 w-3.5 text-slate-400" />
                              {o.dateTime}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{o.fulfillment}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono font-semibold text-slate-800 tabular-nums">
                              {formatPeso(o.total)}
                            </span>
                          </div>
                          <div className="mt-1 text-sm font-semibold text-slate-900">
                            {formatUnitsLabel(o.roundQty, o.slimQty, o.items)}
                          </div>
                          {o.address && (
                            <div className="mt-0.5 text-xs text-slate-500">{o.address}</div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => openFeedbackModal(o)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-700 transition-colors hover:bg-blue-100 whitespace-nowrap shrink-0"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                          {o.feedbackRating ? 'Edit Feedback' : 'Give Feedback'}
                        </button>
                      </div>

                      {o.feedbackRating ? (
                        <div className="mt-3 rounded-lg border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950">
                          <div className="flex items-center gap-1 font-semibold">
                            {[1, 2, 3, 4, 5].map((n) => (
                              <Star
                                key={n}
                                className={`h-3.5 w-3.5 ${
                                  n <= (o.feedbackRating || 0)
                                    ? 'fill-amber-400 text-amber-500'
                                    : 'text-slate-300'
                                }`}
                              />
                            ))}
                            <span className="ml-1.5">Your Feedback</span>
                          </div>
                          {o.feedbackComment && (
                            <p className="mt-1 text-sm text-slate-700">{o.feedbackComment}</p>
                          )}
                        </div>
                      ) : (
                        <p className="mt-2.5 text-xs text-slate-400">No feedback submitted yet.</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {section === 'cust-profile' && (
            <section>
              <div className="mb-6">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  My Profile &amp; Settings
                </h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Manage your account details, contact info, and password
                </p>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    Account Information
                  </h3>
                  <form onSubmit={handleSaveProfile} className="mt-4 space-y-3.5">
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Full Name (Order Match Name)
                      </label>
                      <input
                        type="text"
                        required
                        value={profFullName}
                        onChange={(e) => setProfFullName(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Username
                      </label>
                      <input
                        type="text"
                        required
                        value={profUsername}
                        onChange={(e) => setProfUsername(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Gmail
                      </label>
                      <input
                        type="email"
                        required
                        value={profGmail}
                        onChange={(e) => setProfGmail(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Phone Number
                      </label>
                      <input
                        type="tel"
                        required
                        value={profPhone}
                        onChange={(e) => setProfPhone(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Delivery Address
                      </label>
                      <input
                        type="text"
                        required
                        value={profAddress}
                        onChange={(e) => setProfAddress(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={profBusy}
                      className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                    >
                      <Save className="h-4 w-4" />
                      {profBusy ? 'Saving...' : 'Save Profile'}
                    </button>
                  </form>
                </div>

                <div className="space-y-6">
                  <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                    <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      Change Password
                    </h3>
                    <form onSubmit={handleChangePassword} className="mt-4 space-y-3.5">
                      <div>
                        <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400">
                          Current Password
                        </label>
                        <input
                          type="password"
                          value={currPass}
                          onChange={(e) => setCurrPass(e.target.value)}
                          placeholder="Enter current password"
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400">
                          New Password
                        </label>
                        <input
                          type="password"
                          required
                          minLength={4}
                          value={newPass}
                          onChange={(e) => setNewPass(e.target.value)}
                          placeholder="Enter new password"
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400">
                          Confirm New Password
                        </label>
                        <input
                          type="password"
                          required
                          minLength={4}
                          value={confPass}
                          onChange={(e) => setConfPass(e.target.value)}
                          placeholder="Confirm new password"
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={passBusy}
                        className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                      >
                        <KeyRound className="h-4 w-4" />
                        {passBusy ? 'Updating...' : 'Update Password'}
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      </main>

      {feedbackOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="feedback-modal-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3
                  id="feedback-modal-title"
                  className="text-lg font-bold text-slate-900 dark:text-slate-100"
                >
                  {feedbackOrder.feedbackRating ? 'Edit Order Feedback' : 'Give Feedback'}
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {feedbackOrder.dateTime} ·{' '}
                  {formatUnitsLabel(
                    feedbackOrder.roundQty,
                    feedbackOrder.slimQty,
                    feedbackOrder.items
                  )}{' '}
                  ({formatPeso(feedbackOrder.total)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFeedbackOrder(null)}
                aria-label="Close feedback dialog"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitFeedback} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Your Rating
                </label>
                <div className="mt-2 flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setFeedbackRating(star)}
                      aria-label={`Rate ${star} out of 5 stars`}
                      className="rounded-lg p-1.5 transition-transform hover:scale-105 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <Star
                        className={`h-7 w-7 ${
                          star <= feedbackRating
                            ? 'fill-amber-400 text-amber-500'
                            : 'text-slate-300 dark:text-slate-600'
                        }`}
                      />
                    </button>
                  ))}
                  <span className="ml-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    {feedbackRating} / 5
                  </span>
                </div>
              </div>

              <div>
                <label
                  htmlFor="order-feedback-comment"
                  className="block text-xs font-semibold text-slate-600 dark:text-slate-300"
                >
                  Opinions &amp; Experience
                </label>
                <textarea
                  id="order-feedback-comment"
                  required
                  maxLength={500}
                  rows={4}
                  value={feedbackComment}
                  onChange={(e) => setFeedbackComment(e.target.value)}
                  placeholder="Tell us about the water quality, delivery speed, or service experience..."
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <div className="mt-1 text-right text-[11px] text-slate-400">
                  {feedbackComment.length}/500
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setFeedbackOrder(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={feedbackBusy}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  <Send className="h-4 w-4" />
                  {feedbackBusy ? 'Submitting...' : 'Submit Feedback'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
