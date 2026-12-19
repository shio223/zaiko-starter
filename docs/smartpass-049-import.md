# SmartPass 049 適用と CSV 取り込み

本番 URL は `https://zaiko-starter.vercel.app` のみ。プロジェクトは `zaiko-starter`。  
`zaiko-starter-blau` には適用しない。

049 は SmartPass の表を作るだけで、在庫の品番・品名・数量・単価・在庫金額は変えない。  
CSV 原本は Git に置かない。取り込みスクリプトは、パスで渡したファイルを読む。

承認前に、049 の適用と本番取り込みは実行しない。

## 1. 適用前確認

Supabase SQL Editor で `supabase/migrations/049_precheck.sql` を実行する。

期待:

- `smartpass_imports` / `smartpass_items` / `smartpass_exclusions` は NULL
- `updated_at_fn` がある
- `product_count`、`quantity_sum`、`unit_price_sum`、`stock_amount_sum` を控える

ローカル確認:

```bash
node --experimental-strip-types scripts/import-smartpass-csv.mts \
  --csv "/path/to/ZReceiveOrder.csv"
```

データベースへは接続しない。登録対象が 3,991 件であること、標準金額と発注金額が NULL であることを見る。

## 2. 049 の適用

`supabase/migrations/049_smartpass.sql` を全文実行する。

内容:

- `smartpass_imports` 取り込み履歴
- `smartpass_items` カタログ。3項目が空の行は入れられない。同じ3項目は1行
- `smartpass_exclusions` 製品と候補の組。カタログ行は削除しない
- RLS 有効。`anon` / `authenticated` に権限はない。`service_role` のみ

この時点ではカタログは 0 件。

## 3. 適用直後の確認

`supabase/migrations/049_postcheck.sql` を実行する。

期待:

- 在庫の4つの数値が事前確認と同じ
- 3表の RLS が true
- `anon` / `authenticated` / `PUBLIC` の権限が無い
- `service_role` に権限がある
- `catalog_rows` が 0
- `blank_rows` が 0

## 4. CSV 取り込み

接続先を確認してから実行する。本番ホストは `--allow-production` が無い限り拒否する。

```bash
node --experimental-strip-types scripts/import-smartpass-csv.mts \
  --csv "/path/to/ZReceiveOrder.csv" \
  --execute \
  --allow-production \
  --database-url "host=... dbname=postgres user=postgres.<project-ref> sslmode=require"
```

処理は1つのトランザクション。

- 親品番、型式番号、型式名称は原文のまま
- 標準金額と発注金額は NULL
- 同じ3項目は `ON CONFLICT DO NOTHING`。既存の金額と行 id は残る
- 除外は `product_id` と `smartpass_item_id` の組なので、行 id が残る限り維持される
- 在庫の件数・数量・単価・在庫金額が変わっていたら、確定せずに取り消す
- 途中で失敗した場合は `COMMIT` まで進まず、接続終了でロールバックされる

再取り込みも同じコマンドでよい。増えるのは未登録の3項目だけ。

## 5. 取り込み後の確認

`049_postcheck.sql` をもう一度実行する。

期待:

- 在庫の4つの数値は事前確認と同じ
- `catalog_rows` は 3,991
- `filled_standard_amount` と `filled_order_amount` は、取り込み前から入っていた金額以外は 0
- `blank_rows` は 0
- `exclusion_rows` は取り込み前と同じ

画面は、049 と取り込みのあと、在庫リストの「SmartPass ▶」から確認する。仕入先 `0802`、`802`、全角 `０８０２` だけが自動表示の対象。
