/**
 * Factory theme tokens for the HITLy settings surfaces.
 *
 * Mastra Factory 0.30.0 themes its SPA with a class on `<html>` (`.dark` / `.light`),
 * applied pre-paint from `localStorage['mastracode.theme']`, and defines its design
 * tokens as CSS custom properties: dark values on `:root`, light values on `html.light`.
 *
 * The settings surfaces (in-app sheet and standalone page) are styled with
 * `var(--token, literal)` so they read Factory's real values when running inside the
 * patched SPA, and a mirrored copy of those same values when rendered standalone.
 *
 * Source of the literals below: the built Factory 0.30.0 SPA stylesheet
 * (`<mastra-project>/.mastra/output/factory/assets/index-CNK_N0LW.css`), inspected
 * against `@mastra/factory@0.30.0`. The npm package itself ships no UI assets.
 */

/** Factory UI build these token values were read from. */
export const FACTORY_TOKEN_SOURCE_VERSION = '0.30.0';

/**
 * localStorage key Factory's ThemeProvider persists the theme under. Shared with the
 * Factory UI on purpose: opening HITLy settings should not change the admin's theme.
 */
export const FACTORY_THEME_STORAGE_KEY = 'mastracode.theme';

export type FactoryThemeMode = 'dark' | 'light';

/**
 * `var(--token, fallback)`, so the mapping between a Factory token and its mirrored
 * value stays in one place and the stylesheet reads like Factory's own.
 */
export function hitlyToken(name: string, fallback: string): string {
  const token = name.startsWith('--') ? name : `--${name}`;
  return `var(${token}, ${fallback})`;
}

const FONT_DISPLAY =
  '"Mona Sans Variable", system-ui, ui-sans-serif, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"';
const FONT_MONO =
  '"Commit Mono", ui-monospace, sfmono-regular, menlo, monaco, consolas, "Liberation Mono", "Courier New", monospace';

/**
 * Every token the settings stylesheet consumes, mirrored for both Factory themes.
 *
 * Light repeats tokens it does not override on purpose: it keeps each theme
 * self-contained, and lets a test assert that no token is dark-only.
 */
export const FACTORY_THEME_TOKENS: Record<FactoryThemeMode, Record<string, string>> = {
  dark: {
    '--background-1': 'oklch(13.82% 0 0)',
    '--background-2': 'oklch(15.91% 0 0)',
    '--background-3': 'oklch(19.13% 0 0)',
    '--background': 'var(--background-2)',
    '--foreground': 'oklch(98.51% 0 0)',
    '--card': 'var(--background-3)',
    '--popover': 'var(--background-3)',
    '--sidebar': 'var(--background-1)',
    '--muted': 'oklch(21.78% 0 0)',
    '--muted-foreground': 'oklch(65% 0 0)',
    '--placeholder': 'oklch(52.08% 0 0)',
    '--field': 'var(--card)',
    '--field-disabled': 'oklch(100% 0 0 / 4%)',
    '--field-rim': 'oklch(100% 0 0 / 5%)',
    '--field-rim-focus': 'oklch(100% 0 0 / 40%)',
    '--surface-rim': 'oklch(100% 0 0 / 5%)',
    '--border': 'oklch(100% 0 0 / 9%)',
    '--border-focus': 'oklch(100% 0 0 / 40%)',
    '--scrim': 'oklch(0% 0 0 / 75%)',
    '--success-subtle': 'oklch(23% .03 150)',
    '--success-edge': 'oklch(47% .129 150)',
    '--success-indicator': 'oklch(70% .15 150)',
    '--success-subtle-foreground': 'oklch(97% .015 150)',
    '--warning-subtle': 'oklch(23% .026 48)',
    '--warning-edge': 'oklch(50% .12 54)',
    '--warning-indicator': 'oklch(80% .163 78)',
    '--warning-subtle-foreground': 'oklch(97.5% .03 95)',
    '--destructive-subtle': 'oklch(24% .07 24)',
    '--destructive-edge': 'oklch(45% .092 24)',
    '--destructive-indicator': 'oklch(63% .22 24)',
    '--destructive-subtle-foreground': 'oklch(97% .013 24)',
    '--info-subtle': 'oklch(23% .045 260)',
    '--info-edge': 'oklch(47% .18 260)',
    '--info-indicator': 'oklch(70% .157 260)',
    '--info-subtle-foreground': 'oklch(97% .012 260)',
    '--radius-xs': '.125rem',
    '--radius-sm': '4px',
    '--radius-md': '6px',
    '--radius-lg': '10px',
    '--radius-xl': '14px',
    '--radius-card': '1.375rem',
    '--font-display': FONT_DISPLAY,
    '--font-body': 'var(--font-display)',
    '--font-mono': FONT_MONO,
    '--text-body': '.875rem',
    '--text-label': '.8125rem',
    '--text-card-title': '.8125rem',
  },
  light: {
    '--background-1': 'oklch(96.42% 0 0)',
    '--background-2': 'oklch(98.51% 0 0)',
    '--background-3': 'oklch(100% 0 0)',
    '--background': 'var(--background-2)',
    '--foreground': 'oklch(12.86% 0 0)',
    '--card': 'var(--background-3)',
    '--popover': 'var(--background-3)',
    '--sidebar': 'var(--background-1)',
    '--muted': 'oklch(94.31% 0 0)',
    '--muted-foreground': 'oklch(44.59% 0 0)',
    '--placeholder': 'oklch(54.86% 0 0)',
    '--field': 'var(--card)',
    '--field-disabled': 'oklch(20.5% 0 0 / 4%)',
    '--field-rim': 'oklch(0% 0 0 / 8%)',
    '--field-rim-focus': 'oklch(20.5% 0 0 / 50%)',
    '--surface-rim': 'oklch(0% 0 0 / 8%)',
    '--border': 'oklch(20.5% 0 0 / 9%)',
    '--border-focus': 'oklch(20.5% 0 0 / 50%)',
    '--scrim': 'oklch(20.8% 0 0 / 45%)',
    '--success-subtle': 'oklch(94% .035 150)',
    '--success-edge': 'oklch(80% .11 150)',
    '--success-indicator': 'oklch(47% .129 150)',
    '--success-subtle-foreground': 'oklch(23% .04 150)',
    '--warning-subtle': 'oklch(95% .065 92)',
    '--warning-edge': 'oklch(91% .105 88)',
    '--warning-indicator': 'oklch(80% .163 78)',
    '--warning-subtle-foreground': 'oklch(50% .12 54)',
    '--destructive-subtle': 'oklch(94% .029 24)',
    '--destructive-edge': 'oklch(80% .112 24)',
    '--destructive-indicator': 'oklch(63% .22 24)',
    '--destructive-subtle-foreground': 'oklch(24% .07 24)',
    '--info-subtle': 'oklch(94% .028 260)',
    '--info-edge': 'oklch(80% .1 260)',
    '--info-indicator': 'oklch(55% .21 260)',
    '--info-subtle-foreground': 'oklch(23% .06 260)',
    '--radius-xs': '.125rem',
    '--radius-sm': '4px',
    '--radius-md': '6px',
    '--radius-lg': '10px',
    '--radius-xl': '14px',
    '--radius-card': '1.375rem',
    '--font-display': FONT_DISPLAY,
    '--font-body': 'var(--font-display)',
    '--font-mono': FONT_MONO,
    '--text-body': '.875rem',
    '--text-label': '.8125rem',
    '--text-card-title': '.8125rem',
  },
};

