/**
 * GA4 measurement for the DynaX Studio download page ONLY.
 *
 * Scope and privacy rules:
 *  - Loaded only on /studio (studio.dynax.app). Never on clinical, patient or
 *    professional surfaces, so no patient or clinical data can reach GA4.
 *  - Nothing is loaded and no request is sent to Google until the visitor
 *    accepts analytics. Declining or ignoring the banner means no tracking.
 *  - Inert unless NEXT_PUBLIC_GA4_MEASUREMENT_ID is set at build time.
 *  - The download event carries only release metadata (version, platform,
 *    file name, file URL without query string), never user data.
 *
 * Consumed by DynaX Analytics (analytics.dynax.app) as the primary website
 * download metric: event `dynax_studio_download`.
 */

export const GA4_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID || '';
export const DOWNLOAD_EVENT = 'dynax_studio_download';
const CONSENT_KEY = 'dynax_studio_analytics_consent';

export type Consent = 'granted' | 'denied' | null;

type Gtag = (...args: unknown[]) => void;
declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: Gtag;
  }
}

export function analyticsEnabled(): boolean {
  return /^G-[A-Z0-9]+$/i.test(GA4_MEASUREMENT_ID);
}

export function readConsent(): Consent {
  if (typeof window === 'undefined') return null;
  try {
    const v = window.localStorage.getItem(CONSENT_KEY);
    return v === 'granted' || v === 'denied' ? v : null;
  } catch {
    return null;
  }
}

export function writeConsent(c: Exclude<Consent, null>): void {
  try {
    window.localStorage.setItem(CONSENT_KEY, c);
  } catch {
    /* storage unavailable: consent lasts for this page view only */
  }
}

let loaded = false;

/** Injects gtag.js. Call only after the visitor has granted consent. */
export function loadGa4(): void {
  if (loaded || typeof window === 'undefined' || !analyticsEnabled()) return;
  loaded = true;
  (window as unknown as Record<string, unknown>)[`ga-disable-${GA4_MEASUREMENT_ID}`] = false;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer!.push(arguments);
  };
  window.gtag('consent', 'default', {
    analytics_storage: 'granted',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
  window.gtag('js', new Date());
  window.gtag('config', GA4_MEASUREMENT_ID, {
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  const s = document.createElement('script');
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA4_MEASUREMENT_ID)}`;
  document.head.appendChild(s);
}

/** Stops any further hits (used when leaving the download page or withdrawing consent). */
export function disableGa4(): void {
  if (typeof window === 'undefined' || !analyticsEnabled()) return;
  (window as unknown as Record<string, unknown>)[`ga-disable-${GA4_MEASUREMENT_ID}`] = true;
}

function fileNameFrom(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
  } catch {
    return '';
  }
}

function withoutQuery(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

/**
 * Records one click on the download button. No-op without consent. Fired once
 * per click from the page's own handler, so it is the single source of the
 * website download metric (automatic `file_download` is not summed with it).
 */
export function trackStudioDownload(p: { version: string | null | undefined; downloadUrl: string; platform?: string }): void {
  if (typeof window === 'undefined' || !window.gtag || readConsent() !== 'granted') return;
  window.gtag('event', DOWNLOAD_EVENT, {
    software_version: p.version || '(unknown)',
    download_platform: p.platform || 'windows',
    file_name: fileNameFrom(p.downloadUrl),
    download_url: withoutQuery(p.downloadUrl),
    transport_type: 'beacon',
  });
}
