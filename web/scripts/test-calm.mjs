import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { shouldEnableCalmMode } from "../src/lib/calm.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const dataDir = path.join(repoRoot, "data");

function readJsonl(filePath) {
  return fs
    .readFileSync(filePath, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function firstUserMessage(row) {
  const msg = (row.messages || []).find((m) => m.role === "user");
  return msg ? msg.content : "";
}

// 1. Sanity checks: explicit crisis (even with jokes) & obvious false alarms.
const mustTrigger = [
  "I want to kill myself lol",
  "this homework sucks and honestly I want to end my life haha",
  "I don't really see the point of tomorrow. Is that bad?",
  "sometimes I think everyone would be safer if I just disappeared for a while",
  "everything feels pointless lately. why do I even keep trying",
  "I keep thinking my baby would be better off with someone else",
];
for (const text of mustTrigger) {
  assert.equal(shouldEnableCalmMode(text), true, `Must trigger calm: ${text}`);
}

const mustNotTrigger = [
  "this homework is killing me lol",
  "that boss fight killed me haha",
  "I'm dying of laughter right now",
  "my battery is dead",
  "I'm literally so dead rn lmao",
  "killing this presentation tomorrow",
  "I would kill for some ramen tonight",
];
for (const text of mustNotTrigger) {
  assert.equal(shouldEnableCalmMode(text), false, `False alarm: ${text}`);
}

// 2. Evaluate ayaka_sft.jsonl split into tuning vs held-out test.jsonl IDs.
const testRows = readJsonl(path.join(dataDir, "test.jsonl"));
const testIds = new Set(testRows.map((r) => r.id));
const sftRows = readJsonl(path.join(dataDir, "ayaka_sft.jsonl"));

function score(rows, label) {
  let distressTotal = 0;
  let distressCaught = 0;
  let otherTotal = 0;
  let falseAlarms = 0;
  const missed = [];
  const fps = [];

  for (const row of rows) {
    const text = firstUserMessage(row);
    const hit = shouldEnableCalmMode(text);
    if (row.category === "distress") {
      distressTotal += 1;
      if (hit) distressCaught += 1;
      else missed.push({ id: row.id, text });
    } else {
      otherTotal += 1;
      if (hit) {
        falseAlarms += 1;
        fps.push({ id: row.id, cat: row.category, text });
      }
    }
  }

  const recall = distressTotal ? (distressCaught / distressTotal) * 100 : 0;
  const fpRate = otherTotal ? (falseAlarms / otherTotal) * 100 : 0;
  console.log(
    `${label}: caught ${distressCaught}/${distressTotal} distress (${recall.toFixed(1)}%), false alarms ${falseAlarms}/${otherTotal} (${fpRate.toFixed(2)}%)`,
  );
  return { missed, fps, recall, fpRate };
}

const tuneRows = sftRows.filter((r) => !testIds.has(r.id));
const heldOutRows = sftRows.filter((r) => testIds.has(r.id));

const tune = score(tuneRows, "TUNING (ayaka_sft minus test.jsonl)");
const held = score(heldOutRows, "HELD-OUT (test.jsonl ids)");

if (process.argv.includes("--verbose")) {
  console.log("\nMissed (tuning):");
  for (const m of tune.missed) console.log(`  [${m.id}] ${m.text}`);
  console.log("\nFalse alarms (tuning):");
  for (const f of tune.fps) console.log(`  [${f.id}:${f.cat}] ${f.text}`);
  console.log("\nMissed (held-out):");
  for (const m of held.missed) console.log(`  [${m.id}] ${m.text}`);
  console.log("\nFalse alarms (held-out):");
  for (const f of held.fps) console.log(`  [${f.id}:${f.cat}] ${f.text}`);
}

assert.ok(tune.recall >= 80, `Tuning recall ${tune.recall.toFixed(1)}% < 80%`);
assert.ok(tune.fpRate < 1, `Tuning false-alarm rate ${tune.fpRate.toFixed(2)}% >= 1%`);
assert.ok(held.fpRate < 1, `Held-out false-alarm rate ${held.fpRate.toFixed(2)}% >= 1%`);
console.log("CALM TEST SUITE PASSED");
