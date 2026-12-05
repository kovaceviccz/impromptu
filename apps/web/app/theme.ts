export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "impromptu.theme";

/**
 * Applies the saved theme, or the device's color preference when nothing is
 * saved. It must stay self-contained: it is also inlined into the document
 * head so a saved dark choice never flashes light before the app loads.
 */
export function applyInitialTheme() {
  try {
    const saved = localStorage.getItem("impromptu.theme");
    const dark = saved
      ? saved === "dark"
      : window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", dark);
  } catch {
    // Without storage or media queries the page keeps its light default.
  }
}

export const themeInitScript = `(${applyInitialTheme.toString()})();`;

export function currentTheme(): Theme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function setTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be unavailable in private modes; the theme still applies.
  }
}
