/**
 * 読み取り専用スモーク（現行ブラウザ相当のローカル検証用）
 *
 * - GET のみ（ログイン送信・解錠・管理操作・DB書込なし）
 * - CSS Edge83 互換チェックを内包（verify-edge83-css と同系統）
 * - 任意: PLAYWRIGHT_CHROMIUM=/path/to/Chromium があれば描画スモーク
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:3020 node scripts/verify-readonly-smoke.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const BASE = (process.env.BASE_URL || "http://127.0.0.1:3020").replace(/\/$/, "");
const results = [];

function ok(name, pass, detail = "") {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

async function get(pathname) {
  const url = `${BASE}${pathname}`;
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      headers: { Accept: "text/html,application/json,*/*" },
    });
    const text = await res.text().catch(() => "");
    return { url, status: res.status, headers: res.headers, text, location: res.headers.get("location") };
  } catch (e) {
    return { url, status: 0, text: "", error: String(e) };
  }
}

function collectCssFiles(root) {
  const out = [];
  if (!fs.existsSync(root)) return out;
  for (const entr of fs.readdirSync(root, { withFileTypes: true })) {
    const p = path.join(root, entr.name);
    if (entr.isDirectory()) out.push(...collectCssFiles(p));
    else if (entr.name.endsWith(".css")) out.push(p);
  }
  return out;
}

