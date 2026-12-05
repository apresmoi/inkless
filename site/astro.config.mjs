// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import react from "@astrojs/react";

export default defineConfig({
  site: "https://apresmoi.github.io",
  base: "/inkless",
  devToolbar: { enabled: false },
  integrations: [
    react(),
    starlight({
      title: "inkless",
      description:
        "Print stickers and labels on cheap Bluetooth thermal printers without the vendor app, from your terminal, your browser or your coding agent.",
      components: {
        Header: "./src/components/DocsHeader.astro",
        ThemeSelect: "./src/components/EmptyThemeSelect.astro",
        SiteTitle: "./src/components/SiteTitle.astro",
      },
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/apresmoi/inkless" },
      ],
      customCss: ["./src/styles/custom.css"],
      sidebar: [
        {
          label: "Getting Started",
          items: [
            { label: "Introduction", slug: "introduction" },
            { label: "Quickstart", slug: "quickstart" },
            { label: "Supported printers", slug: "printers" },
            { label: "Add a printer", slug: "add-a-printer" },
          ],
        },
        {
          label: "Protocol",
          items: [
            { label: "The TSPL job", slug: "protocol/tspl-job" },
            { label: "Transports", slug: "protocol/transports" },
            { label: "The NUL scrub", slug: "protocol/nul-scrub" },
          ],
        },
        {
          label: "Reference",
          items: [
            { label: "CLI", slug: "reference/cli" },
            { label: "Agent skill", slug: "reference/skill" },
          ],
        },
      ],
    }),
  ],
});
