#!/usr/bin/env node
// 日期版本算号。纯函数，不打 tag、不读生产。
//   node scripts/release-version-vectors.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { computeNextVersion, datePartsFromReleaseDate, singaporeDateParts } from "./release-version.mjs";

const today = { yy: "27", mm: "01", dd: "01" };
const next = (tags, date = today) => computeNextVersion(date, tags);

assert.equal(next([]), "27.01.01.1", "no tags start at .1");
assert.equal(next(undefined), "27.01.01.1");
assert.equal(next(["v27.01.01.1", "v27.01.01.3"]), "27.01.01.4", "max x plus one, gap is fine");
assert.equal(next(["v27.01.01.10"]), "27.01.01.11", "x is not zero-padded");
assert.equal(
  next(["v27.01.01.9", "v27.01.01.10"]),
  "27.01.01.11",
  "numeric max, not string sort",
);
assert.equal(
  next([
    "v27.01.02.9",
    "v26.12.31.8",
    "v27.01.01",
    "v27.01.01.",
    "v27.01.01.01",
    "v27.01.01.0",
    "v27.01.01.1-rc1",
    "v27.1.01.8",
    "release-27.01.01.6",
    "v27.01.01.2extra",
    "v27.01.01.2",
  ]),
  "27.01.01.3",
  "other days and malformed tags are ignored",
);
assert.equal(computeNextVersion({ yy: 27, mm: 1, dd: 1 }, []), "27.01.01.1", "month and day are padded");
assert.equal(
  computeNextVersion({ yy: "27", mm: "1", dd: "9" }, ["v27.01.09.9", "v27.01.09.10"]),
  "27.01.09.11",
);
assert.throws(() => computeNextVersion({ yy: "27", mm: "13", dd: "01" }, []), /month/);
assert.throws(() => datePartsFromReleaseDate("2027-01-01"), /YY\.MM\.DD/);
assert.deepEqual(datePartsFromReleaseDate("27.01.01"), today);

// 16:30Z is 00:30 the next calendar day in Singapore. 15:59Z is still the previous day.
assert.deepEqual(singaporeDateParts(new Date("2026-12-31T16:30:00.000Z")), { yy: "27", mm: "01", dd: "01" });
assert.deepEqual(singaporeDateParts(new Date("2026-12-31T15:59:00.000Z")), { yy: "26", mm: "12", dd: "31" });

const repo = fileURLToPath(new URL("..", import.meta.url));
const script = fileURLToPath(new URL("./release-version.mjs", import.meta.url));
const printed = execFileSync(process.execPath, [script], {
  cwd: repo,
  env: { ...process.env, RELEASE_DATE: "27.01.01" },
  encoding: "utf8",
}).trim();
let tags = [];
try {
  tags = execFileSync("git", ["tag", "-l", "v27.01.01.*"], { cwd: repo, encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
} catch {
  tags = [];
}
assert.equal(printed, computeNextVersion(today, tags), "CLI uses the same function as the tags it read");
assert.match(printed, /^27\.01\.01\.[1-9]\d*$/);

let badStatus = 0;
try {
  execFileSync(process.execPath, [script], {
    cwd: repo,
    env: { ...process.env, RELEASE_DATE: "2027-01-01" },
    encoding: "utf8",
    stdio: "pipe",
  });
} catch (error) {
  badStatus = error.status;
}
assert.equal(badStatus, 1, "a non YY.MM.DD RELEASE_DATE fails");

console.log("release-version vectors: passed");
