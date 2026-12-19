'use client';

import { useEffect, useState } from 'react';

// Registers the service worker so the scanner is installable as a PWA. Push
// notifications register it too (see lib/push.ts), but that only happens once a
// user opts in — installability needs a worker with a fetch handler present on
// first visit, so the scanner registers it unconditionally.
//
// Shared across every subdomain (pro/care/physio/scanner.dynax.app), so the
// update banner below applies to all four installed PWA identities.
export default function ServiceWorkerRegistrar() {
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    let registration: ServiceWorkerRegistration | undefined;

    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        registration = reg;
      })
      .catch(() => {
        // Registration failures are non-fatal — the scanner still works online.
      });

    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'SW_UPDATED') {
        setUpdateAvailable(true);
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);

    const interval = setInterval(() => {
      registration?.update().catch(() => {});
    }, 60000);

    return () => {
      navigator.serviceWorker.removeEventListener('message', onMessage);
      clearInterval(interval);
    };
  }, []);

  if (!updateAvailable) return null;

  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="fixed bottom-0 left-0 right-0 z-[9999] w-full animate-in slide-in-from-bottom duration-300 bg-dynax-teal px-4 py-3 text-center text-sm font-medium text-white shadow-lg"
    >
      New version available — tap to update
    </button>
  );
}
