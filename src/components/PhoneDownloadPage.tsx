import { useEffect, useState } from 'react';
import { Droplets, Download, Smartphone, ArrowRight } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { ApkInfo } from '../types';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PhoneDownloadPage() {
  const [loading, setLoading] = useState(true);
  const [apk, setApk] = useState<ApkInfo>({
    available: false,
    fileName: null,
    sizeBytes: 0,
    updatedAt: null,
  });

  useEffect(() => {
    let active = true;
    apiRequest<{ ok: true; apk: ApkInfo }>('/api/apk/info')
      .then((res) => {
        if (active) setApk(res.apk);
      })
      .catch(() => {
        // ignore
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const isDesktop =
    typeof navigator !== 'undefined' &&
    !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const isZip = Boolean(apk.fileName?.toLowerCase().endsWith('.zip'));

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-700 via-blue-600 to-sky-700 px-4 py-8 flex items-center justify-center">
      <div className="w-full max-w-md rounded-2xl border border-white/15 bg-white p-7 shadow-2xl sm:p-8">
        <div className="flex flex-col items-center text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
            <Droplets className="h-8 w-8" />
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900">
            John-Kenneth
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Water Refilling Station · App Download
          </p>
        </div>

        <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-blue-600">
              <Smartphone className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-bold text-slate-900">
                {loading
                  ? 'Checking latest package...'
                  : apk.available
                  ? apk.fileName
                  : 'App Not Uploaded Yet'}
              </div>
              {!loading && apk.available && (
                <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                  {formatBytes(apk.sizeBytes)}
                  {apk.updatedAt ? ` · Updated ${apk.updatedAt}` : ''}
                </div>
              )}
            </div>
          </div>

          {!loading && apk.available ? (
            <a
              href="/api/apk/download"
              download={apk.fileName || 'JKWaterStation.zip'}
              className="mt-5 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-700"
            >
              <Download className="h-4 w-4" />
              {isZip ? 'Download App (.ZIP)' : 'Download APK'}
            </a>
          ) : !loading ? (
            <p className="mt-4 text-xs leading-relaxed text-slate-600">
              The station administrator has not uploaded an app package (.zip or .apk) yet. Check back after uploading from Admin Settings.
            </p>
          ) : null}
        </div>

        {apk.available && (
          <ol className="mt-5 space-y-2 text-xs leading-relaxed text-slate-600">
            <li>
              1. Tap <strong>{isZip ? 'Download App (.ZIP)' : 'Download APK'}</strong> above.
            </li>
            <li>
              2. {isZip ? 'Extract the downloaded' : 'Open the downloaded'}{' '}
              <span className="font-mono font-semibold text-slate-800">
                {isZip ? '.zip' : '.apk'}
              </span>{' '}
              {isZip ? 'archive and run/install the app.' : 'file from your Downloads folder.'}
            </li>
            <li>3. Allow installation from your browser if Android prompts you.</li>
          </ol>
        )}

        {isDesktop && (
          <p className="mt-5 text-center text-xs text-slate-500">
            Viewing on a PC. Open the main link without{' '}
            <span className="font-mono">?download=app</span> for the web app.
          </p>
        )}

        <div className="mt-6 border-t border-slate-200 pt-4 text-center">
          <a
            href="/"
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-600 hover:text-blue-700"
          >
            Open Web App
            <ArrowRight className="h-4 w-4" />
          </a>
        </div>
      </div>
    </div>
  );
}
