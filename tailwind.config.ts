/**
 * tailwind.config.ts
 * Colour/radius/shadow values implement "Warm App Surface" (ADR-039) — UX_SPEC-warm-redesign.md
 * §3 (tokens) and §4 (breakpoints) exactly. `globals.css`'s light `:root` / dark `@media` blocks
 * are the actual single source of truth for every colour value; this file only re-expresses the
 * same custom properties as `rgb(var(--…-rgb) / <alpha-value>)` so Tailwind's opacity modifiers
 * (`bg-accent/10`, etc.) keep working (token contract, spec Interfaces §2).
 *
 * Do not add a value here that is not in UX_SPEC §3 — "no ad-hoc values" is Goal 1 of spec.md.
 * CommonJS on purpose: this project has no "type": "module" in package.json, and the Next config
 * also uses module.exports (project convention).
 */

module.exports = {
  content: [
    './pages/**/*.{ts,tsx}',
    './src/**/*.{ts,tsx}'
  ],
  theme: {
    // ── §4 Breakpoints — exactly 3 named tiers, mobile-first (min-width). ──
    // xl/2xl deliberately removed so they cannot be reached by accident (ADR-019 rule 2).
    // Must equal src/shared/utils/frontend/breakpoints.js's BP export.
    screens: {
      sm: '640px',
      md: '768px',
      lg: '1024px'
    },
    extend: {
      // ── §3.1 Colour ──────────────────────────────────────────────────────
      // Naming mirrors the CSS custom properties in globals.css 1:1 (minus the `--` prefix and the
      // group's own utility prefix, so classes read naturally: bg-canvas, bg-surface-1, text-primary,
      // text-on-accent, bg-accent, bg-accent-muted, text-pos/neg/warn/info, border-subtle/default/
      // interactive, bg-scrim). Values are `rgb(var(--…-rgb) / <alpha-value>)` so Tailwind's own
      // opacity modifiers (`bg-accent/10`) keep working against whichever theme's `--…-rgb` value is
      // currently in scope (light `:root` or the dark `@media` override in globals.css) — no hex
      // literal lives here (AC-WR-02). `accent.muted` and `scrim` are full per-theme values (never
      // used with an alpha modifier), so they reference the non-`-rgb` custom property directly.
      colors: {
        // Surfaces (opaque — never rgba over a gradient)
        canvas: 'rgb(var(--bg-canvas-rgb) / <alpha-value>)',          // bg-canvas — page background
        sunken: 'rgb(var(--bg-sunken-rgb) / <alpha-value>)',          // bg-sunken — recessed wells (input interiors, table body, empty states)
        surface: {
          1: 'rgb(var(--surface-1-rgb) / <alpha-value>)',             // bg-surface-1 — default card / panel
          2: 'rgb(var(--surface-2-rgb) / <alpha-value>)',             // bg-surface-2 — raised (hover, nested card, sticky bar)
          3: 'rgb(var(--surface-3-rgb) / <alpha-value>)'              // bg-surface-3 — floating (dropdown, popover, sheet, modal, selected row)
        },
        // Text
        primary: 'rgb(var(--text-primary-rgb) / <alpha-value>)',      // text-primary — body, headings, money figures, input values
        secondary: 'rgb(var(--text-secondary-rgb) / <alpha-value>)',  // text-secondary — labels, captions, table headers, helper text
        tertiary: 'rgb(var(--text-tertiary-rgb) / <alpha-value>)',    // text-tertiary — timestamps, placeholders. Dimmest text permitted.
        'on-accent': 'rgb(var(--text-on-accent-rgb) / <alpha-value>)', // text-on-accent — text/icons on an accent-filled surface only
        // Accent (single brand accent, actionable only, ≤10% surface coverage — rule 1)
        accent: {
          DEFAULT: 'rgb(var(--accent-rgb) / <alpha-value>)',    // bg-accent / text-accent / border-accent
          muted: 'var(--accent-muted)'                          // bg-accent-muted — tint behind an active/selected row only
        },
        // Money semantics — independent of accent, so an accent-hue swap never changes what a number means
        pos: 'rgb(var(--pos-rgb) / <alpha-value>)',    // income, gain, goal met, paid
        neg: 'rgb(var(--neg-rgb) / <alpha-value>)',    // expense, overspend, overdue
        warn: 'rgb(var(--warn-rgb) / <alpha-value>)',  // due soon, threshold approaching, draft ink
        info: 'rgb(var(--info-rgb) / <alpha-value>)',  // neutral notice, derived/read-only row marker
        // Structure
        border: {
          subtle: 'rgb(var(--border-subtle-rgb) / <alpha-value>)',        // border-subtle — decorative only
          DEFAULT: 'rgb(var(--border-default-rgb) / <alpha-value>)',      // border / border-default — decorative only
          default: 'rgb(var(--border-default-rgb) / <alpha-value>)',
          interactive: 'rgb(var(--border-interactive-rgb) / <alpha-value>)' // border-interactive — mandatory on every input/select/checkbox/radio (WCAG 1.4.11)
        },
        // Overlay backdrop — the only overlay backdrop colour (no backdrop-blur, see spec D3)
        scrim: 'var(--scrim)'
      },

      // ── §3.2 Typography — fontSize. Stage-4 Foundation-pass amendment (Dashboard Graphite fix-forward
      // pass): this key didn't exist before, so every text-* utility silently fell back to Tailwind's
      // stock scale instead of §3.2's exact values — text-xl compiled to 1.25rem/20px where §3.2
      // specifies 1.375rem/22px, and text-xs computed to 12px at line-height 1.33, below §3.2's 1.4
      // floor (N6). Every <h2> on Dashboard (text-xl font-semibold) was 2px under spec, and this would
      // have silently propagated to all 12 remaining pages if not fixed here. Values mirror globals.css's
      // --text-* custom-property block 1:1 (kept there too, for any plain-CSS/CSS-Module context that
      // isn't reachable by a Tailwind utility class). Tailwind's [size, {lineHeight, letterSpacing,
      // fontWeight}] tuple format supports a raw clamp() string directly in the size slot, so text-2xl/
      // text-3xl's fluid sizes are expressed here too — no "can't express clamp() cleanly" limitation.
      // letterSpacing -0.01em only at >= text-xl, per §3.2 ("no positive tracking on Thai; 0 below xl").
      fontSize: {
        xs: ['0.75rem', { lineHeight: '1.5', fontWeight: '500' }],
        sm: ['0.875rem', { lineHeight: '1.55', fontWeight: '400' }],
        base: ['1rem', { lineHeight: '1.6', fontWeight: '400' }],
        lg: ['1.125rem', { lineHeight: '1.5', fontWeight: '500' }],
        xl: ['1.375rem', { lineHeight: '1.4', fontWeight: '600', letterSpacing: '-0.01em' }],
        '2xl': ['clamp(1.625rem, 1.4rem + 1.1vw, 2rem)', { lineHeight: '1.3', fontWeight: '600', letterSpacing: '-0.01em' }],
        '3xl': ['clamp(2rem, 1.6rem + 2vw, 2.75rem)', { lineHeight: '1.2', fontWeight: '700', letterSpacing: '-0.01em' }]
      },

      // ── §3.2 Typography — family. var(--font-sans)/var(--font-numeric) resolve to next/font's
      // self-hosted family inside the app shell (set on pages/_app.js's root wrapper); the literal
      // names after it are the same fallback chain globals.css's :root token block defines, for any
      // element outside that scope. ──
      fontFamily: {
        sans: [
          'var(--font-sans)',
          'Noto Sans Thai',
          'IBM Plex Sans Thai',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'sans-serif'
        ],
        // var(--font-sans) inserted right after the mono face so `฿` (U+0E3F, absent from IBM Plex
        // Mono) falls through to Noto Sans Thai, not an arbitrary system face (UX_SPEC §3.2, E3).
        numeric: [
          'var(--font-numeric)',
          'var(--font-sans)',
          'IBM Plex Mono',
          'ui-monospace',
          'SF Mono',
          'Menlo',
          'monospace'
        ]
      },

      // ── §3.3 Spacing — 4px base, 8 deliberately non-linear steps. Named `space-N` (not the bare
      // numeral) so these never silently collide with Tailwind's own default numeric spacing scale
      // (whose steps diverge from step 5 onward — default 5=20px vs this system's space-5=24px). This
      // keeps `p-4`/`gap-2`/etc. meaning what Tailwind normally means while making the token scale
      // reachable, unambiguous and grep-able as `p-space-4`, `gap-space-2`, etc. ──
      spacing: {
        'space-1': '4px',
        'space-2': '8px',
        'space-3': '12px',
        'space-4': '16px',
        'space-5': '24px',
        'space-6': '32px',
        'space-7': '48px',
        'space-8': '64px'
      },

      // ── §3.4 Radius — xs/sm/md/lg/full only, softer "Warm" scale. Overrides Tailwind's stock
      // sm/md/lg/full so the standard `rounded-*` vocabulary resolves to this system instead of
      // Tailwind's defaults. `xl`/`2xl`/`3xl` are deliberately left undeclared here rather than
      // overridden — UX_SPEC §3.4 states "24px is retired" (Tailwind's stock `rounded-3xl` = 24px),
      // so those keys should not be used on any redesigned surface; this is a per-page code-review
      // check (mirrors AC-14/AC-15's own manual grep pattern), not a value this config silently
      // redefines to something else.
      borderRadius: {
        xs: '6px',
        sm: '10px',
        md: '16px',
        lg: '20px',
        full: '9999px'
      },

      // ── §3.5 Elevation — each shadow references the theme's own `--elev-*` custom property
      // (globals.css light `:root` / dark `@media` blocks), so light mode gets a soft warm shadow
      // and dark mode gets a neutral-black one with no edit needed here (AC-WR-07). Depth is
      // primarily the surface step in dark mode; shadow is always structure, never a coloured glow. ──
      boxShadow: {
        'elev-0': 'none',
        'elev-1': 'var(--elev-1)',
        'elev-2': 'var(--elev-2)',
        'elev-3': 'var(--elev-3)'
      },

      // ── §3.6 Motion — ease-out-quart, no overshoot/bounce (ADR-006 Decision 2, carried forward). ──
      transitionTimingFunction: {
        graphite: 'cubic-bezier(0.22, 1, 0.36, 1)'
      },
      transitionDuration: {
        fast: '120ms',
        base: '200ms',
        slow: '280ms'
      }
    }
  },
  plugins: []
};
