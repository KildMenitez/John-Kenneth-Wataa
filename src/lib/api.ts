import { getFreshIdToken } from './firebase';

export const PRICE_PER_GALLON = 20;

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function formatPeso(amount: number): string {
  return `₱ ${Number(amount || 0).toFixed(2)}`;
}

function appendCacheBuster(url: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_t=${Date.now()}`;
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    token?: string | null;
    body?: unknown;
  } = {}
): Promise<T> {
  const method = options.method || 'GET';
  let bearerToken = options.token ?? (await getFreshIdToken());

  const executeFetch = async (activeToken: string | null) => {
    const headers: Record<string, string> = {};
    if (activeToken) {
      headers['Authorization'] = `Bearer ${activeToken}`;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const targetUrl = method === 'GET' ? appendCacheBuster(url) : url;
    return fetch(targetUrl, {
      method,
      headers,
      cache: 'no-store',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  };

  let res = await executeFetch(bearerToken);

  // If a Firebase ID token expired right before the request, force-refresh once and retry
  if (res.status === 401 && (!bearerToken || !bearerToken.startsWith('jk.'))) {
    const refreshed = await getFreshIdToken(true);
    if (refreshed && refreshed !== bearerToken) {
      bearerToken = refreshed;
      res = await executeFetch(bearerToken);
    }
  }

  let data: (T & { ok?: boolean; error?: string }) | null = null;
  try {
    data = (await res.json()) as T & { ok?: boolean; error?: string };
  } catch {
    data = null;
  }

  if (!res.ok || !data || data.ok === false) {
    throw new ApiError(res.status, data?.error || 'Request failed');
  }
  return data;
}

export async function downloadAuthenticatedFile(
  url: string,
  token: string,
  fallbackFilename: string
): Promise<void> {
  const bearerToken = (await getFreshIdToken()) || token;
  const res = await fetch(appendCacheBuster(url), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
    },
    cache: 'no-store',
  });

  if (!res.ok) {
    let message = 'Failed to export file.';
    try {
      const text = await res.text();
      if (text) message = text;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] || fallbackFilename;

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}
