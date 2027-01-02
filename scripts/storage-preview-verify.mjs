#!/usr/bin/env node
// 存储预览端到端验证与截图脚本（仅用合成样本文件，不碰生产数据）：
//   node scripts/storage-preview-verify.mjs [--out shots-storage-preview]
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { register } from "node:module";
import { deflateRawSync } from "node:zlib";
import { startServer, resolveCore } from "./layout-harness.mjs";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const outArg = process.argv.indexOf("--out");
const OUT = resolve(outArg >= 0 ? process.argv[outArg + 1] : join(ROOT, "shots-storage-preview"));
const corePath = resolveCore(null) || "/tmp/layout-harness/node_modules/playwright-core";
if (!existsSync(join(corePath, "index.js"))) {
  console.error("找不到 playwright-core");
  process.exit(2);
}
const loaded = await import(pathToFileURL(join(corePath, "index.js")).href);
const chromium = (loaded.default || loaded).chromium;

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    try { return await next(specifier, context); } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return await next(specifier + suffix, context); } catch {}
        }
      }
      throw error;
    }
  }`));
const { handleStorageShare } = await import("../src/storage-http.ts");

// ---- 合成 ZIP / XLSX（标准 DEFLATE，模拟 openpyxl/Excel 输出） ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const comp = deflateRawSync(raw);
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, comp);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

function xmlEsc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function makeSampleXlsx() {
  const strings = [
    "月份", "收入（元）", "支出（元）", "结余（元）", "备注",
    "2026-10", "2026-11", "2026-12", "正常入账", "设备更新", "季度结算",
    "<script>window.__xssFired=1</script>安全文本",
  ];
  const sstXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">
${strings.map((s) => `<si><t>${xmlEsc(s)}</t></si>`).join("")}
</sst>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="inlineStr"><is><t>状态</t></is></c></row>
<row r="2"><c r="A2" t="s"><v>5</v></c><c r="B2"><v>12800</v></c><c r="C2"><v>4320</v></c><c r="D2"><v>8480</v></c><c r="E2" t="s"><v>8</v></c><c r="F2" t="b"><v>1</v></c></row>
<row r="3"><c r="A3" t="s"><v>6</v></c><c r="B3"><v>15600</v></c><c r="C3"><v>6100</v></c><c r="D3"><v>9500</v></c><c r="E3" t="s"><v>9</v></c><c r="F3" t="b"><v>1</v></c></row>
<row r="4"><c r="A4" t="s"><v>7</v></c><c r="B4"><v>18900</v></c><c r="C4"><v>5200</v></c><c r="D4"><v>13700</v></c><c r="E4" t="s"><v>10</v></c><c r="F4" t="b"><v>0</v></c></row>
<row r="5"><c r="A5" t="inlineStr"><is><t>XSS 校验</t></is></c><c r="B5"><v>0</v></c><c r="C5"><v>0</v></c><c r="D5"><v>0</v></c><c r="E5" t="s"><v>11</v></c><c r="F5" t="inlineStr"><is><t>已转义</t></is></c></row>
</sheetData></worksheet>`;
  const rows2 = ['<row r="1"><c r="A1" t="inlineStr"><is><t>序号</t></is></c><c r="B1" t="inlineStr"><is><t>项目</t></is></c><c r="C1" t="inlineStr"><is><t>数值</t></is></c></row>'];
  for (let i = 2; i <= 620; i++) {
    rows2.push(`<row r="${i}"><c r="A${i}"><v>${i - 1}</v></c><c r="B${i}" t="inlineStr"><is><t>样本行-${i - 1}</t></is></c><c r="C${i}"><v>${(i - 1) * 10}</v></c></row>`);
  }
  const sheet2 = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows2.join("")}</sheetData></worksheet>`;
  const wbXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="季度汇总" sheetId="1" r:id="rId1"/><sheet name="明细数据（620行）" sheetId="2" r:id="rId2"/></sheets>
</workbook>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>
</Relationships>`;
  return buildZip([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'],
    ["xl/workbook.xml", wbXml],
    ["xl/_rels/workbook.xml.rels", relsXml],
    ["xl/sharedStrings.xml", sstXml],
    ["xl/worksheets/sheet1.xml", sheet1],
    ["xl/worksheets/sheet2.xml", sheet2],
  ]);
}

