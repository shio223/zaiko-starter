-- ============================================================
-- 021 のロールバック: 紙スキャンの保存先を取り除く
--
-- 注意:
--   ・paper_scans テーブルのデータ（読み取り履歴）は削除されます。
--   ・Storage のバケット paper-scans と中の画像は、SQL からは削除できません
--     （Supabase が直接削除を禁止しています）。不要なら Dashboard の Storage から
--     バケットを空にして削除してください。
--   ・既存の予定（schedules）には影響しません。
-- ============================================================

BEGIN;

DROP POLICY IF EXISTS paper_scans_objects_select ON storage.objects;
DROP POLICY IF EXISTS paper_scans_objects_insert ON storage.objects;
DROP POLICY IF EXISTS paper_scans_objects_update ON storage.objects;
DROP POLICY IF EXISTS paper_scans_objects_delete ON storage.objects;

DROP TABLE IF EXISTS public.paper_scans;

COMMIT;
