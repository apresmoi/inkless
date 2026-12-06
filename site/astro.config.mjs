// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import react from "@astrojs/react";
import { origin, base } from "./site.config.mjs";
import { description, fontsHref, github } from "./src/lib/meta.js";

export default defineConfig({
  site: origin,
  base,
  devToolbar: { enabled: false },
  integrations: [
    react(),
    starlight({
      title: "inkless",
      description,
      head: [
        { tag: "link", attrs: { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: true } },
        { tag: "link", attrs: { rel: "stylesheet", href: fontsHref } },
        { tag: "meta", attrs: { property: "og:image", content: new URL(`${base.replace(/\/$/, "")}/og.png`, origin).href } },
      ],
      components: {
        Header: "./src/components/DocsHeader.astro",
        SiteTitle: "./src/components/SiteTitle.astro",
        ThemeProvider: "./src/components/DarkTheme.astro",
        ThemeSelect: "./src/components/EmptyThemeSelect.astro",
        MobileMenuFooter: "./src/components/MobileMenuFooter.astro",
      },
      expressiveCode: {
        themes: ["github-dark"],
        styleOverrides: {
          borderRadius: "10px",
          borderColor: "#26282d",
          codeFontFamily: "'IBM Plex Mono', ui-monospace, monospace",
          codeBackground: "#0e0f11",
          frames: { shadowColor: "transparent", editorActiveTabIndicatorTopColor: "#34b27f", terminalTitlebarBackground: "#111214", terminalTitlebarBorderBottomColor: "#26282d" },
        },
      },
      social: [{ icon: "github", label: "GitHub", href: github }],
      customCss: ["./src/styles/tokens.css", "./src/styles/docs.css"],
      sidebar: [
        {
          label: "Start here",
          items: [
            { label: "Introduction", slug: "introduction" },
            { label: "Quickstart", slug: "quickstart" },
            { label: "Supported printers", slug: "printers" },
          ],
        },
        {
          label: "Tools",
          items: [
            { label: "Label designer", slug: "tools/label-designer" },
            { label: "Label formats", slug: "tools/formats" },
            { label: "Image studio", slug: "tools/image-studio" },
            { label: "Blueprints for 3D pens", slug: "tools/blueprints" },
            { label: "Console and agents", slug: "tools/console" },
          ],
        },
        {
          label: "Reference",
          items: [
            { label: "CLI", slug: "reference/cli" },
            { label: "Design file format", slug: "reference/design-format" },
            { label: "Add a printer", slug: "reference/add-a-printer" },
          ],
        },
        {
          label: "Protocol",
          items: [
            { label: "The TSPL job", slug: "protocol/tspl-job" },
            { label: "Transports", slug: "protocol/transports" },
          ],
        },
      ],
    }),
  ],
});