const SAMPLE_XLSX = makeSampleXlsx();
const SAMPLE_MD = `# 季度存储巡检报告

这是 **合成样本** 文档，用于校验 *Markdown* 排版与安全转义

## 检查项

- 支持 \`xlsx\` 多工作表内嵌预览
- 支持 \`pdf\` / \`md\` / \`txt\` / \`csv\` / 图片统一预览
- 大文件按行列上限截断并提示下载

| 类型 | 预览方式 | 上限 |
| --- | --- | --- |
| XLSX | 表格渲染 | 500 行 / 60 列 |
| MD | 排版或源码 | 512 KB |
| TXT | 只读文本 | 512 KB |

> 安全校验：<img src=x onerror="window.__xssFired=2"> 与 [危险链接](javascript:window.__xssFired=3)

\`\`\`
GET /api/storage/files/:id/preview
X-Content-Type-Options: nosniff
\`\`\`
`;
const SAMPLE_TXT = "OpenMos 存储空间合成文本样本\n第二行：换行正常显示\n第三行：<script>window.__xssFired=4</script>\n第四行：仅作只读文本呈现，不会执行脚本\n";
const SAMPLE_CSV = '名称,分类,大小(KB),说明\n"季度预算.xlsx",产物,12,"含,逗号字段"\n"项目说明.md",附件,4,正常\n"巡检日志.txt",收集,8,已核验\n';
const SAMPLE_HTML = "<!doctype html><html><body><script>window.__xssFired=5</script><h1>HTML 源码样本</h1></body></html>";
const SAMPLE_PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 300 144]/Parent 2 0 R>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n190\n%%EOF\n");
// 合成 SVG 示例图（无脚本，浅深色均清晰）
const SAMPLE_IMG_SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320" viewBox="0 0 640 320"><rect width="640" height="320" rx="18" fill="#18181b"/><circle cx="140" cy="160" r="64" fill="#3f3f46"/><rect x="240" y="108" width="320" height="28" rx="8" fill="#f4f4f5"/><rect x="240" y="156" width="220" height="20" rx="6" fill="#a1a1aa"/><rect x="240" y="196" width="160" height="20" rx="6" fill="#71717a"/></svg>`);

