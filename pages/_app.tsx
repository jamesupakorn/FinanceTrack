import Head from 'next/head';
import type { AppProps } from 'next/app';
import { Noto_Sans_Thai, IBM_Plex_Mono } from 'next/font/google';
import { SessionProvider } from '../src/frontend/contexts/SessionContext';
import Toast from '../src/frontend/components/Toast';
import ErrorBoundary from '../src/frontend/components/ErrorBoundary';
import { ListViewProvider } from '../src/frontend/contexts/ListViewContext';
import { useSession } from '../src/frontend/contexts/SessionContext';
import Router, { useRouter } from 'next/router';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { installOverlayHistory } from '../src/shared/utils/frontend/overlayHistory';
import { subscribeThemePreference, syncThemePreference } from '../src/shared/utils/frontend/themePreference';
import '../src/frontend/styles/globals.css';

// "Warm App Surface" redesign fonts (UX_SPEC §3.2), self-hosted at build time via next/font — no
// runtime request to fonts.googleapis.com (ADR-019 rule 7). Only the 4 weights the type scale
// actually uses are loaded (400 body, 500 emphasis/labels, 600 headings/money, 700 the hero figure).
// Noto Sans Thai replaces Anuphan (ADR-039) — same subsets/weights/display/variable, so this is a
// constructor/import-name swap only, with no new FOIT/FOUT exposure.
// `variable` sets these as CSS custom properties named to match globals.css's own §3.2 token names,
// so they shadow (for anything inside the wrapper below) the literal fallback strings globals.css
// defines at :root for contexts outside this wrapper.
const notoSansThai = Noto_Sans_Thai({
  subsets: ['thai', 'latin'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  variable: '--font-sans'
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  variable: '--font-numeric'
});

function RouteListViews({ children }: { children: ReactNode }) {
  const { currentUser } = useSession();
  const router = useRouter();
  return <ListViewProvider key={`${router.pathname}:${currentUser?.id ?? ''}`}>{children}</ListViewProvider>;
}

// Back closes overlays first (ADR-036). Pass the next/router singleton, never a useRouter() snapshot.
function OverlayHistoryInstaller() {
  useEffect(() => installOverlayHistory(Router), []);
  return null;
}

// E20: cross-tab theme sync must apply to every page, not just /settings (ThemeToggle only mounts
// there). This is a second, independent `subscribeThemePreference` subscription — additive, not a
// replacement of ThemeToggle's own — so a tab with no visible theme control still keeps its
// `<html data-theme>` in sync when another tab changes the stored preference (bug D1b-1).
function ThemeSyncInstaller() {
  useEffect(() => {
    const unsubscribe = subscribeThemePreference(() => {});
    // Reconcile changes that occurred after pre-paint but before the listener was installed.
    syncThemePreference();
    return unsubscribe;
  }, []);
  return null;
}

function MyApp({ Component, pageProps }: AppProps) {
  return (
    <SessionProvider>
      <Head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, user-scalable=yes, viewport-fit=cover" />
        {/* SEO/OG meta tags (TD-L02) — copy reused verbatim from package.json/manifest.json,
            not re-authored. Sitewide default here since no page currently overrides <Head>. */}
        <title>FinanceTrack — บัญชีรับจ่ายย้อนหลัง 12 เดือน</title>
        <meta name="description" content="บัญชีรับจ่ายย้อนหลัง 12 เดือน" />
        <meta property="og:title" content="FinanceTrack" />
        <meta property="og:description" content="บัญชีรับจ่ายย้อนหลัง 12 เดือน" />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="FinanceTrack" />
        <meta property="og:image" content="/icons/icon-512.png" />
        <meta name="twitter:card" content="summary" />
      </Head>
      {/* No pages/_document.js exists in this Pages Router project, and Foundation deliberately
          doesn't add one (architecture-review-foundation.md) — so the font-variable classes are
          applied at this wrapper, the highest common ancestor _app.js actually renders, instead
          of on <html>/<body>. */}
      <div className={`${notoSansThai.variable} ${ibmPlexMono.variable}`}>
        {/* Toast ต้อง mount ก่อน Component เสมอ — ถ้าสลับลำดับ effect ของหน้าที่ยิง showToast()
            ทันทีตอน mount (เช่น EditRedirect) อาจ dispatch เหตุการณ์ app:toast ก่อนที่ Toast จะ
            ผูก window.addEventListener ทัน (mount-order race, พบจาก Stage 4 bug log) */}
        <OverlayHistoryInstaller />
        <ThemeSyncInstaller />
        <Toast />
        <ErrorBoundary>
          <RouteListViews><Component {...pageProps} /></RouteListViews>
        </ErrorBoundary>
      </div>
    </SessionProvider>
  );
}

export default MyApp;