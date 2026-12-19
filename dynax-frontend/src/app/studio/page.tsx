'use client';

import { useEffect, useState, type MouseEvent } from 'react';
import {
  Download, Monitor, ShieldCheck, Boxes, Cpu, HardDrive, CheckCircle2,
  Loader2, FileText, ScanLine, Sparkles, Layers, AlertTriangle,
} from 'lucide-react';
import { StudioAnalyticsConsent } from '@/components/studio/StudioAnalyticsConsent';
import { trackStudioDownload } from '@/lib/studio-analytics';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'https://api.dynax.app/api/v1').replace(/\/$/, '');

interface ReleaseManifest {
  product: string;
  version: string;
  minimum_supported_version: string | null;
  download_url: string | null;
  release_notes_url: string | null;
  published_at: string | null;
  sha256: string | null;
}

// Supabase serves public objects inline unless asked otherwise. Adding
// `?download=<name>` makes it send `Content-Disposition: attachment`, so a
// successful download never navigates the tab away from this page.
function asAttachment(url: string): string {
  try {
    const u = new URL(url);
    const isSupabase = u.hostname.endsWith('.supabase.co');
    if (isSupabase && !u.searchParams.has('download')) {
      const filename = decodeURIComponent(u.pathname.split('/').pop() || '') || 'DynaX-Studio.zip';
      u.searchParams.set('download', filename);
    }
    return u.toString();
  } catch {
    return url;
  }
}

