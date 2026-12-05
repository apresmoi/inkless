#!/usr/bin/env node
// Standalone skill installer: node install.mjs [--agent claude|codex|all] [--dest DIR]
import { parseArgs } from "node:util";
import { manageSkill } from "./packages/inkless/src/node/skill.js";

const { values } = parseArgs({ options: { agent: { type: "string" }, provider: { type: "string" }, dest: { type: "string" } } });
await manageSkill("install", { agent: values.agent ?? values.provider, dest: values.dest });
