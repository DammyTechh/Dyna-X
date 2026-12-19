/** DynaX Studio web landing / download page. */
export const STUDIO_URL = process.env.NEXT_PUBLIC_STUDIO_URL || 'https://studio.dynax.app';

/**
 * Custom URL scheme registered by the DynaX Studio Windows installer
 * (dynax-studio/packaging/dynax_studio.iss, [Registry] section). Opening it
 * launches the installed desktop app. Installs that predate the scheme have
 * no handler, so the browser silently does nothing — callers should offer
 * STUDIO_URL as the fallback.
 */
export const STUDIO_DESKTOP_URL = 'dynax-studio://open';

/** The desktop app is Windows-only. */
export function canLaunchStudioDesktop(): boolean {
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
}