export default function StudioDownloadPage() {
  const [release, setRelease] = useState<ReleaseManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${API_BASE}/releases/current`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setRelease(data))
      .catch(() => setRelease(null))
      .finally(() => setLoading(false));
  }, []);

  const version = release?.version;
  const downloadUrl = release?.download_url || null;
  const notesUrl = release?.release_notes_url || null;
  const sha256 = release?.sha256 || null;
  const published = release?.published_at
    ? new Date(release.published_at).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
    : null;

  // Verify the artefact exists before sending anyone to it. Without this a
  // missing object drops the user on a raw JSON 404 body, which reads like the
  // download button is simply broken.
  async function handleDownload(e: MouseEvent<HTMLAnchorElement>) {
    if (!downloadUrl) return;
    e.preventDefault();
    setDownloadError(null);
    setChecking(true);
    try {
      const head = await fetch(downloadUrl, { method: 'HEAD', cache: 'no-store' });
      if (!head.ok) {
        setDownloadError(
          `This build isn’t available right now (error ${head.status}). We’ve been notified — ` +
            'please try again in a few minutes or contact support@dynax.app.',
        );
        return;
      }
      // Counted only when the browser is actually sent to the file (no-op without analytics consent).
      trackStudioDownload({ version, downloadUrl });
      window.location.href = asAttachment(downloadUrl);
    } catch {
      // Network or CORS failure on the probe alone shouldn't block a working
      // download — fall through and let the browser try it directly.
      trackStudioDownload({ version, downloadUrl });
      window.location.href = asAttachment(downloadUrl);
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top bar */}
      <header className="border-b border-white/5">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-teal-400 to-blue-600 text-white">
              <Boxes className="h-5 w-5" />
            </span>
            <span className="font-bold tracking-tight">DynaX Studio</span>
          </div>
          <a href="https://www.dynax.app" className="text-sm text-slate-400 transition hover:text-white">
            dynax.app
          </a>
        </div>
      </header>

      {/* Hero */}
      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute -top-32 left-1/2 h-96 w-[42rem] -translate-x-1/2 rounded-full bg-teal-500/15 blur-3xl" />
        <div className="relative mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-24">
          <div className="mx-auto max-w-3xl text-center">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-teal-300">
              <Sparkles className="h-3.5 w-3.5" /> Desktop design suite for prosthetics & orthotics
            </div>
            <h1 className="text-4xl font-extrabold leading-tight tracking-tight sm:text-6xl">
              Design clinical devices,
              <span className="bg-gradient-to-r from-teal-300 to-blue-400 bg-clip-text text-transparent"> faster.</span>
            </h1>
            <p className="mx-auto mt-5 max-w-xl text-base text-slate-400 sm:text-lg">
              DynaX Studio brings your 3D scans into a guided Blender workspace — import, clean, sculpt and
              prepare sockets and orthoses for fabrication, all from one app.
            </p>

            {/* Download CTA */}
            <div className="mt-9 flex flex-col items-center gap-3">
              {loading ? (
                <div className="flex h-14 w-64 items-center justify-center rounded-2xl bg-white/5">
                  <Loader2 className="h-5 w-5 animate-spin text-slate-400" />
                </div>
              ) : downloadUrl ? (
                <a
                  href={asAttachment(downloadUrl)}
                  onClick={handleDownload}
                  aria-busy={checking}
                  className="group inline-flex h-14 items-center gap-3 rounded-2xl bg-gradient-to-r from-teal-400 to-blue-500 px-8 text-base font-bold text-slate-950 shadow-lg shadow-teal-500/20 transition hover:brightness-110 aria-busy:opacity-70"
                >
                  {checking ? <Loader2 className="h-5 w-5 animate-spin" /> : <Download className="h-5 w-5" />}
                  {checking ? 'Preparing download…' : 'Download for Windows'}
                </a>
              ) : (
                <div className="inline-flex h-14 items-center gap-3 rounded-2xl border border-white/10 bg-white/5 px-8 text-base font-semibold text-slate-400">
                  <Monitor className="h-5 w-5" /> Download coming soon
                </div>
              )}
              {downloadError && (
                <div
                  role="alert"
                  className="flex max-w-md items-start gap-2.5 rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-left text-sm text-amber-200"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{downloadError}</span>
                </div>
              )}
              <div className="flex items-center gap-3 text-sm text-slate-500">
                {version && <span>Version {version}</span>}
                {version && published && <span className="text-slate-700">•</span>}
                {published && <span>{published}</span>}
                {notesUrl && (
                  <>
                    <span className="text-slate-700">•</span>
                    <a href={notesUrl} className="inline-flex items-center gap-1 text-teal-400 transition hover:text-teal-300">
                      <FileText className="h-3.5 w-3.5" /> Release notes
                    </a>
                  </>
                )}
              </div>
              <p className="text-xs text-slate-600">Windows 10 / 11 (64-bit)</p>
              {sha256 && (
                <p className="max-w-md text-center text-[11px] leading-relaxed text-slate-600">
                  SHA-256:{' '}
                  <code className="break-all rounded bg-white/5 px-1.5 py-0.5 text-slate-400">{sha256}</code>
                </p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Features */}
      <section className="mx-auto max-w-6xl px-5 pb-8 sm:px-8">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[
            { icon: ScanLine, title: 'Scan to model', body: 'Bring in scans from the DynaX Scanner and turn them into clean, workable meshes.' },
            { icon: Layers, title: 'Guided workflows', body: 'ParaForge and ParaFly steps walk you through socket and orthosis design.' },
            { icon: Boxes, title: 'Blender-powered', body: 'A full 3D toolset under the hood, set up for clinical work — no Blender expertise needed.' },
            { icon: ShieldCheck, title: 'Signs in with DynaX', body: 'One DynaX account across Clinic, Scanner and Studio. Your work stays connected.' },
            { icon: Sparkles, title: 'Auto-updates', body: 'Studio checks for new versions and guides you through updating in a click.' },
            { icon: Download, title: 'Blender built in', body: 'Blender ships bundled inside the installer — nothing to download separately, and it works fully offline.' },
          ].map((f) => (
            <div key={f.title} className="rounded-2xl border border-white/5 bg-white/[0.03] p-6 transition hover:border-white/10 hover:bg-white/[0.05]">
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500/20 to-blue-500/20 text-teal-300">
                <f.icon className="h-5 w-5" />
              </div>
              <h3 className="font-semibold text-white">{f.title}</h3>
              <p className="mt-1.5 text-sm text-slate-400">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Install steps + requirements */}
      <section className="mx-auto max-w-6xl px-5 py-14 sm:px-8">
        <div className="grid gap-8 lg:grid-cols-2">
          <div>
            <h2 className="text-2xl font-bold">Get started in minutes</h2>
            <ol className="mt-6 space-y-5">
              {[
                { t: 'Download & run the installer', d: 'Click Download for Windows above, then open the installer.' },
                { t: 'Sign in with DynaX', d: 'Use your DynaX clinic account — the same one you use for the web app and scanner.' },
                { t: 'Blender is already there', d: 'Blender is bundled in the installer, so there’s nothing else to set up — works fully offline.' },
                { t: 'Start a workflow', d: 'Import a scan and follow the guided ParaForge / ParaFly steps.' },
              ].map((s, i) => (
                <li key={s.t} className="flex gap-4">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-teal-400 to-blue-500 text-sm font-bold text-slate-950">
                    {i + 1}
                  </span>
                  <div>
                    <p className="font-semibold text-white">{s.t}</p>
                    <p className="mt-0.5 text-sm text-slate-400">{s.d}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div className="rounded-3xl border border-white/5 bg-white/[0.03] p-7">
            <h2 className="text-lg font-bold">System requirements</h2>
            <ul className="mt-5 space-y-4 text-sm">
              {[
                { icon: Monitor, t: 'Windows 10 or 11', d: '64-bit' },
                { icon: Cpu, t: 'Modern multi-core CPU', d: 'A dedicated GPU is recommended for smooth 3D' },
                { icon: HardDrive, t: '~4 GB free disk space', d: 'Includes the bundled Blender runtime' },
                { icon: ShieldCheck, t: 'A DynaX account', d: 'To sign in and sync your work' },
              ].map((r) => (
                <li key={r.t} className="flex items-start gap-3">
                  <r.icon className="mt-0.5 h-5 w-5 shrink-0 text-teal-300" />
                  <div>
                    <p className="font-medium text-white">{r.t}</p>
                    <p className="text-slate-400">{r.d}</p>
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-6 flex items-center gap-2 rounded-xl bg-teal-500/10 p-3 text-xs text-teal-200">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              Blender is bundled in the installer — works fully offline, nothing to download separately.
            </div>
          </div>
        </div>
      </section>

      <footer className="border-t border-white/5">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-5 py-8 text-sm text-slate-500 sm:flex-row sm:px-8">
          <span>© {new Date().getFullYear()} DynaX · Dynalimb</span>
          <div className="flex items-center gap-5">
            <a href="https://www.dynax.app" className="transition hover:text-white">Clinic</a>
            <a href="https://scanner.dynax.app" className="transition hover:text-white">Scanner</a>
            {notesUrl && <a href={notesUrl} className="transition hover:text-white">Release notes</a>}
          </div>
        </div>
      </footer>
      <StudioAnalyticsConsent />
    </div>
  );
}