const NOW = Date.now();
const MOCK_FILES = [
  { id: "1".repeat(24), name: "季度汇总-合成样本.xlsx", category: "artifact", size: SAMPLE_XLSX.byteLength, content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", source: "upload", created_at: NOW - 1800_000, expires_at: null, shared: true, share_expires_at: NOW + 7 * 86400_000, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
  { id: "2".repeat(24), name: "巡检报告.md", category: "artifact", size: Buffer.byteLength(SAMPLE_MD), content_type: "text/markdown", source: "upload", created_at: NOW - 3600_000, expires_at: null, shared: true, share_expires_at: NOW + 5 * 86400_000, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
  { id: "3".repeat(24), name: "说明文档.txt", category: "attachment", size: Buffer.byteLength(SAMPLE_TXT), content_type: "text/plain", source: "upload", created_at: NOW - 7200_000, expires_at: null, shared: false, share_expires_at: null, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
  { id: "4".repeat(24), name: "示例文档.pdf", category: "collect", size: SAMPLE_PDF.byteLength, content_type: "application/pdf", source: "collect", created_at: NOW - 10800_000, expires_at: null, shared: false, share_expires_at: null, collect_id: "c".repeat(24), collect_title: "样本收集", uploader_name: "测试", uploader_note: "终版" },
  { id: "5".repeat(24), name: "数据导出.csv", category: "attachment", size: Buffer.byteLength(SAMPLE_CSV), content_type: "text/csv", source: "upload", created_at: NOW - 14400_000, expires_at: null, shared: false, share_expires_at: null, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
  { id: "6".repeat(24), name: "示意封面.svg", category: "artifact", size: SAMPLE_IMG_SVG.byteLength, content_type: "image/svg+xml", source: "upload", created_at: NOW - 18000_000, expires_at: null, shared: false, share_expires_at: null, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
  { id: "7".repeat(24), name: "归档包.zip", category: "attachment", size: 204800, content_type: "application/zip", source: "upload", created_at: NOW - 21600_000, expires_at: null, shared: false, share_expires_at: null, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
  { id: "8".repeat(24), name: "旧版报表.xls", category: "attachment", size: 65536, content_type: "application/vnd.ms-excel", source: "upload", created_at: NOW - 25200_000, expires_at: null, shared: false, share_expires_at: null, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
  { id: "9".repeat(24), name: "页面源码.html", category: "attachment", size: Buffer.byteLength(SAMPLE_HTML), content_type: "text/html", source: "upload", created_at: NOW - 28800_000, expires_at: null, shared: false, share_expires_at: null, collect_id: null, collect_title: null, uploader_name: null, uploader_note: null },
];

const PREVIEW_BODIES = {
  ["1".repeat(24)]: { body: SAMPLE_XLSX, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csp: "sandbox" },
  ["2".repeat(24)]: { body: SAMPLE_MD, contentType: "text/plain; charset=utf-8", csp: "sandbox" },
  ["3".repeat(24)]: { body: SAMPLE_TXT, contentType: "text/plain; charset=utf-8", csp: "sandbox" },
  ["4".repeat(24)]: { body: SAMPLE_PDF, contentType: "application/pdf", csp: "default-src 'none'; base-uri 'none'; frame-ancestors 'self'" },
  ["5".repeat(24)]: { body: SAMPLE_CSV, contentType: "text/plain; charset=utf-8", csp: "sandbox" },
  ["6".repeat(24)]: { body: SAMPLE_IMG_SVG, contentType: "image/svg+xml", csp: "sandbox" },
  ["7".repeat(24)]: { body: Buffer.from("zip"), contentType: "application/zip", attachment: true },
  ["8".repeat(24)]: { body: Buffer.from("xls"), contentType: "application/vnd.ms-excel", attachment: true },
  ["9".repeat(24)]: { body: SAMPLE_HTML, contentType: "text/plain; charset=utf-8", csp: "sandbox" },
};

const server = await startServer(0);
const base = "http://127.0.0.1:" + server.address().port;
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"],
});

let passed = 0, failed = 0;
function check(name, cond, detail = "") {
  if (cond) { passed++; console.log("ok", name, detail); }
  else { failed++; console.error("FAIL", name, detail); }
}

async function setupPage(width, theme, opts = {}) {
  const context = await browser.newContext({
    viewport: { width, height: width <= 480 ? 844 : 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

  await page.addInitScript(({ t, layout }) => {
    try {
      localStorage.setItem("openmos-theme", t);
      localStorage.setItem("openmos-storage-layout", layout);
    } catch {}
  }, { t: theme, layout: opts.layout || "list" });

  await page.route(/\/api\/storage$/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true, used_bytes: 1024 * 1024 * 42, quota_bytes: 10 * 1024 * 1024 * 1024, files: MOCK_FILES }),
    }));
  await page.route("**/api/storage/collections", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true, collections: [] }),
    }));
  await page.route("**/api/storage/files/*/preview", (route) => {
    const id = route.request().url().split("/files/")[1].split("/preview")[0];
    const item = PREVIEW_BODIES[id];
    if (!item) return route.fulfill({ status: 404, body: "not found" });
    const headers = {
      "content-type": item.contentType,
      "content-disposition": item.attachment ? "attachment; filename=file" : "inline",
      "x-content-type-options": "nosniff",
    };
    if (item.csp) headers["content-security-policy"] = item.csp;
    return route.fulfill({ status: 200, headers, body: item.body });
  });
  return { context, page, errors };
}

// 1. 列表态 1280/390 × 浅/深 + 宫格态
for (const [w, th] of [[1280, "light"], [1280, "dark"], [390, "light"], [390, "dark"]]) {
  const { context, page, errors } = await setupPage(w, th, { layout: "list" });
  await page.goto(base + "/storage", { waitUntil: "networkidle" });
  await page.waitForSelector(".storage-row");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(350);
  const info = await page.evaluate(() => {
    const pageEl = document.getElementById("page");
    const row = document.querySelector(".storage-row");
    const rect = row ? row.getBoundingClientRect() : null;
    return {
      overflow: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
      layoutLabel: document.getElementById("storage-layout")?.getAttribute("aria-label"),
      allTabIcon: document.querySelector('[data-filter="all"] use')?.getAttribute("href"),
      tabIcons: [...document.querySelectorAll(".page-tabs .page-tab use")].map((u) => u.getAttribute("href")),
      pageInMain: Boolean(pageEl && pageEl.parentElement && pageEl.parentElement.classList.contains("main")),
      rowTop: rect ? Math.round(rect.y) : -1,
      vh: window.innerHeight,
    };
  });
  check(`列表无横向溢出 ${w} ${th}`, info.overflow <= 1, "overflow=" + info.overflow);
  check(`列表在主面板视口内可见 ${w} ${th}`, info.pageInMain && info.rowTop >= 0 && info.rowTop < info.vh, `pageInMain=${info.pageInMain} rowTop=${info.rowTop} vh=${info.vh}`);
  check(`布局按钮文案清晰 ${w} ${th}`, info.layoutLabel === "切换为宫格视图", info.layoutLabel);
  check(`全部页签不与布局按钮撞图标 ${w} ${th}`, info.allTabIcon === "/icons.svg#icon-folder" && new Set(info.tabIcons).size === info.tabIcons.length, info.allTabIcon);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: join(OUT, `storage-list-${w}-${th}.png`) });
  check(`列表无运行时报错 ${w} ${th}`, errors.length === 0, errors.join(" | "));
  await context.close();
}

