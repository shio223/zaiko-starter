# サービス実績 本番反映手順（zaiko-starter）

**準備文書。承認前に本番SQL適用・本番データ更新・commit・push・deploy はしない。**  
対象は `zaiko-starter` と Supabase `qpnbgxglazsrovsgemqi` のみ。`zaiko-starter-blau` は触らない。

現行本番アプリには `/service-records` が無い（404）。新アプリを先に公開すると、空または重複した実績が見える。**データ確認が終わるまで deploy / push しない。** GitHub の `main` は `zaiko-starter` へ自動デプロイされる。

隔離DB・隔離3001の行は本番へコピーしない。Excel は Downloads の2冊から入れる。

---

## 固定ルール

- Excel 正式期間: 2025-06-01〜2026-12-23。1997件＋日付未確定9件＝2006件。9件は元の日付表記のまま残す。
- 重ね合わせ期間: 2026-11-30〜2026-12-23。
- 自動一致: 日付＋会社名の類似＋機器の類似。同じ型式だけでは別機械を結合しない。一致した予定由来の実績行だけ画面から隠す。予定と Excel 行は残す。
- 要確認: 結合しない。削除しない。Excel側と予定側の両方を残す。
- Excelのみ・予定のみ: 欠落させない。
- 通常の予定同期: 2026-12-24 以降だけ。正式期間は予定保存で実績本文を作らない・上書きしない。
- 件数と重複候補は、**適用直前の本番最新データ**で取り直す。隔離環境の 43 / 21 / 29 / 16 は参考値。本番には隔離の ISO 行が無い。

---

## 実行順序

1. **公開しない**  
   新アプリをまだ出さない。利用者は現行の予定・在庫画面のまま。

2. **最新バックアップ（適用直前）**  
   `docs/phase6-manual-backup.md` に従い、`public.dump` を取る。保存先は `~/Documents/zaiko-starter-backups/YYYYMMDD-HHMM-pre-054/`。リポジトリには置かない。

3. **本番最新の読み取り再確認**  
   ```bash
   export ZAIKO_CUTOVER_TARGET=zaiko-starter
   # URL と service role は手元の環境変数だけ。チャットに貼らない。
   node scripts/recount-production-service-records.mjs
   ```  
   Excel 1997+9、重ね合わせの自動一致・要確認・Excelのみ・予定のみを記録する。テストデータらしき行があれば中止。

4. **SQL 054 → 055 → 056 → 057**  
   ```bash
   export ZAIKO_CUTOVER_TARGET=zaiko-starter
   export ZAIKO_PRODUCTION_CUTOVER=1
   ./scripts/apply-054-057-production.sh --execute
   ```  
   旧アプリ稼働中でも予定保存できること、`machine_key` が維持されることを確認する。

5. **Excel 移行（ファイルから。隔離コピー禁止）**  
   ```bash
   node scripts/migrate-excel-service-records-production.mjs
   ZAIKO_PRODUCTION_CUTOVER=1 node scripts/migrate-excel-service-records-production.mjs --execute --confirm-zaiko-starter
   ```  
   2006件、日付あり1997、日付なし9、欠落0、項目不一致0。

6. **重ね合わせの一度限り処理**  
   通常同期は正式期間を飛ばすので、11/30〜12/23 の予定由来実績をここで作る。そのあと自動一致だけ隠す。要確認は隠さない。  
   ```bash
   node scripts/resolve-excel-overlap-production.mjs
   ZAIKO_PRODUCTION_CUTOVER=1 node scripts/resolve-excel-overlap-production.mjs --execute --confirm-zaiko-starter
   ```

7. **2026-12-24 以降の同期**  
   ```bash
   node scripts/sync-service-records-from-20261224.mjs
   ZAIKO_PRODUCTION_CUTOVER=1 node scripts/sync-service-records-from-20261224.mjs --execute --confirm-zaiko-starter
   ```

8. **公開前の再集計**  
   `recount-production-service-records.mjs` を再実行する。  
   - import 2006 / 日付なし 9  
   - 要確認は両側が active  
   - 自動一致の予定側だけ hidden  
   - Excelのみ・予定のみが残っている  

9. **そのあとで** `zaiko-starter` だけ deploy。  
   `https://zaiko-starter.vercel.app` でサービス実績・過去月表示・予定保存を確認してから利用開始。

---

## 不完全な実績を見せない

| 時点 | 利用者が見るもの |
|---|---|
| 手順1〜8 | 現行本番。サービス実績画面は無い |
| 手順8の件数不一致 | deploy しない |
| 手順9以降 | 確認済みの実績だけ公開 |

途中で新アプリを出すと、取込前の空一覧、または自動一致前の二重表示になる。

---

## 復旧

全体 dump の安易な戻しはしない。移行後の職員編集を消すため。

| 失敗箇所 | 戻し方 |
|---|---|
| SQL 適用直後、新アプリ未公開、予定本文に問題なし | 必要なら rollback 057→056→055→054。予定・在庫は消さない |
| Excel 移行の途中 | 当該 `import_batch_id` の import 行だけ退避して削除。予定は触らない |
| 自動一致の隠し過ぎ | 対象 visit/emergency 行を `active` に戻す。要確認は最初から隠していない |
| 公開後に職員が実績を編集したあと | 全体 restore 禁止。該当行だけ直す |
| 旧アプリの予定保存 | 054 後も旧呼び出しは `unit_index` で `machine_key` を維持する |

`supabase/rollback/*.sql` はスキーマ戻し用。データバックアップの代わりにはしない。

---

## テストデータを持ち込まない

本番スクリプトは次で止まる。

- URL が localhost / 隔離DB
- プロジェクト ref が `qpnbgxglazsrovsgemqi` 以外
- `ZAIKO_CUTOVER_TARGET` が `zaiko-starter` 以外
- 出頭先・客先に `ISO*` / `最終確認` / `OLD-PATH` / `確認用` がある
- Excel 件数が 1997+9 ではない

隔離スクリプト `migrate-excel-service-records.mjs` と `resolve-excel-overlap-isolated.mjs` は本番URLを拒否する。
