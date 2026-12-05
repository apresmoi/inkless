// @ts-check
// Where the console keeps its state, and where a running one is announced.
import { homedir } from "node:os";
import { join } from "node:path";

export const inklessHome = () => join(homedir(), ".inkless");
export const infoFile = () => join(inklessHome(), "console.json");
export const stateDir = () => join(inklessHome(), "console");
