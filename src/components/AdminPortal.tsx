import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Droplets,
  PieChart,
  Calculator,
  Truck,
  Users,
  Bot,
  Settings,
  FileSpreadsheet,
  FileText,
  LogOut,
  Menu,
  X,
  Search,
  Trash2,
  Send,
  Eraser,
  ArrowRight,
  Clock,
  Check,
  Copy,
  Upload,
  Smartphone,
  ExternalLink,
  Star,
  MessageSquare,
} from 'lucide-react';
import {
  apiRequest,
  downloadAuthenticatedFile,
  formatPeso,
  PRICE_PER_GALLON,
} from '../lib/api';
import { getFreshIdToken } from '../lib/firebase';
import type { ConfirmState } from './ToastAndConfirm';
import type {
  ApkInfo,
  JohnKenAnswer,
  OnlineOrder,
  OrderStatus,
  StationState,
} from '../types';

type AdminSection =
  | 'dashboard'
  | 'pos'
  | 'admin-orders'
  | 'customers'
  | 'admin-feedback'
  | 'johnken'
  | 'settings';

const APK_CHUNK_SIZE = 512 * 1024;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'bot';
  text?: string;
  answer?: JohnKenAnswer;
}

interface AdminPortalProps {
  token: string;
  state: StationState;
  onRefresh: () => Promise<void>;
  onBroadcastSync: () => void;
  onLogout: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
  onRequestConfirm: (confirm: ConfirmState) => void;
}

const INITIAL_BOT_MESSAGE: ChatMessage = {
  id: 'welcome',
  role: 'bot',
  answer: {
    title: 'Hello! I am JohnKen, your water refilling station assistant.',
    bullets: [
      'Ask: "How much sales did we make today?"',
      'Ask: "How many pending online orders?"',
      'Ask: "Give me a complete station summary"',
      'Ask: "Status of [Customer Name]"',
    ],
  },
};

function getOrderStatusStyle(status: string): string {
  if (status === 'Pending') {
    return 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800';
  }
  if (status === 'Out for Delivery') {
    return 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-200 dark:border-sky-800';
  }
  if (status === 'Completed' || status === 'Paid') {
    return 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-800';
  }
  return 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/50 dark:text-red-200 dark:border-red-800';
}

