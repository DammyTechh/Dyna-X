import type { Metadata } from 'next';
import { headers } from 'next/headers';
import InstallButton from '@/components/pwa/InstallButton';
import InstallBanner from '@/components/pwa/InstallBanner';
import WalkthroughTour from '@/components/onboarding/WalkthroughTour';

// DynaX Pro and DynaX Physio share this one dashboard (prosthetist/orthotist
// and physiotherapist roles both land on /dashboard/professional per
// getDashboardRoute), but each installs as its own branded PWA. The install
// affordances below have to pick their manifest/icons/copy per host rather
// than hardcoding Pro, or physio.dynax.app visitors would get no install
// prompt at all (host mismatch against a Pro-only `expectedHost`) — or, if
// prompted anyway, would install an app misnamed "DynaX Pro".
const BRANDS = {
  pro: {
    manifest: '/pro-manifest.json',
    title: 'DynaX Pro',
    iconDir: 'pro-icon',
    host: 'pro.dynax.app',
    bannerBody:
      'Add DynaX Pro to your home screen for faster access to your clinical workspace — works offline and feels like a native app.',
  },
  physio: {
    manifest: '/physio-manifest.json',
    title: 'DynaX Physio',
    iconDir: 'physio-icon',
    host: 'physio.dynax.app',
    bannerBody:
      'Add DynaX Physio to your home screen for faster access to your clinical workspace — works offline and feels like a native app.',
  },
} as const;

function brandForHost(host: string) {
  return host === BRANDS.physio.host ? BRANDS.physio : BRANDS.pro;
}

// iOS ignores the manifest name for Add to Home Screen — it reads
// apple-mobile-web-app-title, falling back to the document title. Without both
// of these the app installs as "DynaX" on iOS no matter what the manifest says.
// iOS ignores the manifest icons array too — the home-screen icon comes from
// apple-touch-icon, so without this override both Pro and Physio would install
// with the shared DynaX mark. Declaring `icon` alongside it keeps the browser
// tab consistent. `generateMetadata` (not a static export) is what lets this
// vary by the request's Host header instead of being pinned to Pro.
export async function generateMetadata(): Promise<Metadata> {
  const host = (await headers()).get('host')?.split(':')[0].toLowerCase() || '';
  const brand = brandForHost(host);
  return {
    manifest: brand.manifest,
    title: brand.title,
    appleWebApp: {
      capable: true,
      title: brand.title,
      statusBarStyle: 'default',
    },
    icons: {
      icon: [
        { url: `/icons/${brand.iconDir}-192.png`, sizes: '192x192', type: 'image/png' },
        { url: `/icons/${brand.iconDir}-512.png`, sizes: '512x512', type: 'image/png' },
      ],
      apple: { url: `/icons/${brand.iconDir}-512.png`, sizes: '512x512', type: 'image/png' },
    },
  };
}

export default async function ProfessionalDashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const host = (await headers()).get('host')?.split(':')[0].toLowerCase() || '';
  const brand = brandForHost(host);

  return (
    <>
      <InstallBanner
        expectedHost={brand.host}
        productName={brand.title}
        title={`Install ${brand.title}`}
        body={brand.bannerBody}
      />
      {children}
      <WalkthroughTour role="professional" />
      {/* Lives in the layout, not a page: beforeinstallprompt fires per page
          load, so an install affordance pinned to one page disappears the
          moment the user navigates. Here it persists for the whole session. */}
      <InstallButton expectedHost={brand.host} className="fixed bottom-4 right-4 z-40" />
    </>
  );
}
