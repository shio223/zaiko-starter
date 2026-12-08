/**
 * ビルド成果物 CSS が Edge 83 向け互換条件を満たすか検査する
 * Usage: node scripts/verify-edge83-css.mjs [.next/static/css/*.css]
 */
import fs from "node:fs";
import path from "node:path";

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

const args = process.argv.slice(2);
const files =
  args.length > 0
    ? args
    : collectCssFiles(path.join(process.cwd(), ".next", "static", "css"));

if (files.length === 0) {
  console.error("CSS files not found. Run next build first.");
  process.exit(1);
}

let failed = false;
for (const file of files) {
  const css = fs.readFileSync(file, "utf8");
  console.log("check", file, "bytes", css.length);

  const checks = [
    {
      name: "no @layer utilities/theme wrapping (tailwind v4 style)",
      ok: !/@layer\s+(utilities|theme|properties)\b/.test(css),
    },
    {
      name: "no @property rules",
      ok: !/@property\b/.test(css),
    },
    {
      name: "no oklch()",
      ok: !/oklch\(/.test(css),
    },
    {
      name: "has .flex utility",
      ok: /\.flex\s*\{[^}]*display:\s*flex/.test(css) || /\.flex\{display:flex\}/.test(css),
    },
    {
      name: "has .absolute utility",
      ok: /\.absolute\s*\{[^}]*position:\s*absolute/.test(css) || /\.absolute\{position:absolute\}/.test(css),
    },
    {
      name: "inset longhands present (not only inset:)",
      ok: !/(?:^|[{;])\s*inset\s*:/.test(css) || (/\btop\s*:/.test(css) && /\bleft\s*:/.test(css)),
    },
    {
      name: "no-flex-gap fallbacks generated",
      ok: /html\.no-flex-gap/.test(css),
    },
    {
      name: "vh fallback near dvh where dvh used",
      ok: !/\bdvh\b/.test(css) || /\b100vh\b/.test(css),
    },
  ];

  for (const c of checks) {
    const mark = c.ok ? "OK" : "FAIL";
    console.log(`  ${mark} ${c.name}`);
    if (!c.ok) failed = true;
  }

  // count remaining bare inset declarations
  const insetCount = (css.match(/(?:^|[{;])\s*inset\s*:/g) || []).length;
  console.log(`  info bare inset declarations: ${insetCount}`);
  console.log(`  info @layer count: ${(css.match(/@layer\b/g) || []).length}`);
}

if (failed) {
  console.error("verify-edge83-css: FAILED");
  process.exit(1);
}
console.log("verify-edge83-css: PASSED");