/**
 * The mirrored tokens as a stylesheet.
 *
 * Wrapped in `:where()` so the block has zero specificity: inside the patched Factory
 * SPA, Factory's own `:root` / `html.light` definitions always win and our copy is inert.
 * Standalone (no Factory stylesheet in the document) the same declarations apply, so the
 * fallback page still looks like Factory.
 */
export function renderFactoryThemeFallbackCss(): string {
  const block = (selector: string, mode: FactoryThemeMode): string => {
    const tokens = FACTORY_THEME_TOKENS[mode];
    const declarations = Object.entries(tokens)
      .map(([token, value]) => `${token}:${value}`)
      .join(';');
    return `${selector}{${declarations}}`;
  };
  return [
    `/* HITLy: Factory ${FACTORY_TOKEN_SOURCE_VERSION} token fallbacks — zero-specificity, so Factory's own tokens win inside the patched SPA. */`,
    block(':where(:root)', 'dark'),
    block(':where(html.light)', 'light'),
  ].join('\n');
}

/** {@link renderFactoryThemeFallbackCss} evaluated once; the value is static. */
export const FACTORY_THEME_FALLBACK_CSS = renderFactoryThemeFallbackCss();

/**
 * Pre-paint theme bootstrap for the standalone page, equivalent to the class script the
 * Factory SPA runs in its own `<head>`: read `mastracode.theme`, resolve `system` (and a
 * missing value) with `prefers-color-scheme`, and default to dark. Runs before the body
 * so the page never flashes the wrong theme.
 */
export const FACTORY_THEME_BOOTSTRAP_SCRIPT =
  "(function () {" +
  "var root = document.documentElement;" +
  "var mode = 'dark';" +
  "try {" +
  `var stored = window.localStorage ? window.localStorage.getItem('${FACTORY_THEME_STORAGE_KEY}') : null;` +
  "if (stored === 'light' || stored === 'dark') { mode = stored; }" +
  "else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) { mode = 'light'; }" +
  "} catch (error) { mode = 'dark'; }" +
  "root.classList.remove('light');" +
  "root.classList.remove('dark');" +
  "root.classList.add(mode);" +
  "root.style.colorScheme = mode;" +
  '})();';
