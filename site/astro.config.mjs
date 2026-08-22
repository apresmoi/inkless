// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import react from "@astrojs/react";

export default defineConfig({
  site: "https://apresmoi.github.io",
  base: "/pm290",
  devToolbar: { enabled: false },
  integrations: [
    react(),
    starlight({
      title: "pm290",
      description:
        "Talk to a PM290 / Labelnize / TYPONOS Bluetooth thermal sticker printer without the vendor app — reverse-engineered protocol, a Swift CLI, and an in-browser printer.",
      components: {
        Header: "./src/components/DocsHeader.astro",
        ThemeSelect: "./src/components/EmptyThemeSelect.astro",
        SiteTitle: "./src/components/SiteTitle.astro",
      },
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/apresmoi/pm290" },
      ],
      customCss: ["./src/styles/custom.css"],
      sidebar: [
        {
          label: "Getting Started",
          items: [
            { label: "Introduction", slug: "introduction" },
            { label: "Quickstart", slug: "quickstart" },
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
