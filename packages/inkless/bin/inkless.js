#!/usr/bin/env node
import { main } from "../src/node/cli.js";

main(process.argv.slice(2)).catch((error) => {
  console.error(`inkless: ${error.message}`);
  if (error.usage) console.error("run inkless help for usage");
  process.exitCode = 1;
});
