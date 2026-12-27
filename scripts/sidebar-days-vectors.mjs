import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../public/sidebar-boot.js", import.meta.url), "utf8");
const start = source.indexOf("var tiles =", source.indexOf("function injectSidebarPages"));
const end = source.indexOf("widgets.innerHTML", start);
assert.ok(start > 0 && end > start);
function labels(now) {
  class Clock extends Date { static now() { return Date.parse(now); } }
  const html = vm.runInNewContext(source.slice(start, end) + "\ntiles", { largeId: "activity", Date: Clock });
  return Array.from(html.matchAll(/class="widget-activity-day">([^<]+)/g), match => match[1]);
}
assert.deepEqual(labels("2026-12-27T15:59:59Z"), ["周一","周二","周三","周四","周五","周六","今日"]);
assert.deepEqual(labels("2026-12-27T16:00:00Z"), ["周二","周三","周四","周五","周六","周日","今日"]);
console.log("2 passed");
