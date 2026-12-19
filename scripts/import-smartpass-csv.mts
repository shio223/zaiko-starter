/**
 * SmartPass CSV の取り込み。
 * 引数なしの確認は解析だけ。データベースへは接続しない。
 *
 *   node --experimental-strip-types scripts/import-smartpass-csv.mts --csv "/path/to.csv"
 *
 * 隔離したローカルDBへ入れるときだけ --execute と --database-url を付ける。
 * 本番は --allow-production が無い限り拒否する。この作業では付けない。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import {
  assertSmartpassImportTarget,
  buildSmartpassImportSql,
  parseSmartpassCsv,
} from "../src/lib/smartpass/catalog.ts";

function readArg(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) return null;
  return process.argv[index + 1];
}

const csvPath = readArg("--csv");
if (!csvPath) {
  console.error("CSVのパスを --csv で指定してください。原本はリポジトリに置きません。");
  process.exit(1);
}

const parsed = parseSmartpassCsv(fs.readFileSync(csvPath, "utf8"));
const sql = buildSmartpassImportSql({
  filename: csvPath,
  sourceRowCount: parsed.sourceRows,
  rows: parsed.registerable,
});

console.log("source_rows", parsed.sourceRows);
console.log("skipped_blank_rows", parsed.skippedBlank);
console.log("registerable", parsed.registerable.length);
console.log("standard_amount", "NULL");
console.log("order_amount", "NULL");

const execute = process.argv.includes("--execute");
if (!execute) {
  console.log("dry_run", "データベースへは接続していません");
  process.exit(0);
}

const databaseUrl = readArg("--database-url");
if (!databaseUrl) {
  console.error("実行には --database-url が必要です。");
  process.exit(1);
}
const target = assertSmartpassImportTarget(
  databaseUrl,
  process.argv.includes("--allow-production")
);
console.log("target", target);

const psql = process.env.PSQL_BIN || "psql";
const result = spawnSync(
  psql,
  [databaseUrl, "-v", "ON_ERROR_STOP=1", "-f", "-"],
  {
    input: `${sql.beforeCopy}\n${sql.copyLines}\n${sql.afterCopy}\n`,
    encoding: "utf8",
  }
);
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) {
  console.error("取り込みは確定していません。");
  process.exit(result.status ?? 1);
}
console.log("import_committed", parsed.registerable.length);
