# サービス実績・予定 追加修正の本番反映手順

**準備文書。承認前に本番SQL適用・本番データ更新・commit・push・deploy はしない。**  
対象は `zaiko-starter` と Supabase `qpnbgxglazsrovsgemqi` のみ。`zaiko-starter-blau` と古物ノートは触らない。

GitHub の `main` は `zaiko-starter` へ自動デプロイされる。SQL より先に push しない。

---

## 影響範囲

| SQL | 内容 | 既存データ |
|---|---|---|
| 060 | `service_records.workers_manual` を追加。既定は false | 本文は変えない |
| 061 | `schedules.schedule_changed_reason` と `visit_kind` を追加 | 既存の予定変更フラグと予定本文は変えない |
| 062 | 実績・予定の削除メタデータと `service_record_deletions` | 既存行は削除しない |
| 063 | 実績削除を1トランザクションで行う関数 | 既存行は削除しない |

アプリ側の主な変更:

- サービス実績の緑枠、編集制限、削除確認、年月選択、月間予定への移動
- 手動追加の空白登録防止
- 複数日のExcel表記はそのまま表示し、判別できる場合だけ並びとグレー表示へ使う
- 今日の配置の納品・巡回、予定変更理由

既存の予定編集画面の物理削除は、今回は変えない。管理者の復元画面も今回は作らない。

空白手動5件の非表示は、SQL 060〜063 とは別作業。承認があるまで実行しない。

---

## 実行順序

1. **公開しない**  
   利用者は現行本番のまま。

2. **最新バックアップ（適用直前）**  
   `docs/phase6-manual-backup.md` に従い `public.dump` を取る。  
   保存先は `~/Documents/zaiko-starter-backups/YYYYMMDD-HHMM-pre-060/`。リポジトリには置かない。  
   Session pooler 5432 を使う。パスワードはチャットに貼らない。

3. **本番の読み取り確認**  
   - 058 / 059 適用済み  
   - 060 / 061 / 062 / 063 未適用  
   - import / manual / records / schedules の件数  
   - 空白5件が `scripts/precheck-hide-blank-manual-records.sql` で still_blank

4. **SQL 060 → 061 → 062 → 063**  
   各ファイルをこの順で適用する。途中で失敗したら止めて報告する。独断でロールバックしない。

5. **SQL 後の読み取り確認**  
   - `workers_manual` 列がある  
   - `schedule_changed_reason` / `visit_kind` 列がある  
   - `deleted_at` 列と `service_record_deletions` がある  
   - `apply_service_record_delete` がある  
   - 既存の予定変更フラグ件数が適用前と同じ  
   - 実績本文・予定本文の件数が適用前と同じ

6. **空白5件の非表示（別承認）**  
   再確認のあと `scripts/hide-blank-manual-records-production.sql` を実行する。  
   物理削除しない。初級コース受講とサービス委員会は残す。

7. **そのあとで** commit / push / `zaiko-starter` だけ deploy。  
   `https://zaiko-starter.vercel.app` でサービス実績と予定を確認する。

---

## 戻し方

- スキーマだけ戻す場合: `063` → `062` → `061` → `060` の rollback。データ全体の復元ではない。
- データ事故時は、適用直前の `public.dump` から戻す。全体リストアは別承認。
