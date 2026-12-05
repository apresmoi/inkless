# inkless.sh

The website: landing page, the console's three tools (`/label/`, `/image/`, `/blueprint/`),
the formats gallery (`/formats/`) and the docs. Astro with Starlight for the docs and React
islands for the console.

```sh
npm run dev            # http://localhost:4321
npm test               # Vitest
npm run check          # types and content
npm run build          # dist/
npm run check:pages    # every link and asset in dist/ resolves
```

Run these from `site/` after `npm install` at the repository root (npm workspaces).

It deploys to GitHub Pages at https://inkless.sh from `.github/workflows/website.yml` on
every push to `main` that touches the site, the console or the engine. The domain comes
from `public/CNAME`; `SITE_BASE` and `SITE_ORIGIN` (read in `site.config.mjs`) can move it
under a sub-path for previews. Internal links use `withBase`.

Amazon links carry the Associates tag from `src/lib/amazon.js`, and every page that shows one
includes the disclosure.
