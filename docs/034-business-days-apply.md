# 034 営業日設定・2台機器 — SQL 適用手順

本番 URL: `https://zaiko-starter.vercel.app` のみ。  
**在庫テーブルへの書き込み・削除は行わない。** 本マイグレーションはスケジュール関連の追加のみ。

## 1. 適用前確認

Supabase Dashboard → SQL Editor で `supabase/migrations/034_precheck.sql` を実行。

期待:
- `schedules_table` が存在する
- `overrides_table_before` は NULL（未適用時）
- `has_equipment_name_2_before` は false（未適用時）
- `has_case_owner` は true（033 済み）

## 2. 本適用

`supabase/migrations/034_business_days_and_dual_equipment.sql` を全文実行。

内容（追加のみ）:
- 表 `schedule_business_day_overrides`（日付ごとの営業日／休日上書き）
- 列 `schedules.equipment_name_2` / `inspection_type_2` / `equipment2_member_ids`
- 既存予定はすべて 1 台扱い（新列は空）のまま

## 3. 適用後確認

`supabase/migrations/034_postcheck.sql` を実行。

期待:
- `overrides_table` が存在する
- `has_equipment_name_2` / `has_inspection_type_2` / `has_equipment2_member_ids` が true
- `schedule_count_unchanged_check` が適用前と同じ件数

## 4. アプリ側

コード反映後:
- スケジュール →「営業日設定」でカレンダー上書きを編集できる
- 複数日予定は営業日のみが作業日（休日は手動追加可）
- お客様先に「＋ 機器を追加」で 2 台目を登録できる
- 紙スキャン確認画面で案件担当者ハンコ（指定なし／衣笠／蔵元／深澤／塩田）を選べる

**注意:** 営業日設定を後から変えても、登録済みの予定は自動では増減しない。
