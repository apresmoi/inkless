// @ts-check
// Where the console keeps its state, and where a running one is announced.
import { join } from "node:path";
import { inklessHome } from "../paths.js";

export { inklessHome };
export const infoFile = () => join(inklessHome(), "console.json");
export const stateDir = () => join(inklessHome(), "console");