// 2. 宫格态切换与持久化 + 卡片空白处点击触发预览
for (const [w, th] of [[1280, "light"], [390, "dark"]]) {
  const { context, page, errors } = await setupPage(w, th, { layout: "list" });
  await page.goto(base + "/storage", { waitUntil: "networkidle" });
  await page.waitForSelector(".storage-row");
  await page.click("#storage-layout");
  await page.waitForSelector(".storage-grid");
  const label = await page.getAttribute("#storage-layout", "aria-label");
  check(`切到宫格更新文案 ${w} ${th}`, label === "切换为列表视图", label);
  const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
  check(`宫格无横向溢出 ${w} ${th}`, overflow <= 1, "overflow=" + overflow);
  await page.screenshot({ path: join(OUT, `storage-grid-${w}-${th}.png`) });

  // 点卡片空白区（row 顶部留白）应打开预览，而非无反应
  const box = await page.locator(`.storage-row[data-id="${"1".repeat(24)}"]`).boundingBox();
  await page.mouse.click(box.x + box.width - 14, box.y + 10);
  await page.waitForSelector(".file-preview-table");
  const title = await page.locator("dialog.modal .modal-title").textContent();
  check(`宫格空白处点击打开预览 ${w} ${th}`, title === "季度汇总-合成样本.xlsx", title);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  check(`宫格无运行时报错 ${w} ${th}`, errors.length === 0, errors.join(" | "));
  await context.close();
}

// 3. XLSX 多工作表预览 + 行数上限提示 + XSS 转义（1280/390 × 浅/深）
for (const [w, th] of [[1280, "light"], [1280, "dark"], [390, "light"], [390, "dark"]]) {
  const { context, page, errors } = await setupPage(w, th);
  await page.goto(base + "/storage", { waitUntil: "networkidle" });
  await page.waitForSelector(".storage-row");
  await page.locator(`.storage-row[data-id="${"1".repeat(24)}"] [data-act="preview"]`).click();
  await page.waitForSelector(".file-preview-table");
  const s1 = await page.evaluate(() => ({
    tabs: [...document.querySelectorAll(".file-preview-sheet-tab")].map((b) => b.textContent),
    text: document.querySelector(".file-preview-table")?.textContent || "",
    xss: Boolean(window.__xssFired),
    overflow: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
  }));
  check(`XLSX 多工作表 ${w} ${th}`, s1.tabs.length === 2 && s1.tabs[0] === "季度汇总", JSON.stringify(s1.tabs));
  check(`XLSX 数值与XSS转义 ${w} ${th}`, s1.text.includes("12800") && s1.text.includes("<script>window.__xssFired=1</script>") && !s1.xss);
  check(`XLSX 弹窗无整页溢出 ${w} ${th}`, s1.overflow <= 1, "overflow=" + s1.overflow);
  if (w === 1280 && th === "light" || w === 390 && th === "light") {
    await page.screenshot({ path: join(OUT, `storage-preview-xlsx-${w}-${th}.png`) });
  }
  await page.locator(".file-preview-sheet-tab").nth(1).click();
  await page.waitForTimeout(120);
  const s2 = await page.evaluate(() => {
    const notice = document.querySelector(".file-preview-notice")?.textContent || "";
    const bodyRows = document.querySelectorAll(".file-preview-table tbody tr").length;
    const rn10 = document.querySelectorAll(".file-preview-table tbody tr")[8]?.querySelector(".file-preview-rownum");
    const dlBtn = document.querySelector('dialog.modal .collect-dialog-actions a.button');
    const dlg = document.querySelector("dialog.modal");
    const dlFits = Boolean(dlBtn && dlg && dlBtn.getBoundingClientRect().bottom <= dlg.getBoundingClientRect().bottom + 1);
    const rnSingleLine = Boolean(rn10 && rn10.getBoundingClientRect().height <= 42);
    return { notice, bodyRows, dlFits, rnSingleLine };
  });
  check(`XLSX 大表行数上限与提示 ${w} ${th}`, s2.bodyRows === 499 && s2.notice.includes("500") && s2.notice.includes("620") && !s2.notice.endsWith("。"), `${s2.bodyRows} | ${s2.notice}`);
  check(`XLSX 行号不折行且下载键完整可见 ${w} ${th}`, s2.rnSingleLine && s2.dlFits, `rnSingleLine=${s2.rnSingleLine} dlFits=${s2.dlFits}`);
  if (w === 1280 && th === "dark" || w === 390 && th === "dark") {
    await page.screenshot({ path: join(OUT, `storage-preview-xlsx-${w}-${th}.png`) });
  }
  check(`XLSX 无运行时报错 ${w} ${th}`, errors.length === 0, errors.join(" | "));
  await context.close();
}

