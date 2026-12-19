'use client';

import { useEffect, useState } from 'react';
import { analyticsEnabled, disableGa4, loadGa4, readConsent, writeConsent, type Consent } from '@/lib/studio-analytics';

/**
 * Opt-in analytics banner for the DynaX Studio download page. Renders nothing
 * (and loads nothing) unless NEXT_PUBLIC_GA4_MEASUREMENT_ID is configured.
 */
export function StudioAnalyticsConsent() {
  const [consent, setConsent] = useState<Consent | 'unknown'>('unknown');

  useEffect(() => {
    if (!analyticsEnabled()) return;
    const c = readConsent();
    setConsent(c);
    if (c === 'granted') loadGa4();
    // Leaving the download page (client-side) must not keep sending hits.
    return () => disableGa4();
  }, []);

  if (!analyticsEnabled() || consent !== null) return null;

  return (
    <div
      role="dialog"
      aria-live="polite"
      aria-label="Analytics consent"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto max-w-xl rounded-2xl border border-white/10 bg-slate-900/95 p-4 text-sm text-slate-300 shadow-2xl backdrop-blur sm:inset-x-6"
    >
      <p>
        May we use Google Analytics on this page to count visits and downloads? It sets analytics cookies on this download page only and never on
        DynaX clinical apps. It collects no patient or clinical information.
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          onClick={() => {
            writeConsent('denied');
            setConsent('denied');
          }}
          className="rounded-xl px-4 py-2 font-medium text-slate-300 transition hover:bg-white/5"
        >
          Decline
        </button>
        <button
          type="button"
          onClick={() => {
            writeConsent('granted');
            setConsent('granted');
            loadGa4();
          }}
          className="rounded-xl bg-teal-400 px-4 py-2 font-semibold text-slate-950 transition hover:brightness-110"
        >
          Accept analytics
        </button>
      </div>
    </div>
  );
}
