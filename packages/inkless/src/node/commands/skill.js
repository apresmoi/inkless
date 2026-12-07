// @ts-check
// Skill install and uninstall commands.
import { manageSkill } from "../skill.js";

export function runSkill(command, values, log) {
  const action = /** @type {"install" | "uninstall"} */ (command.split(" ")[1]);
  return manageSkill(action, { agent: values.agent, dest: values.dest, log });
}
