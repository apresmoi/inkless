// /skill.md: the inkless agent skill, the same file `npx inkless skill install`
// copies. Assistants that cannot install anything read it here.
import skill from "../../../skills/inkless/SKILL.md?raw";

export const GET = () => new Response(skill, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
