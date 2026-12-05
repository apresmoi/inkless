// Astro's BASE_URL may or may not end in "/"; normalize it once so every
// internal link joins cleanly at "/" or under a sub-path like "/inkless".
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export function withBase(path) {
  const clean = path.startsWith("/") ? path : `/${path}`;
  return `${BASE}${clean}`;
}
