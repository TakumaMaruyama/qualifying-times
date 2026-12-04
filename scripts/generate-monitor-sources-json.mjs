import { readFileSync, writeFileSync } from "node:fs";
import { monitorSources } from "../data/monitor-sources.mjs";

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--check")) {
  console.error("Usage: node scripts/generate-monitor-sources-json.mjs [--check]");
  process.exit(1);
}

const file = new URL("../data/monitor-sources.json", import.meta.url);
const expected = JSON.stringify(monitorSources, null, 2) + "\n";
if (args[0] === "--check") {
  if (readFileSync(file, "utf8") !== expected) {
    console.error("data/monitor-sources.json is out of sync. Run node scripts/generate-monitor-sources-json.mjs.");
    process.exitCode = 1;
  }
} else {
  writeFileSync(file, expected);
}
