export type Theme = "light" | "dark" | "system";
export const THEME_KEY = "theme";

/**
 * Runs before the page paints so it never flashes the wrong colours. Kept tiny and self-contained:
 * it is inlined as text, so it can't use imports.
 */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_KEY}");var d=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d)}catch(e){}})()`;
