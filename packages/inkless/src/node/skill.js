// @ts-check
// Put the inkless skill where coding agents look for skills.
import { existsSync } from "node:fs";
import { cp, readFile, rm, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** The skill folder: in the repo (skills/inkless) or shipped in the package. */
const source = () =>
  [join(here, "../../../../skills/inkless"), join(here, "../../skills/inkless")].find((d) => existsSync(join(d, "SKILL.md")));

const homes = {
  claude: () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "skills"),
  codex: () => join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "skills"),
};

/**
 * @param {"install" | "uninstall"} action
 * @param {{ agent?: string, dest?: string, log?: (m: string) => void }} options
 */
export async function manageSkill(action, { agent = "all", dest, log = console.log }) {
  if (!dest && agent !== "all" && !(agent in homes)) throw new Error("--agent is claude, codex or all");
  const roots = dest ? [resolve(dest)] : (agent === "all" ? Object.keys(homes) : [agent]).map((a) => homes[a]());
  const from = source();
  if (action === "install" && !from) throw new Error("the skill folder is missing from this install");
  for (const root of roots) {
    const target = join(root, "inkless");
    if (action === "install") {
      await mkdir(root, { recursive: true });
      await rm(target, { recursive: true, force: true });
      await cp(from, target, { recursive: true });
      log(`installed the inkless skill to ${target}`);
    } else if (await readFile(join(target, "SKILL.md"), "utf8").then((t) => /^name: inkless$/m.test(t), () => false)) {
      await rm(target, { recursive: true, force: true });
      log(`removed ${target}`);
    } else {
      log(`no inkless skill at ${target}`);
    }
  }
  if (action === "install") log("start a new agent session to use it");
}
