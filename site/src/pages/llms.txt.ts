// /llms.txt: a map of the site for language models (llmstxt.org): what inkless
// is, where the skill is, and every docs page with its one-line summary.
import { getCollection } from "astro:content";
import { withBase } from "../lib/base.js";
import { agentDescription, github } from "../lib/meta.js";
import { tools } from "../lib/tools.js";

export async function GET({ site }: { site: URL }) {
  const url = (path: string) => new URL(withBase(path), site).href;
  const docs = (await getCollection("docs")).sort((a, b) => a.id.localeCompare(b.id));
  const lines = [
    "# inkless",
    "",
    `> ${agentDescription}`,
    "",
    "inkless is open source (MIT). Agents that can run commands use the CLI, `npx inkless`, on macOS, Windows or Linux.",
    "Chat assistants that cannot, for example on a phone, hand the user a link that opens the label in the inkless designer or the Android app.",
    "Read the skill first: it covers designs, previews, printing, phone links and which printer to buy.",
    "",
    "## Agent skill",
    "",
    `- [inkless skill](${url("/skill.md")}): how to design, preview and print labels, write phone links, cut 3D models for 3D pens, and pick a printer`,
    "",
    "## Tools",
    "",
    ...Object.entries(tools).map(([id, tool]) => `- [${tool.name}](${url(`/${id}/`)}): ${tool.description}`),
    `- [Label formats](${url("/formats/")}): ready-made labels to fill in`,
    "",
    "## Docs",
    "",
    ...docs.map((doc) => `- [${doc.data.title}](${url(`/${doc.id}/`)}): ${doc.data.description ?? ""}`.trimEnd()),
    "",
    "## Optional",
    "",
    `- [Source code](${github})`,
    "",
  ];
  return new Response(lines.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
