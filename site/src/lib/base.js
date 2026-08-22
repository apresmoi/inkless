// Astro's BASE_URL is not guaranteed to carry a trailing slash across
// versions/configs — normalize once so every internal link joins cleanly
// regardless (this repo deploys under /pm290 on GitHub Pages).
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export function withBase(path) {
  const clean = path.startsWith("/") ? path : `/${path}`;
  return `${BASE}${clean}`;
}
