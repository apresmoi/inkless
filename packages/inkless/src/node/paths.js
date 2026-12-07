// @ts-check
// Shared inkless data directory (~/.inkless, or INKLESS_HOME when set).
import { homedir } from "node:os";
import { join } from "node:path";

export const inklessHome = () => process.env.INKLESS_HOME || join(homedir(), ".inkless");
export const configPath = () => join(inklessHome(), "config.json");