export function AdminPortal({
  token,
  state,
  onRefresh,
  onBroadcastSync,
  onLogout,
  onNotify,
  onRequestConfirm,
}: AdminPortalProps) {
  const [section, setSection] = useState<AdminSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // POS state
  const [posName, setPosName] = useState('');
  const [checkRound, setCheckRound] = useState(false);
  const [checkSlim, setCheckSlim] = useState(false);
  const [qtyRound, setQtyRound] = useState(0);
  const [qtySlim, setQtySlim] = useState(0);
  const [posCash, setPosCash] = useState('');
  const [posBusy, setPosBusy] = useState(false);

  // Filters & search
  const [orderFilter, setOrderFilter] = useState<'all' | OrderStatus>('all');
  const [orderSearch, setOrderSearch] = useState('');
  const [custSearch, setCustSearch] = useState('');

  // JohnKen AI state
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([INITIAL_BOT_MESSAGE]);

  // Admin Settings / APK state
  const apkInputRef = useRef<HTMLInputElement | null>(null);
  const [apkInfo, setApkInfo] = useState<ApkInfo>({
    available: false,
    fileName: null,
    sizeBytes: 0,
    updatedAt: null,
  });
  const [apkUploading, setApkUploading] = useState(false);
  const [apkProgress, setApkProgress] = useState<{
    percent: number;
    chunk: number;
    totalChunks: number;
    fileName: string;
  } | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);

  const phoneDownloadUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/?download=app` : '/?download=app';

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

  const pendingOrdersList = state.customerOrders.filter(
    (o) => o.status === 'Pending' || o.status === 'Out for Delivery'
  );
  const pendingCount = pendingOrdersList.length;

  const liveOnlineFeed = state.customerOrders
    .filter((o) => o.status !== 'Completed')
    .map((o) => ({
      name: o.customerName,
      items: o.items,
      total: o.total,
      status: o.status,
      note: `Online Order (${o.fulfillment} · Cash)`,
      dateTime: o.dateTime,
    }));

  const combinedRecentFeed = [...liveOnlineFeed, ...state.history].slice(0, 10);

  const filteredOrders = state.customerOrders.filter((o) => {
    const matchesStatus = orderFilter === 'all' || o.status === orderFilter;
    const q = orderSearch.trim().toLowerCase();
    const matchesQuery = !q || o.customerName.toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  const filteredCustomers = state.activeCustomers.filter((c) => {
    const q = custSearch.trim().toLowerCase();
    return !q || c.name.toLowerCase().includes(q);
  });

  const feedbackOrders = state.customerOrders.filter((o) => Boolean(o.feedbackRating));
  const avgFeedbackRating =
    feedbackOrders.length > 0
      ? feedbackOrders.reduce((sum, o) => sum + (o.feedbackRating || 0), 0) /
        feedbackOrders.length
      : 0;

  const roundUnits = checkRound ? Math.max(0, qtyRound) : 0;
  const slimUnits = checkSlim ? Math.max(0, qtySlim) : 0;
  const posTotal = (roundUnits + slimUnits) * PRICE_PER_GALLON;
  const cashNum = parseFloat(posCash) || 0;
  const posChange = cashNum >= posTotal ? cashNum - posTotal : 0;

  function navigateTo(next: AdminSection) {
    setSection(next);
    setMobileMenuOpen(false);
  }

  async function handleProcessSale(e: FormEvent) {
    e.preventDefault();
    setPosBusy(true);
    try {
      await apiRequest('/api/pos/sale', {
        method: 'POST',
        token,
        body: {
          name: posName.trim(),
          roundUnits,
          slimUnits,
          cash: cashNum,
        },
      });
      onNotify('success', `Sale recorded for ${posName.trim()}.`);
      setPosName('');
      setCheckRound(false);
      setCheckSlim(false);
      setQtyRound(0);
      setQtySlim(0);
      setPosCash('');
      onBroadcastSync();
      await onRefresh();
      setSection('dashboard');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to process sale.');
    } finally {
      setPosBusy(false);
    }
  }

  async function updateOnlineOrderStatus(order: OnlineOrder, newStatus: OrderStatus) {
    const execute = async () => {
      try {
        await apiRequest('/api/orders/status', {
          method: 'POST',
          token,
          body: { orderId: order.id, status: newStatus },
        });
        onBroadcastSync();
        await onRefresh();
        if (newStatus === 'Completed') {
          onNotify(
            'success',
            `Order for ${order.customerName} completed and added to sales.`
          );
        } else {
          onNotify('success', `Order marked as ${newStatus}.`);
        }
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Failed to update order.');
      }
    };

    if (newStatus === 'Cancelled') {
      onRequestConfirm({
        title: 'Cancel Online Order',
        message: `Cancel online order for ${order.customerName}? This cannot be undone.`,
        confirmLabel: 'Cancel Order',
        tone: 'danger',
        onConfirm: execute,
      });
      return;
    }

    await execute();
  }

  function handleDeleteOrder(order: OnlineOrder) {
    const isCompleted = order.status === 'Completed';
    onRequestConfirm({
      title: 'Delete Online Order',
      message: isCompleted
        ? `Delete completed order for ${order.customerName}? Recorded sales totals and transaction history will remain intact.`
        : `Permanently delete this ${order.status.toLowerCase()} order for ${order.customerName}?`,
      confirmLabel: 'Delete Order',
      tone: 'danger',
      onConfirm: async () => {
        try {
          await apiRequest('/api/orders/delete', {
            method: 'POST',
            token,
            body: { orderId: order.id },
          });
          onBroadcastSync();
          await onRefresh();
          onNotify('success', `Deleted online order for ${order.customerName}.`);
        } catch (err) {
          onNotify('error', err instanceof Error ? err.message : 'Failed to delete order.');
        }
      },
    });
  }

  function handleDeleteCustomer(name: string) {
    onRequestConfirm({
      title: 'Remove Customer Record',
      message: `Permanently remove ${name}? This will subtract their totals from the Dashboard and delete their station history entries.`,
      confirmLabel: 'Delete Customer',
      tone: 'danger',
      onConfirm: async () => {
        try {
          await apiRequest('/api/customers/delete', {
            method: 'POST',
            token,
            body: { name },
          });
          onBroadcastSync();
          await onRefresh();
          onNotify('success', `Removed ${name} from customer records.`);
        } catch (err) {
          onNotify('error', err instanceof Error ? err.message : 'Failed to delete customer.');
        }
      },
    });
  }

  async function handleExport(type: 'excel' | 'notepad') {
    if (state.activeCustomers.length === 0) {
      onNotify('error', 'No customer records available to export.');
      return;
    }
    try {
      if (type === 'excel') {
        await downloadAuthenticatedFile('/api/export/excel', token, 'JK_Water_Report.csv');
      } else {
        await downloadAuthenticatedFile('/api/export/notepad', token, 'JK_Water_Log.txt');
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Export failed.');
    }
  }

  async function askJohnKen(queryText: string) {
    const trimmed = queryText.trim();
    if (!trimmed || chatBusy) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: trimmed,
    };
    setMessages((prev) => [...prev, userMsg]);
    setChatInput('');
    setChatBusy(true);

    try {
      const res = await apiRequest<{ ok: true; answer: JohnKenAnswer }>('/api/johnken', {
        method: 'POST',
        token,
        body: { query: trimmed },
      });
      setMessages((prev) => [
        ...prev,
        { id: `b-${Date.now()}`, role: 'bot', answer: res.answer },
      ]);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Assistant error.');
    } finally {
      setChatBusy(false);
    }
  }

  async function handleCopyPhoneLink() {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(phoneDownloadUrl);
      } else {
        const ta = document.createElement('textarea');
        ta.value = phoneDownloadUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setLinkCopied(true);
      onNotify('success', 'Phone download link copied to clipboard.');
      window.setTimeout(() => setLinkCopied(false), 2500);
    } catch {
      onNotify('error', 'Could not copy automatically. Please copy the link manually.');
    }
  }

  async function handleApkFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.apk') && !lowerName.endsWith('.zip')) {
      onNotify('error', 'Please select a .zip or .apk app package.');
      return;
    }

    const totalChunks = Math.ceil(file.size / APK_CHUNK_SIZE);
    if (totalChunks < 1) {
      onNotify('error', 'Selected .apk file is empty.');
      return;
    }

    setApkUploading(true);
    setApkProgress({ percent: 0, chunk: 0, totalChunks, fileName: file.name });

    try {
      const initRes = await apiRequest<{ ok: true; uploadId: string; chunkSize: number }>(
        '/api/apk/upload/init',
        {
          method: 'POST',
          token,
          body: {
            fileName: file.name,
            fileSize: file.size,
            totalChunks,
          },
        }
      );

      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        const start = chunkIndex * APK_CHUNK_SIZE;
        const end = Math.min(file.size, start + APK_CHUNK_SIZE);
        const slice = file.slice(start, end);
        const freshToken = token.startsWith('jk.') ? token : (await getFreshIdToken()) || token;

        const chunkRes = await fetch(
          `/api/apk/upload/chunk?uploadId=${encodeURIComponent(
            initRes.uploadId
          )}&chunkIndex=${chunkIndex}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${freshToken}`,
              'Content-Type': 'application/octet-stream',
            },
            body: slice,
          }
        );

        const chunkJson = (await chunkRes.json()) as { ok?: boolean; error?: string };
        if (!chunkRes.ok || chunkJson.ok === false) {
          throw new Error(chunkJson.error || `Failed uploading chunk ${chunkIndex + 1}`);
        }

        const percent = Math.round(((chunkIndex + 1) / totalChunks) * 100);
        setApkProgress({
          percent,
          chunk: chunkIndex + 1,
          totalChunks,
          fileName: file.name,
        });
      }

      const completeRes = await apiRequest<{ ok: true; apk: ApkInfo }>(
        '/api/apk/upload/complete',
        {
          method: 'POST',
          token,
          body: { uploadId: initRes.uploadId },
        }
      );

      setApkInfo(completeRes.apk);
      onNotify('success', `${completeRes.apk.fileName || 'APK'} uploaded successfully.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'APK upload failed.');
    } finally {
      setApkUploading(false);
      setApkProgress(null);
    }
  }

  function handleDeleteApk() {
    onRequestConfirm({
      title: 'Remove Uploaded APK',
      message: 'Remove the current Android .APK file from the Phone Download page?',
      confirmLabel: 'Remove APK',
      tone: 'danger',
      onConfirm: async () => {
        try {
          const res = await apiRequest<{ ok: true; apk: ApkInfo }>('/api/apk/delete', {
            method: 'POST',
            token,
          });
          setApkInfo(res.apk);
          onNotify('success', 'APK removed.');
        } catch (err) {
          onNotify('error', err instanceof Error ? err.message : 'Failed to remove APK.');
        }
      },
    });
  }

  function renderOrderRows(list: OnlineOrder[]) {
    return list.map((o) => {
      const unitParts: string[] = [];
      if (o.roundQty > 0) unitParts.push(`${o.roundQty} Round`);
      if (o.slimQty > 0) unitParts.push(`${o.slimQty} Slim`);
      const contactInfo = [o.phone, o.address].filter(Boolean).join(' · ');

      return (
        <tr key={o.id} className="border-b border-slate-100 hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40">
          <td className="px-4 py-3.5 align-middle">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              {o.customerName}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {contactInfo || 'No contact details'}
            </div>
          </td>
          <td className="px-4 py-3.5 align-middle font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              {o.dateTime}
            </span>
          </td>
          <td className="px-4 py-3.5 align-middle">
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
              {unitParts.join(', ')} ({o.items} units)
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {o.fulfillment} · Cash{o.note ? ` · Note: ${o.note}` : ''}
            </div>
            {o.feedbackRating ? (
              <div className="mt-1.5 rounded-md border border-amber-200/80 bg-amber-50/70 px-2.5 py-1.5 text-xs text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-100">
                <div className="flex items-center gap-1 font-semibold">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Star
                      key={n}
                      className={`h-3 w-3 ${
                        n <= (o.feedbackRating || 0)
                          ? 'fill-amber-400 text-amber-500'
                          : 'text-slate-300 dark:text-slate-600'
                      }`}
                    />
                  ))}
                  <span className="ml-1">Customer Feedback</span>
                </div>
                {o.feedbackComment && (
                  <p className="mt-0.5 text-slate-700 dark:text-slate-200">{o.feedbackComment}</p>
                )}
              </div>
            ) : null}
          </td>
          <td className="px-4 py-3.5 align-middle font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
            {formatPeso(o.total)}
          </td>
          <td className="px-4 py-3.5 align-middle">
            <span
              className={`inline-block rounded-md border px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${getOrderStatusStyle(
                o.status
              )}`}
            >
              {o.status}
            </span>
          </td>
          <td className="px-4 py-3.5 text-right align-middle">
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {(o.status === 'Pending' || o.status === 'Out for Delivery') && (
                <>
                  {o.status === 'Pending' && o.fulfillment === 'Delivery' && (
                    <button
                      type="button"
                      onClick={() => void updateOnlineOrderStatus(o, 'Out for Delivery')}
                      className="rounded-md bg-sky-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-sky-700 whitespace-nowrap shrink-0"
                    >
                      Deliver
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void updateOnlineOrderStatus(o, 'Completed')}
                    className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 whitespace-nowrap shrink-0"
                  >
                    Complete
                  </button>
                  <button
                    type="button"
                    onClick={() => void updateOnlineOrderStatus(o, 'Cancelled')}
                    className="rounded-md bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 transition-colors hover:bg-red-100 whitespace-nowrap shrink-0 dark:bg-red-950/60 dark:text-red-300 dark:hover:bg-red-900/70"
                  >
                    Cancel
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => handleDeleteOrder(o)}
                aria-label={`Delete order for ${o.customerName}`}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-red-600 transition-colors hover:bg-red-50 whitespace-nowrap shrink-0 dark:border-red-800/70 dark:bg-slate-900 dark:text-red-300 dark:hover:bg-red-950/60"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            </div>
          </td>
        </tr>
      );
    });
  }

  const todayLabel = new Date().toLocaleDateString();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 md:flex">
      {/* Mobile Header */}
      <header className="fixed inset-x-0 top-0 z-30 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 md:hidden">
        <div className="flex items-center gap-2 font-display text-base font-bold text-blue-600">
          <Droplets className="h-5 w-5" />
          <span className="whitespace-nowrap">John-Kenneth</span>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          aria-label="Toggle Menu"
          className="rounded-lg p-2 text-blue-600 hover:bg-slate-100"
        >
          {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </header>

      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-30 bg-slate-950/40 md:hidden"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 shrink-0 flex-col border-r border-slate-200 bg-white p-5 transition-transform duration-200 md:sticky md:top-0 md:h-screen md:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="mb-7 flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
            <Droplets className="h-5 w-5" />
          </div>
          <div>
            <div className="font-display text-base font-bold leading-tight text-blue-600">
              John-Kenneth
            </div>
            <div className="text-xs text-slate-500">Water Refilling Station</div>
          </div>
        </div>

        <nav className="flex flex-1 flex-col gap-1">
          <button
            type="button"
            onClick={() => navigateTo('dashboard')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'dashboard'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600'
            }`}
          >
            <PieChart className="h-4 w-4 shrink-0" />
            <span>Dashboard</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('pos')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'pos'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600'
            }`}
          >
            <Calculator className="h-4 w-4 shrink-0" />
            <span>Refilling POS</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('admin-orders')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'admin-orders'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600'
            }`}
          >
            <Truck className="h-4 w-4 shrink-0" />
            <span className="flex-1">Online Orders</span>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-xs font-bold tabular-nums ${
                section === 'admin-orders'
                  ? 'bg-white/20 text-white'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {pendingCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('customers')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'customers'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600'
            }`}
          >
            <Users className="h-4 w-4 shrink-0" />
            <span>Customers</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('admin-feedback')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'admin-feedback'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600'
            }`}
          >
            <MessageSquare className="h-4 w-4 shrink-0" />
            <span className="flex-1">Customer Feedback</span>
            {feedbackOrders.length > 0 && (
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-xs font-bold tabular-nums ${
                  section === 'admin-feedback'
                    ? 'bg-white/20 text-white'
                    : 'bg-blue-100 text-blue-700'
                }`}
              >
                {feedbackOrders.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => navigateTo('johnken')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'johnken'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600'
            }`}
          >
            <Bot className="h-4 w-4 shrink-0" />
            <span>JohnKen AI</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('settings')}
            className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
              section === 'settings'
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-blue-50 hover:text-blue-600'
            }`}
          >
            <Settings className="h-4 w-4 shrink-0" />
            <span>Admin Settings</span>
          </button>
        </nav>

        <div className="mt-6 flex flex-col gap-1 border-t border-slate-200 pt-4">
          <button
            type="button"
            onClick={() => void handleExport('excel')}
            className="flex items-center gap-3 rounded-lg px-3.5 py-2 text-left text-sm font-medium text-emerald-700 transition-colors hover:bg-emerald-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0" />
            <span>Export to Excel</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport('notepad')}
            className="flex items-center gap-3 rounded-lg px-3.5 py-2 text-left text-sm font-medium text-indigo-700 transition-colors hover:bg-indigo-50 whitespace-nowrap"
          >
            <FileText className="h-4 w-4 shrink-0" />
            <span>Export to Notepad</span>
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="flex items-center gap-3 rounded-lg px-3.5 py-2 text-left text-sm font-medium text-red-600 transition-colors hover:bg-red-50 whitespace-nowrap"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 px-4 pb-10 pt-20 sm:px-6 md:px-8 md:pt-8">
        <div className="mx-auto max-w-6xl">
          {section === 'dashboard' && (
            <section>
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                    Dashboard Overview
                  </h2>
                  <p className="mt-1 text-sm text-slate-500">
                    Station sales, live order queue, and recent refill ledger · {todayLabel}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigateTo('pos')}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap shrink-0"
                >
                  New POS Refill
                </button>
              </div>

              <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="text-xs font-medium text-slate-500">Lifetime Sales</div>
                  <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {formatPeso(state.lifetime.sales)}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="text-xs font-medium text-slate-500">Lifetime Refills</div>
                  <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {state.lifetime.refills}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => navigateTo('customers')}
                  className="rounded-xl border border-slate-200 bg-white p-5 text-left transition-colors hover:border-blue-400"
                >
                  <div className="text-xs font-medium text-slate-500">Total Customers</div>
                  <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {state.activeCustomers.length}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => navigateTo('admin-orders')}
                  className="rounded-xl border border-slate-200 bg-white p-5 text-left transition-colors hover:border-blue-400"
                >
                  <div className="text-xs font-medium text-slate-500">Pending Orders</div>
                  <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {pendingCount}
                  </div>
                </button>
              </div>

              {pendingCount > 0 && (
                <div className="mb-8">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg font-bold text-slate-900">
                      Incoming Customer Orders ({pendingCount})
                    </h3>
                    <button
                      type="button"
                      onClick={() => navigateTo('admin-orders')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-600 whitespace-nowrap"
                    >
                      Manage All Orders
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                    <table className="w-full min-w-[680px] border-collapse text-left">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                          <th className="px-4 py-3">Customer &amp; Contact</th>
                          <th className="px-4 py-3">Date &amp; Time</th>
                          <th className="px-4 py-3">Order Details</th>
                          <th className="px-4 py-3">Total</th>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody>{renderOrderRows(pendingOrdersList)}</tbody>
                    </table>
                  </div>
                </div>
              )}

              <div>
                <h3 className="mb-3 text-lg font-bold text-slate-900">Recent Transactions</h3>
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <table className="w-full min-w-[640px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                        <th className="px-4 py-3">Customer</th>
                        <th className="px-4 py-3">Date &amp; Time</th>
                        <th className="px-4 py-3">Items</th>
                        <th className="px-4 py-3">Total</th>
                        <th className="px-4 py-3">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {combinedRecentFeed.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-500">
                            No transactions recorded yet. Record a walk-in sale in Refilling POS.
                          </td>
                        </tr>
                      ) : (
                        combinedRecentFeed.map((item, idx) => (
                          <tr
                            key={`${item.name}-${item.dateTime}-${idx}`}
                            className="border-b border-slate-100 last:border-none"
                          >
                            <td className="px-4 py-3.5 align-middle">
                              <div className="font-semibold text-slate-900">{item.name}</div>
                              {item.note && (
                                <div className="mt-0.5 text-xs text-slate-500">{item.note}</div>
                              )}
                            </td>
                            <td className="px-4 py-3.5 align-middle font-mono text-xs text-slate-600 tabular-nums">
                              {item.dateTime || 'N/A'}
                            </td>
                            <td className="px-4 py-3.5 align-middle font-mono text-sm text-slate-700 tabular-nums">
                              {item.items} units
                            </td>
                            <td className="px-4 py-3.5 align-middle font-mono text-sm font-semibold text-slate-900 tabular-nums">
                              {formatPeso(item.total)}
                            </td>
                            <td className="px-4 py-3.5 align-middle">
                              <span
                                className={`inline-block rounded-md border px-2 py-0.5 text-xs font-semibold ${getOrderStatusStyle(
                                  item.status
                                )}`}
                              >
                                {item.status}
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}

          {section === 'pos' && (
            <section>
              <div className="mb-6">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">New Refill</h2>
                <p className="mt-1 text-sm text-slate-500">
                  Walk-in station POS · {formatPeso(PRICE_PER_GALLON)} per gallon
                </p>
              </div>

              <form onSubmit={handleProcessSale} className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_360px]">
                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
                  <div>
                    <label htmlFor="pos-name" className="block text-xs font-semibold text-slate-600">
                      Customer Name
                    </label>
                    <input
                      id="pos-name"
                      list="existing-customers-list"
                      type="text"
                      required
                      value={posName}
                      onChange={(e) => setPosName(e.target.value)}
                      placeholder="Enter customer name..."
                      className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                    />
                    <datalist id="existing-customers-list">
                      {state.activeCustomers.map((c) => (
                        <option key={c.name} value={c.name} />
                      ))}
                    </datalist>
                  </div>

                  <div className="space-y-3">
                    <div
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 transition-colors ${
                        checkRound
                          ? 'border-blue-500 bg-blue-50/60'
                          : 'border-slate-200 bg-white'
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
                          <div className="text-sm font-semibold text-slate-900">Round Gallon</div>
                          <div className="text-xs text-slate-500">
                            {formatPeso(PRICE_PER_GALLON)} / refill
                          </div>
                        </div>
                      </label>
                      <input
                        type="number"
                        min={0}
                        aria-label="Round gallon quantity"
                        value={qtyRound}
                        onChange={(e) => {
                          const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                          setQtyRound(val);
                          setCheckRound(val > 0);
                        }}
                        className="w-24 rounded-lg border border-slate-200 bg-white px-3 py-2 text-center font-mono text-sm tabular-nums outline-none focus:border-blue-600"
                      />
                    </div>

                    <div
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 transition-colors ${
                        checkSlim
                          ? 'border-blue-500 bg-blue-50/60'
                          : 'border-slate-200 bg-white'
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
                          <div className="text-sm font-semibold text-slate-900">Slim Gallon</div>
                          <div className="text-xs text-slate-500">
                            {formatPeso(PRICE_PER_GALLON)} / refill
                          </div>
                        </div>
                      </label>
                      <input
                        type="number"
                        min={0}
                        aria-label="Slim gallon quantity"
                        value={qtySlim}
                        onChange={(e) => {
                          const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                          setQtySlim(val);
                          setCheckSlim(val > 0);
                        }}
                        className="w-24 rounded-lg border border-slate-200 bg-white px-3 py-2 text-center font-mono text-sm tabular-nums outline-none focus:border-blue-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="pos-cash" className="block text-xs font-semibold text-slate-600">
                      Cash Tendered
                    </label>
                    <input
                      id="pos-cash"
                      type="number"
                      step="0.01"
                      min={0}
                      required
                      value={posCash}
                      onChange={(e) => setPosCash(e.target.value)}
                      placeholder="0.00"
                      className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                    />
                  </div>
                </div>

                <div className="rounded-xl bg-slate-900 p-6 text-white">
                  <h3 className="text-lg font-bold">Summary</h3>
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
                  </div>
                  <div className="mt-5 flex items-baseline justify-between border-t border-slate-700 pt-4">
                    <span className="text-base font-bold">Total</span>
                    <span className="font-mono text-2xl font-bold text-sky-400 tabular-nums">
                      {formatPeso(posTotal)}
                    </span>
                  </div>
                  <div className="mt-4 flex items-center justify-between text-base font-semibold text-emerald-400">
                    <span>Change</span>
                    <span className="font-mono tabular-nums">{formatPeso(posChange)}</span>
                  </div>
                  <button
                    type="submit"
                    disabled={posBusy}
                    className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60"
                  >
                    <Check className="h-4 w-4" />
                    {posBusy ? 'Recording...' : 'Finalize Sale'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {section === 'admin-orders' && (
            <section>
              <div className="mb-6">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                  Customer Online Orders
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Manage orders submitted by customers from their dashboard
                </p>
              </div>

              <div className="mb-5 flex flex-wrap items-center gap-3">
                <select
                  aria-label="Filter orders by status"
                  value={orderFilter}
                  onChange={(e) => setOrderFilter(e.target.value as 'all' | OrderStatus)}
                  className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-800 outline-none focus:border-blue-600"
                >
                  <option value="all">All Orders</option>
                  <option value="Pending">Pending Only</option>
                  <option value="Out for Delivery">Out for Delivery</option>
                  <option value="Completed">Completed</option>
                  <option value="Cancelled">Cancelled</option>
                </select>

                <div className="relative flex-1 min-w-[220px] max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                    placeholder="Search customer name..."
                    className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-9 pr-9 text-sm text-slate-900 outline-none focus:border-blue-600"
                  />
                  {orderSearch && (
                    <button
                      type="button"
                      onClick={() => setOrderSearch('')}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-red-600"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full min-w-[680px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                      <th className="px-4 py-3">Customer &amp; Contact</th>
                      <th className="px-4 py-3">Date &amp; Time</th>
                      <th className="px-4 py-3">Order Details</th>
                      <th className="px-4 py-3">Total</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredOrders.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-500">
                          {orderSearch || orderFilter !== 'all'
                            ? 'No matching orders found.'
                            : 'No online orders yet.'}
                        </td>
                      </tr>
                    ) : (
                      renderOrderRows(filteredOrders)
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {section === 'customers' && (
            <section>
              <div className="mb-6">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                  Customer Database
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Cumulative gallon counts, spending, and cash tendered per customer
                </p>
              </div>

              <div className="mb-5">
                <div className="relative max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={custSearch}
                    onChange={(e) => setCustSearch(e.target.value)}
                    placeholder="Search customer name..."
                    className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-9 pr-9 text-sm text-slate-900 outline-none focus:border-blue-600"
                  />
                  {custSearch && (
                    <button
                      type="button"
                      onClick={() => setCustSearch('')}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-red-600"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full min-w-[760px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                      <th className="px-4 py-3">Name</th>
                      <th className="px-4 py-3">Date &amp; Time</th>
                      <th className="px-4 py-3 text-right">Round</th>
                      <th className="px-4 py-3 text-right">Slim</th>
                      <th className="px-4 py-3 text-right">Total Amount</th>
                      <th className="px-4 py-3 text-right">Cash Tendered</th>
                      <th className="px-4 py-3 text-right">Total Change</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCustomers.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-8 text-center text-sm text-slate-500">
                          {custSearch ? 'No matching customers found.' : 'No customers found.'}
                        </td>
                      </tr>
                    ) : (
                      filteredCustomers.map((c) => (
                        <tr
                          key={c.name}
                          className="border-b border-slate-100 last:border-none hover:bg-slate-50/70"
                        >
                          <td className="px-4 py-3.5 font-semibold text-slate-900">{c.name}</td>
                          <td className="px-4 py-3.5 font-mono text-xs text-slate-600 tabular-nums">
                            {c.dateTime || 'N/A'}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono text-sm tabular-nums">
                            {c.roundCount}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono text-sm tabular-nums">
                            {c.slimCount}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono text-sm font-semibold text-slate-900 tabular-nums">
                            {formatPeso(c.totalAmountSpent)}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono text-sm text-slate-700 tabular-nums">
                            {formatPeso(c.totalCashTendered)}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono text-sm font-semibold text-emerald-700 tabular-nums">
                            {formatPeso(c.totalChangeReceived)}
                          </td>
                          <td className="px-4 py-3.5 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteCustomer(c.name)}
                              className="inline-flex items-center gap-1 rounded-md bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 whitespace-nowrap"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {section === 'admin-feedback' && (
            <section>
              <div className="mb-6">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                  Customer Feedback
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Ratings and experience reviews submitted by customers for completed orders
                </p>
              </div>

              <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="text-xs font-medium text-slate-500">Total Reviews</div>
                  <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {feedbackOrders.length}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="text-xs font-medium text-slate-500">Average Rating</div>
                  <div className="mt-2 flex items-center gap-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    <span>{feedbackOrders.length > 0 ? avgFeedbackRating.toFixed(1) : '—'}</span>
                    {feedbackOrders.length > 0 && (
                      <Star className="h-5 w-5 fill-amber-400 text-amber-500" />
                    )}
                  </div>
                </div>
              </div>

              {feedbackOrders.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                  No customer feedback has been submitted yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {feedbackOrders.map((o) => {
                    const unitParts: string[] = [];
                    if (o.roundQty > 0) unitParts.push(`${o.roundQty} Round`);
                    if (o.slimQty > 0) unitParts.push(`${o.slimQty} Slim`);

                    return (
                      <div
                        key={o.id}
                        className="rounded-xl border border-slate-200 bg-white p-5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="text-sm font-bold text-slate-900">
                              {o.customerName}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                              <span>
                                {unitParts.join(', ')} ({o.items} units)
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{o.fulfillment}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {formatPeso(o.total)}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-col items-end gap-1">
                            <div className="flex items-center gap-1">
                              {[1, 2, 3, 4, 5].map((n) => (
                                <Star
                                  key={n}
                                  className={`h-4 w-4 ${
                                    n <= (o.feedbackRating || 0)
                                      ? 'fill-amber-400 text-amber-500'
                                      : 'text-slate-300'
                                  }`}
                                />
                              ))}
                              <span className="ml-1 font-mono text-xs font-semibold text-slate-700 tabular-nums">
                                {o.feedbackRating}/5
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                              {o.feedbackAt || o.dateTime}
                            </span>
                          </div>
                        </div>

                        {o.feedbackComment && (
                          <p className="mt-3 rounded-lg border border-slate-100 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-700">
                            {o.feedbackComment}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {section === 'johnken' && (
            <section>
              <div className="mb-5">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                  JohnKen Station Assistant
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Query sales analytics, gallon breakdowns, customer records, and online orders
                </p>
              </div>

              <div className="mb-4 flex flex-wrap gap-2">
                {[
                  { label: 'Station Summary', q: 'Give me a full station summary' },
                  { label: "Today's Sales", q: 'How much are sales today?' },
                  { label: 'Pending Orders', q: 'How many pending online orders?' },
                  { label: 'Top Customer', q: 'Who is our top customer?' },
                  { label: 'Gallon Types', q: 'How many round vs slim gallons sold?' },
                ].map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => void askJohnKen(chip.q)}
                    className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 transition-colors hover:bg-blue-600 hover:text-white whitespace-nowrap"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              <div className="flex h-[540px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3.5">
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-100 text-blue-600">
                      <Bot className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-slate-900">JohnKen</div>
                      <div className="text-xs text-slate-500">Water Station Knowledge Assistant</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setMessages([
                        {
                          id: `clr-${Date.now()}`,
                          role: 'bot',
                          text: 'Chat history cleared. Ask me anything about your station records.',
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    Clear
                  </button>
                </div>

                <div className="flex-1 space-y-3 overflow-y-auto p-5">
                  {messages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                        msg.role === 'user'
                          ? 'ml-auto bg-blue-600 text-white'
                          : 'mr-auto border border-slate-200 bg-slate-50 text-slate-800'
                      }`}
                    >
                      {msg.text && <p>{msg.text}</p>}
                      {msg.answer && (
                        <div>
                          <div className="font-semibold text-slate-900">{msg.answer.title}</div>
                          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-slate-700">
                            {msg.answer.bullets.map((b, i) => (
                              <li key={i}>{b}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void askJohnKen(chatInput);
                  }}
                  className="flex gap-2.5 border-t border-slate-200 bg-white p-3.5"
                >
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Ask JohnKen a question about your sales..."
                    className="flex-1 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600"
                  />
                  <button
                    type="submit"
                    disabled={chatBusy}
                    aria-label="Send message"
                    className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </form>
              </div>
            </section>
          )}

          {section === 'settings' && (
            <section>
              <div className="mb-6">
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                  Admin Settings
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Manage Android APK distribution and the phone download link
                </p>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-6">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                      <Smartphone className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-slate-900">
                        Phone App Download Link
                      </h3>
                      <p className="mt-1 text-sm text-slate-500">
                        Share this link with Android phones to open the direct APK download page. PCs opening the main link continue to load the web app.
                      </p>
                    </div>
                  </div>

                  <div className="mt-5">
                    <label
                      htmlFor="phone-download-url"
                      className="block text-xs font-semibold text-slate-500"
                    >
                      Phone Download URL
                    </label>
                    <input
                      id="phone-download-url"
                      type="text"
                      readOnly
                      value={phoneDownloadUrl}
                      onFocus={(e) => e.currentTarget.select()}
                      className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 font-mono text-xs text-slate-800 outline-none"
                    />
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void handleCopyPhoneLink()}
                      className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap shrink-0"
                    >
                      {linkCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      {linkCopied ? 'Link Copied' : 'Copy Phone Download Link'}
                    </button>

                    <a
                      href="/?download=app"
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-600 whitespace-nowrap shrink-0"
                    >
                      <ExternalLink className="h-4 w-4" />
                      Preview Page
                    </a>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-6">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                      <Upload className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-slate-900">
                        Upload App Package (.APK / .ZIP)
                      </h3>
                      <p className="mt-1 text-sm text-slate-500">
                        Upload your <span className="font-mono font-semibold text-slate-700">.zip</span> or <span className="font-mono font-semibold text-slate-700">.apk</span> build. Files upload in 512 KB chunks and appear on the login screen and phone download page.
                      </p>
                    </div>
                  </div>

                  <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4">
                    <div className="text-xs font-semibold text-slate-500">Current Hosted Package</div>
                    {apkInfo.available ? (
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-mono text-sm font-semibold text-slate-900">
                            {apkInfo.fileName}
                          </div>
                          <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                            {formatBytes(apkInfo.sizeBytes)} · Updated {apkInfo.updatedAt || 'just now'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={apkUploading}
                          onClick={handleDeleteApk}
                          className="inline-flex items-center gap-1.5 rounded-md bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 whitespace-nowrap"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Remove
                        </button>
                      </div>
                    ) : (
                      <div className="mt-1 text-sm text-slate-600">
                        No .APK or .ZIP file uploaded yet.
                      </div>
                    )}
                  </div>

                  {apkProgress && (
                    <div className="mt-4">
                      <div className="mb-1.5 flex items-center justify-between text-xs text-slate-600">
                        <span className="truncate font-medium">{apkProgress.fileName}</span>
                        <span className="font-mono tabular-nums">
                          Chunk {apkProgress.chunk}/{apkProgress.totalChunks} ({apkProgress.percent}%)
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className="h-full bg-blue-600 transition-all duration-150"
                          style={{ width: `${apkProgress.percent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  <input
                    ref={apkInputRef}
                    type="file"
                    accept=".apk,.zip,application/vnd.android.package-archive,application/zip"
                    onChange={(e) => void handleApkFileChange(e)}
                    className="hidden"
                  />

                  <div className="mt-4">
                    <button
                      type="button"
                      disabled={apkUploading}
                      onClick={() => apkInputRef.current?.click()}
                      className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      <Upload className="h-4 w-4" />
                      {apkUploading ? 'Uploading 512 KB chunks...' : 'Upload .APK / .ZIP'}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
