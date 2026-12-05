// Where the site is published. The base path comes from SITE_BASE: "/" by
// default (dev, preview, tests, a custom domain); the GitHub Pages deploy sets
// SITE_BASE=/inkless. Astro, withBase and the check scripts all read it here.
export const origin = process.env.SITE_ORIGIN ?? "https://apresmoi.github.io";
export const base = process.env.SITE_BASE ?? "/";
