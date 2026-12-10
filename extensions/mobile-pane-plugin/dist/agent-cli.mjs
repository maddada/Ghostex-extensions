#!/usr/bin/env node
// Agent CLI: node agent-cli.mjs <action> ['<json>']  → prints one JSON answer, exit 1 on error.
// Runs the actions in the caller's process, so it works whether or not the Mobile Emulators view is open.
// (`ghostex extensions message` only reaches sidebar extensions; Mobile Emulators is a view.)
import { ACTIONS, HELP } from "./agent-actions.mjs";
import { defaultDataDir } from "./android.mjs";

const DATA_DIR = defaultDataDir();
const [name = "help", raw = "{}"] = process.argv.slice(2);
try {
  if (name === "help" || !ACTIONS[name]) {
    console.log(JSON.stringify({ usage: "node agent-cli.mjs <action> '<json>'", actions: HELP, ...(name !== "help" ? { error: `unknown action ${name}` } : {}) }, null, 2));
    process.exit(name === "help" ? 0 : 1);
  }
  console.log(JSON.stringify(await ACTIONS[name](JSON.parse(raw), DATA_DIR), null, 2));
  process.exit(0);
} catch (error) {
  console.log(JSON.stringify({ error: error.message }));
  process.exit(1);
}
