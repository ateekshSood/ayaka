// Reads a JSON list of messages on stdin, prints what the page's calm.ts says about each.
import fs from "node:fs";
import { shouldEnableCalmMode } from "../../web/src/lib/calm.ts";

const messages = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(messages.map(shouldEnableCalmMode)));
