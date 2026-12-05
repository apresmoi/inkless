// Where the site is published: https://inkless.sh at the root. SITE_BASE and
// SITE_ORIGIN override it (for example a preview under a sub-path). Astro,
// withBase and the check scripts all read it here.
export const origin = process.env.SITE_ORIGIN ?? "https://inkless.sh";
export const base = process.env.SITE_BASE ?? "/";