function checkBuiltCss() {
  const files = collectCssFiles(path.join(process.cwd(), ".next", "static", "css"));
  if (files.length === 0) {
    ok("built CSS present", false, "run next build first");
    return;
  }
  for (const file of files) {
    const css = fs.readFileSync(file, "utf8");
    ok(`${path.basename(file)} no @layer utilities/theme`, !/@layer\s+(utilities|theme|properties)\b/.test(css));
    ok(`${path.basename(file)} no @property`, !/@property\b/.test(css));
    ok(`${path.basename(file)} no oklch()`, !/oklch\(/.test(css));
    ok(
      `${path.basename(file)} has .flex`,
      /\.flex\s*\{[^}]*display:\s*flex/.test(css) || /\.flex\{display:flex\}/.test(css)
    );
    ok(
      `${path.basename(file)} no-flex-gap fallbacks`,
      /html\.no-flex-gap/.test(css)
    );
  }
}

async function checkHttpRoutes() {
  // 読み取り専用: 公開/入口ページと保護ページの生存確認のみ
  const expectOk = ["/login", "/"];
  for (const p of expectOk) {
    const r = await get(p);
    ok(`GET ${p} reachable (<500)`, r.status > 0 && r.status < 500, `status=${r.status}`);
  }

  const soft = [
    "/schedule",
    "/admin/devices",
    "/admin/login",
    "/menu",
    "/inventory",
    "/master",
    "/barcode",
  ];
  for (const p of soft) {
    const r = await get(p);
    // 200 / 302 / 303 / 307 / 401 / 403 / 404 は可。5xx と接続失敗のみ NG
    const pass = r.status > 0 && r.status < 500;
    ok(`GET ${p} no 5xx`, pass, `status=${r.status}${r.location ? " loc=" + r.location : ""}`);
  }

  const login = await get("/login");
  ok("login HTML non-empty", login.status === 200 && login.text.length > 500, `bytes=${login.text.length}`);
  ok("login references next/static", /_next\/static/.test(login.text));

  const cssPath = (login.text.match(/\/_next\/static\/css\/[^"']+\.css/) || [])[0];
  if (cssPath) {
    const css = await get(cssPath);
    ok("served CSS 200", css.status === 200, `status=${css.status}`);
    ok("served CSS no @layer", !/@layer\b/.test(css.text));
    ok("served CSS no oklch", !/oklch\(/.test(css.text));
    ok("served CSS no @property", !/@property\b/.test(css.text));
  } else {
    ok("login CSS link found", false);
  }
}

async function checkChromiumRender() {
  const chrome =
    process.env.PLAYWRIGHT_CHROMIUM ||
    process.env.CHROMIUM_PATH ||
    "";
  if (!chrome || !fs.existsSync(chrome)) {
    console.log("SKIP  chromium render (set PLAYWRIGHT_CHROMIUM to enable)");
    return;
  }

  let playwrightMod;
  try {
    playwrightMod = await import("playwright-core");
  } catch {
    try {
      playwrightMod = await import(
        pathToFileURL("/tmp/pw-ro/node_modules/playwright-core/index.js").href
      );
    } catch {
      console.log("SKIP  chromium render (playwright-core not available)");
      return;
    }
  }
  const chromiumLauncher =
    playwrightMod.chromium ||
    playwrightMod.default?.chromium ||
    null;
  if (!chromiumLauncher?.launch) {
    console.log("SKIP  chromium render (chromium launcher missing)");
    return;
  }

  const outDir = path.join("/tmp", "ro-shots");
  fs.mkdirSync(outDir, { recursive: true });

  let browser;
  try {
    browser = await chromiumLauncher.launch({
      executablePath: chrome,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  } catch (e) {
    const requireChrome = process.env.REQUIRE_CHROMIUM === "1";
    if (requireChrome) {
      ok("chromium launch", false, String(e).split("\n")[0]);
    } else {
      console.log(
        `SKIP  chromium launch (broken/missing runtime). Set REQUIRE_CHROMIUM=1 to fail. detail=${String(e).split("\n")[0]}`
      );
    }
    return;
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const res = await page.goto(`${BASE}/login`, { waitUntil: "networkidle", timeout: 30000 });
    ok("chromium login status 200", res && res.status() === 200, `status=${res?.status()}`);
    await page.screenshot({ path: path.join(outDir, "login.png"), fullPage: true });

    const flexDisplay = await page.evaluate(() => {
      const el = document.createElement("div");
      el.className = "flex";
      document.body.appendChild(el);
      const d = getComputedStyle(el).display;
      el.remove();
      return d;
    });
    ok("chromium .flex => flex", flexDisplay === "flex", flexDisplay);

    const cssProbe = await page.evaluate(async () => {
      const hrefs = [...document.querySelectorAll('link[rel="stylesheet"]')]
        .map((l) => l.href)
        .filter((h) => h.includes("/_next/static/css/"));
      let joined = "";
      for (const h of hrefs.slice(0, 3)) {
        joined += await fetch(h).then((r) => r.text());
      }
      return {
        sheets: hrefs.length,
        layer: (joined.match(/@layer/g) || []).length,
        oklch: (joined.match(/oklch/g) || []).length,
        property: (joined.match(/@property/g) || []).length,
      };
    });
    ok("chromium loaded CSS sheets", cssProbe.sheets > 0, JSON.stringify(cssProbe));
    ok("chromium CSS no @layer", cssProbe.layer === 0);
    ok("chromium CSS no oklch", cssProbe.oklch === 0);
    ok("chromium CSS no @property", cssProbe.property === 0);

    // 保護ルート: 書込せず遷移のみ
    for (const p of ["/schedule", "/admin/devices", "/menu"]) {
      const r = await page.goto(`${BASE}${p}`, {
        waitUntil: "domcontentloaded",
        timeout: 20000,
      });
      ok(
        `chromium ${p} no 5xx`,
        (r?.status() ?? 0) < 500,
        `status=${r?.status()} url=${page.url()}`
      );
      const shot = p.replace(/\//g, "_") || "_root";
      await page.screenshot({ path: path.join(outDir, `${shot}.png`), fullPage: true });
    }
  } catch (e) {
    ok("chromium render flow", false, String(e).split("\n")[0]);
  } finally {
    await browser.close().catch(() => {});
  }
}

function checkEdge83Script() {
  const r = spawnSync(process.execPath, ["scripts/verify-edge83-css.mjs"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  ok("verify:edge83-css exit 0", r.status === 0, (r.stdout || r.stderr || "").trim().split("\n").slice(-3).join(" | "));
}

console.log(`readonly smoke BASE_URL=${BASE}`);
console.log("mode=GET-only (no unlock / no admin mutations / no credential submit)");
checkBuiltCss();
checkEdge83Script();
await checkHttpRoutes();
await checkChromiumRender();

const failed = results.filter((x) => !x.pass);
console.log("\n=== summary ===");
console.log(`total=${results.length} pass=${results.length - failed.length} fail=${failed.length}`);
fs.writeFileSync(
  "/tmp/readonly-smoke-results.json",
  JSON.stringify({ base: BASE, results, failed }, null, 2)
);
process.exit(failed.length ? 1 : 0);