// 4. Markdown、TXT、CSV、图片、HTML源码、不支持类型、分享面板共用点击
{
  const { context, page, errors } = await setupPage(1280, "light");
  await page.goto(base + "/storage", { waitUntil: "networkidle" });
  await page.waitForSelector(".storage-row");

  // Markdown
  await page.locator(`.storage-row[data-id="${"2".repeat(24)}"] .storage-file`).click();
  await page.waitForSelector(".file-preview-md");
  const mdCheck = await page.evaluate(() => ({
    hasHeading: !!document.querySelector(".file-preview-md h1"),
    hasTable: !!document.querySelector(".file-preview-md table"),
    hasBadHref: !!document.querySelector('.file-preview-md a[href^="javascript:"]'),
    hasImg: !!document.querySelector(".file-preview-md img"),
    xss: Boolean(window.__xssFired),
  }));
  check("Markdown 排版与XSS防护", mdCheck.hasHeading && mdCheck.hasTable && !mdCheck.hasBadHref && !mdCheck.hasImg && !mdCheck.xss, JSON.stringify(mdCheck));
  await page.screenshot({ path: join(OUT, "storage-preview-md-1280-light.png") });
  await page.click('.file-preview-mode-group button:nth-child(2)');
  await page.waitForSelector('[data-preview-text]:not([hidden])');
  check("Markdown 切源码模式", (await page.locator("[data-preview-text]").textContent()).includes("# 季度存储巡检报告"));
  await page.keyboard.press("Escape");

  // TXT
  await page.locator(`.storage-row[data-id="${"3".repeat(24)}"] .storage-file`).focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector("[data-preview-text]");
  const txtCheck = await page.evaluate(() => ({
    text: document.querySelector("[data-preview-text]")?.textContent || "",
    xss: Boolean(window.__xssFired),
  }));
  check("TXT 键盘Enter打开与转义", txtCheck.text.includes("合成文本样本") && txtCheck.text.includes("<script>") && !txtCheck.xss);
  await page.screenshot({ path: join(OUT, "storage-preview-txt-1280-light.png") });
  await page.keyboard.press("Escape");

  // PDF 内嵌预览
  await page.locator(`.storage-row[data-id="${"4".repeat(24)}"] [data-act="preview"]`).click();
  await page.waitForSelector("iframe.file-preview-frame");
  await page.waitForTimeout(200);
  check("PDF 内嵌预览 iframe 渲染", await page.locator("iframe.file-preview-frame").isVisible());
  await page.screenshot({ path: join(OUT, "storage-preview-pdf-1280-light.png") });
  await page.keyboard.press("Escape");

  // CSV
  await page.locator(`.storage-row[data-id="${"5".repeat(24)}"] [data-act="preview"]`).click();
  await page.waitForSelector(".file-preview-table");
  check("CSV 表格渲染（含引号逗号）", (await page.locator(".file-preview-table").textContent()).includes("含,逗号字段"));
  await page.keyboard.press("Escape");

  // 图片
  await page.locator(`.storage-row[data-id="${"6".repeat(24)}"] [data-act="preview"]`).click();
  await page.waitForSelector(".file-preview-img");
  await page.waitForTimeout(150);
  check("图片内嵌预览", await page.locator(".file-preview-img").evaluate((img) => img.complete && img.naturalWidth > 0));
  await page.screenshot({ path: join(OUT, "storage-preview-image-1280-light.png") });
  await page.keyboard.press("Escape");

  // HTML 源码只读
  await page.locator(`.storage-row[data-id="${"9".repeat(24)}"] [data-act="preview"]`).click();
  await page.waitForSelector("[data-preview-text]");
  const htmlXss = await page.evaluate(() => ({ xss: Boolean(window.__xssFired), txt: document.querySelector("[data-preview-text]")?.textContent || "" }));
  check("HTML 源码安全只读", !htmlXss.xss && htmlXss.txt.includes("HTML 源码样本"));
  await page.keyboard.press("Escape");

  // 不支持类型（xls / zip）
  await page.locator(`.storage-row[data-id="${"8".repeat(24)}"] [data-act="preview"]`).click();
  await page.waitForSelector(".empty-state");
  const xlsMsg = await page.locator("dialog.modal").textContent();
  check("旧版 xls 明确提示下载", xlsMsg.includes("暂不支持在线预览") && xlsMsg.includes("下载文件") && !xlsMsg.includes("。"));
  await page.screenshot({ path: join(OUT, "storage-preview-unsupported-1280-light.png") });
  await page.keyboard.press("Escape");

  // 分享侧边面板复用共享层点击预览
  await page.click("#share-open-btn");
  await page.waitForSelector("[data-share-id]");
  await page.locator(`[data-share-id="${"1".repeat(24)}"] .storage-file`).click();
  await page.waitForSelector(".file-preview-table");
  check("分享面板共用预览逻辑", (await page.locator("dialog.modal .modal-title").textContent()) === "季度汇总-合成样本.xlsx");
  await page.keyboard.press("Escape");

  check("功能全流程无运行时报错", errors.length === 0, errors.join(" | "));
  await context.close();
}

