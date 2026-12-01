/**
 * 紙スキャンの項目分け・候補生成の検証（画面・DB・ネットワーク不要）
 *
 *   node scripts/verify-ocr-parse.mjs
 *
 * src/lib/ocr の純粋な処理を一時フォルダへ変換して読み込み、期待どおりに動くかを確かめる。
 * 実際の用紙の画像・会社名は使わない（架空の文字列だけ）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "src/lib/ocr");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-verify-"));
fs.writeFileSync(path.join(outDir, "package.json"), '{"type":"commonjs"}');

for (const name of [
  "candidates",
  "correction-history",
  "model-number",
  "red-note",
  "slip-parse",
  "text-normalize",
]) {
  const source = fs.readFileSync(path.join(srcDir, `${name}.ts`), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  fs.writeFileSync(path.join(outDir, `${name}.js`), outputText);
}

const require = createRequire(import.meta.url);
const { parseWork, composeNotes } = require(path.join(outDir, "slip-parse.js"));
const { EMPTY_DICTIONARY, buildDictionary, rankCandidates, correctionCandidates } = require(
  path.join(outDir, "candidates.js")
);
const { redNoteCandidates, redNoteKind } = require(path.join(outDir, "red-note.js"));
const { resolveModel } = require(path.join(outDir, "model-number.js"));
const { buildCorrections } = require(path.join(outDir, "correction-history.js"));

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}\n     ${error.message}`);
    process.exitCode = 1;
  }
}

const part = (text) => ({ text, confidence: 0.95 });
const work = (...texts) => parseWork(texts.map(part), EMPTY_DICTIONARY, false);

// ---------------- 5. 点検周期・作業内容の分類 ----------------
for (const text of ["2年整備", "3年整備", "5年整備", "3年点検", "1年点検"]) {
  check(`「${text}」は分けずに作業内容（点検区分）になる`, () => {
    const w = work(text);
    assert.equal(w.inspection.value, text);
    assert.equal(w.cycle, "");
    assert.deepEqual(w.supplement, []);
    assert.equal(composeNotes({ cycle: w.cycle, supplement: w.supplement, extra: [] }), "");
  });
}
check("全角・空白まじりの「２年 整備」も「2年整備」", () => {
  const w = work("２年 整備");
  assert.equal(w.inspection.value, "2年整備");
  assert.equal(w.cycle, "");
});
check("「6ヶ月点検」も一続きの作業内容", () => {
  assert.equal(work("6ヶ月点検").inspection.value, "6ヶ月点検");
});
check("「2年整備(現地作業)」は作業内容＋補足（備考）", () => {
  const w = work("2年整備(現地作業)");
  assert.equal(w.inspection.value, "2年整備");
  assert.deepEqual(w.supplement, ["現地作業"]);
  assert.equal(composeNotes({ cycle: w.cycle, supplement: w.supplement, extra: [] }), "現地作業");
});
check("周期だけの「3年」は、これまでどおり点検周期（備考）", () => {
  const w = work("3年");
  assert.equal(w.cycle, "3年");
  assert.equal(w.inspection.value, "");
  assert.equal(composeNotes({ cycle: w.cycle, supplement: w.supplement, extra: [] }), "点検周期：3年");
});
check("「3年(現地作業)」は、これまでどおり周期＋補足", () => {
  const w = work("3年(現地作業)");
  assert.equal(w.cycle, "3年");
  assert.deepEqual(w.supplement, ["現地作業"]);
  assert.equal(w.inspection.value, "");
});
check("別々の行の「中間」「3年」は、これまでどおり（結合しない）", () => {
  const w = work("中間", "3年");
  assert.equal(w.inspection.value, "中間");
  assert.equal(w.cycle, "3年");
});
check("別々の行の「3年」「整備」は、これまでどおり（結合しない）", () => {
  const w = work("3年", "整備");
  assert.equal(w.cycle, "3年");
  assert.equal(w.inspection.value, "整備");
});
check("「2年後に整備」のように語が離れているものは結合しない", () => {
  const w = work("2年後に整備");
  assert.equal(w.cycle, "2年");
  assert.equal(w.inspection.value, "");
});
check("型番と「2年整備」が並んでも、型番は型番のまま", () => {
  const w = work("FS-2A", "2年整備");
  assert.equal(w.model.value, "FS-2A");
  assert.equal(w.inspection.value, "2年整備");
});
check("備考は同じ行を重ねず、他の欄の値は入れない", () => {
  const notes = composeNotes({
    cycle: "3年",
    supplement: ["現地作業", "現地作業"],
    extra: ["現地作業", "架空商事", "別の補足"],
    exclude: ["架空商事"],
  });
  assert.equal(notes, "点検周期：3年\n現地作業\n別の補足");
});

// ---------------- 6. 補正候補 ----------------
check("同じくらい似ている候補は、よく使われる方を上にする", () => {
  const pool = ["架空工業所", "架空工業社"];
  const plain = rankCandidates("架空工業", pool, { limit: 2 }).map((c) => c.value);
  const withUsage = rankCandidates("架空工業", pool, { limit: 2, usage: { 架空工業社: 12 } }).map((c) => c.value);
  assert.equal(withUsage[0], "架空工業社");
  assert.equal(plain.length, 2);
});
check("よく使われていても、文字がより近い候補を追い越さない", () => {
  const pool = ["試験機器A", "試験機器B"];
  const got = rankCandidates("試験機器A", pool, { limit: 2, usage: { 試験機器B: 500 } }).map((c) => c.value);
  assert.equal(got[0], "試験機器A");
});
check("過去の修正は、読み取り結果が完全に同じときだけ候補にする", () => {
  const dictionary = {
    ...EMPTY_DICTIONARY,
    corrections: {
      ...EMPTY_DICTIONARY.corrections,
      customers: { [require(path.join(outDir, "candidates.js")).correctionKey("小田架空", "customers")]: [{ value: "山田架空", count: 3 }] },
    },
  };
  assert.deepEqual(correctionCandidates("小田 架空", "customers", dictionary).map((c) => c.value), ["山田架空"]);
  assert.deepEqual(correctionCandidates("小田架空商事", "customers", dictionary), []);
});
check("型番：似ているだけの別型番は、過去の修正として同一視しない", () => {
  const models = ["KRT-300", "KRT-380"];
  const corrections = buildCorrections([
    { recognized: { model: { value: "KRT-3X0" } }, confirmed: { equipment: "KRT-300" } },
  ]);
  const dictionary = { ...EMPTY_DICTIONARY, models, corrections };
  // 以前直された読み間違いと完全に同じ読み取り → 直した型番が先頭の候補（値は確定せず、選んでもらう）
  const same = resolveModel({ text: "KRT-3X0", confidence: 0.6 }, [{ text: "KRT-3K0", confidence: 0.6 }], models, dictionary);
  assert.ok(same.uncertain);
  assert.equal(same.value, "");
  assert.equal(same.candidates[0].value, "KRT-300");
  // 1文字違いの別の読み取りには、その記録を使わない（似ているだけで同一視しない）
  const other = resolveModel({ text: "KRT-3Y0", confidence: 0.6 }, [{ text: "KRT-3K0", confidence: 0.6 }], models, dictionary);
  assert.ok(other.uncertain);
  assert.notEqual(other.candidates[0]?.score, 0.9);
});
check("修正の記録：読み取りと直した値が違うものだけ集計する", () => {
  const corrections = buildCorrections([
    { recognized: { requester: { value: "小田架空" }, site: { value: "同じ" } }, confirmed: { customer: "山田架空", site: "同じ" } },
    { recognized: { requester: { value: "小田架空" } }, confirmed: { customer: "山田架空" } },
    { recognized: { requester: { value: "小田架空" } }, confirmed: { customer: "山田架空" } },
    { recognized: { requester: { value: "別の" } }, confirmed: { customer: "" } },
  ]);
  const entries = Object.values(corrections.customers).flat();
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], { value: "山田架空", count: 3 });
  assert.deepEqual(corrections.sites, {});
});
check("辞書の合成：登録回数と修正の記録を合算する", async () => {
  const dictionary = await buildDictionary([
    { id: "a", load: async () => ({ customers: ["甲"], usage: { customers: { 甲: 2 } } }) },
    { id: "b", load: async () => ({ customers: ["甲", "乙"], usage: { customers: { 甲: 3, 乙: 1 } } }) },
  ]);
  assert.deepEqual(dictionary.customers, ["甲", "乙"]);
  assert.equal(dictionary.usage.customers["甲"], 5);
});

// 赤文字メモ：意味の違うものを置き換えない
const redPool = ["1日目/2日", "2日目/2日", "1日2台", "1日3台", "2日2台"];
check("赤文字：「1日2台」は「1日目/2日」などに置き換える候補を出さない", () => {
  const got = redNoteCandidates("1日2台", redPool).map((c) => c.value);
  assert.ok(!got.includes("1日目/2日"), got.join(","));
  assert.ok(!got.includes("1日3台") && !got.includes("2日2台"), got.join(","));
});
check("赤文字：正しい「1日目/2日」「2日目/2日」には候補を出さない", () => {
  assert.deepEqual(redNoteCandidates("1日目/2日", redPool), []);
  assert.deepEqual(redNoteCandidates("2日目/2日", redPool), []);
});
check("赤文字：誤読の「1日日/2日」は、数字が同じ「1日目/2日」だけを候補にする", () => {
  const got = redNoteCandidates("1日日/2日", redPool).map((c) => c.value);
  assert.ok(got.includes("1日目/2日"), got.join(","));
  assert.ok(!got.includes("2日目/2日"), got.join(","));
});
check("赤文字：種類の判定（日目／数量）", () => {
  assert.equal(redNoteKind("1日目/2日"), "day");
  assert.equal(redNoteKind("1日2台"), "count");
});

console.log(`\n${passed} 件の確認が通りました。`);
fs.rmSync(outDir, { recursive: true, force: true });
