import { Html, Head, Main, NextScript } from 'next/document';

export default function Document() {
  return (
    <Html lang="th">
      <Head>
        <meta charSet="UTF-8" />
        
        {/* ── D1b (N-2 amendment, user-confirmed 2026-12-07): flash-free theme pre-paint script.
            Scoped, user-approved exception to this file's "out of scope beyond font wiring"
            boundary — see spec-warm-redesign.md §Type/D1b, R-10, UX_SPEC §6.9. Must run before
            any stylesheet link that defines the `--T-rgb`/`--T` theme tokens (globals.css), so it
            is placed first in <Head>. Reads the same localStorage key as
            `src/shared/utils/frontend/themePreference.ts`'s `THEME_PREFERENCE_KEY` — the literal
            string below and that constant are locked in sync by `themePreference.test.ts`. This
            script owns only itself; nothing else in this file changed for D1b (AC-WR-37). D10's
            theme-color <meta> edits (if N-3 is ever confirmed) are a separate, later diff against
            this same <Head> — see R-10. ── */}
        <script
          // eslint-disable-next-line react/no-danger
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var p=localStorage.getItem('theme-preference');if(p==='light'||p==='dark'){document.documentElement.dataset.theme=p;}}catch(e){}})();`
          }}
        />

        {/* ── D10 (N-3, user-confirmed 2026-12-09): PWA chrome colours, warm theme.
            Scoped to the theme-color metas and the status-bar style only — see
            spec-warm-redesign.md §Type/D10, AC-WR-35, R-10. Diffed against D1b's
            already-merged pre-paint script above, which this block leaves untouched. ── */}
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#FBF3EC" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#221B16" />
        <link rel="icon" href="/icons/favicon-32.png" type="image/png" sizes="32x32" />
        <link rel="shortcut icon" href="/icons/favicon-32.png" />
        {/* PWA */}
        <link rel="manifest" href="/manifest.json" />
        <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />

        {/* iPhone specific optimization */}
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="FinanceTrack" />
        
        {/* Prevent zoom on input focus for iOS */}
        <style>{`
          input[type="text"],
          input[type="number"],
          input[type="email"],
          input[type="password"],
          textarea,
          select {
            font-size: 16px;
          }
        `}</style>
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}