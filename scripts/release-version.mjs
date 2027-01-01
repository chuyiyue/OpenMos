#!/usr/bin/env node
// Next production release number: YY.MM.DD.x in Asia/Singapore.
//
// x is one past the highest git tag vYY.MM.DD.* for that calendar day.
// No matching tag means x = 1. Tags for other days, or names that are not
// exactly vYY.MM.DD.<nonzero unpadded integer>, are ignored. The date is
// taken from Intl with timeZone Asia/Singapore; the host zone is not used.
// RELEASE_DATE=YY.MM.DD overrides the date (tests and dry runs).
//
// Import computeNextVersion / singaporeDateParts. Running this file prints
// the next number on stdout and nothing else.

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const DATE_VERSION = /^(\d{2})\.(\d{2})\.(\d{2})$/;

function pad2(value, label) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,2}$/.test(text)) throw new Error(`${label} must be 1 or 2 digits`);
  return text.padStart(2, "0");
}

// dateParts: { yy, mm, dd } as numbers or strings. Month and day are padded.
// tagNames: git tag names, for example ["v27.01.01.1", "v27.01.01.3"].
export function computeNextVersion(dateParts, tagNames) {
  if (!dateParts || typeof dateParts !== "object") throw new Error("dateParts required");
  const yy = pad2(dateParts.yy, "year");
  const mm = pad2(dateParts.mm, "month");
  const dd = pad2(dateParts.dd, "day");
  const month = Number(mm);
  const day = Number(dd);
  if (month < 1 || month > 12) throw new Error("month out of range");
  if (day < 1 || day > 31) throw new Error("day out of range");
  const prefix = `v${yy}.${mm}.${dd}.`;
  let max = 0;
  const names = Array.isArray(tagNames) ? tagNames : [];
  for (const name of names) {
    if (typeof name !== "string" || !name.startsWith(prefix)) continue;
    const serial = name.slice(prefix.length);
    // x starts at 1 and is not zero-padded, so ".01" and ".0" do not count.
    if (!/^[1-9]\d*$/.test(serial)) continue;
    const value = Number(serial);
    if (value > max) max = value;
  }
  return `${yy}.${mm}.${dd}.${max + 1}`;
}

export function singaporeDateParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Singapore",
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (type) => {
    const value = parts.find((part) => part.type === type)?.value;
    if (!value) throw new Error(`missing ${type} in Singapore date`);
    return value;
  };
  return { yy: pick("year"), mm: pick("month"), dd: pick("day") };
}

export function datePartsFromReleaseDate(value) {
  if (value == null || value === "") return singaporeDateParts();
  const match = DATE_VERSION.exec(String(value).trim());
  if (!match) throw new Error("RELEASE_DATE must be YY.MM.DD");
  return { yy: match[1], mm: match[2], dd: match[3] };
}

function listVersionTags(prefix) {
  try {
    const out = execFileSync("git", ["tag", "-l", `${prefix}*`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.split("\n").map((line) => line.trim()).filter(Boolean);
  } catch {
    console.warn("WARN: git tag -l failed; treating this date as having no release tags");
    return [];
  }
}

function main() {
  const parts = datePartsFromReleaseDate(process.env.RELEASE_DATE);
  const prefix = `v${parts.yy}.${parts.mm}.${parts.dd}.`;
  const version = computeNextVersion(parts, listVersionTags(prefix));
  process.stdout.write(version + "\n");
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isDirectRun()) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