// 5. 移动端 Markdown 深色截图
{
  const { context, page, errors } = await setupPage(390, "dark");
  await page.goto(base + "/storage", { waitUntil: "networkidle" });
  await page.waitForSelector(".storage-row");
  await page.locator(`.storage-row[data-id="${"2".repeat(24)}"] [data-act="preview"]`).click();
  await page.waitForSelector(".file-preview-md");
  await page.screenshot({ path: join(OUT, "storage-preview-md-390-dark.png") });
  check("移动端 MD 预览无报错", errors.length === 0, errors.join(" | "));
  await context.close();
}

// 6. 公开分享页 /s/:token 真实服务端渲染 + 内嵌预览（XLSX 1280 浅 / MD 390 深）
for (const [sampleIdx, w, th, outName] of [
  [0, 1280, "light", "share-preview-xlsx-1280-light.png"],
  [1, 390, "dark", "share-preview-md-390-dark.png"],
]) {
  const f = MOCK_FILES[sampleIdx];
  const p = PREVIEW_BODIES[f.id];
  const shareEnv = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ ...f, r2_key: "x/" + f.name }) }) }) },
    STORAGE: { get: async () => ({ body: new Response(p.body).body }) },
  };
  const shareRes = await handleStorageShare(new Request("https://mos.example/s/" + "s".repeat(32)), shareEnv, "s".repeat(32));
  const shareHtml = await shareRes.text();
  const { context, page, errors } = await setupPage(w, th);
  await page.route(/\/s\/s{32}(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("preview") === "1") {
      return route.fulfill({
        status: 200,
        headers: { "content-type": p.contentType, "content-disposition": "inline", "content-security-policy": p.csp, "x-content-type-options": "nosniff" },
        body: p.body,
      });
    }
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: shareHtml });
  });
  await page.goto(base + "/s/" + "s".repeat(32), { waitUntil: "load" });
  await page.waitForSelector(sampleIdx === 0 ? ".file-preview-table" : ".file-preview-md");
  await page.waitForTimeout(200);
  const ok = await page.evaluate(() => ({
    xss: Boolean(window.__xssFired),
    overflow: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
  }));
  check(`公开分享页内嵌预览 ${outName}`, !ok.xss && ok.overflow <= 1 && errors.length === 0, JSON.stringify({ ...ok, errors }));
  await page.screenshot({ path: join(OUT, outName) });
  await context.close();
}

await browser.close();
server.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
