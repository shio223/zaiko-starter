-- ============================================================
-- 026: スケジュール社員マスタに不足分を追加（衣笠・蔵元・深澤・社長）
--
-- 目的:
--   スケジュールの担当者選択で、事務員・現場社員・社長を含む全社員を選べるようにする。
--   社員マスタ（schedule_members）を共通参照元とするため、不足している4名を追加する。
--   「社長」は通常の社員マスタ行として登録する（管理者権限・端末管理とは無関係）。
--
-- 前提:
--   016（schedule_members）が適用済みであること。
--
-- この migration でやること:
--   1) 「衣笠」「蔵元」「深澤」「社長」を、同名が無い場合のみ INSERT（重複防止）
--   2) 名前の一意制約を追加（今後の重複登録を DB でも防止）
--
-- この migration でやらないこと:
--   既存予定・担当者割り当ての変更、今日の配置への自動配置、
--   管理者権限の付与、端末認証まわりの変更、既存社員の削除・改名
--
-- 戻す場合: supabase/rollback/026_rollback.sql
-- 実行: 本番は運用者が手動。再実行しても結果は同じ（冪等）。
-- ============================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.schedule_members') IS NULL THEN
    RAISE EXCEPTION '016（schedule_members）が未適用です。先に 016 を適用してください。';
  END IF;
END $$;

-- 既存の同名があればスキップ。表示順は現状の最大 + 10 刻み。
WITH next_orders AS (
  SELECT COALESCE(MAX(display_order), 0) AS base
  FROM public.schedule_members
),
to_insert AS (
  SELECT *
  FROM (
    VALUES
      ('衣笠'::text, 1),
      ('蔵元'::text, 2),
      ('深澤'::text, 3),
      ('社長'::text, 4)
  ) AS v(name, ord)
)
INSERT INTO public.schedule_members (name, display_order, is_active)
SELECT
  t.name,
  n.base + (t.ord * 10),
  TRUE
FROM to_insert t
CROSS JOIN next_orders n
WHERE NOT EXISTS (
  SELECT 1
  FROM public.schedule_members existing
  WHERE existing.name = t.name
);

-- 今後の重複登録を防ぐ（既存に重複が無ければ作成できる）
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.schedule_members
    GROUP BY name
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'schedule_members に同名の重複があります。一意制約を付ける前に整理してください。';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_schedule_members_name
  ON public.schedule_members (name);

COMMIT;
