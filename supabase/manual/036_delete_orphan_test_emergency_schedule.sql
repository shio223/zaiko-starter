-- ============================================================
-- 手動削除（036 マイグレーションには含めない）
--
-- 対象: emergency に紐付いていない孤立予定 1 件のみ
--   id = 9e791167-49ac-42fc-9464-19918089226b
--   site_name = '突発' / customer_name = 'テスト'
--
-- 承認後に SQL Editor で単独実行すること。
-- 他の schedules / emergencies は削除しない。
-- ============================================================

BEGIN;

-- 事前確認（期待: 1行・has_emergency=false）
SELECT
  s.id,
  s.schedule_date,
  s.created_at,
  s.customer_name,
  s.site_name,
  s.series_id,
  (e.id IS NOT NULL) AS has_emergency
FROM public.schedules AS s
LEFT JOIN public.schedule_emergencies AS e ON e.schedule_id = s.id
WHERE s.id = '9e791167-49ac-42fc-9464-19918089226b';

-- 安全装置: emergency が付いていたら中止
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.schedule_emergencies
    WHERE schedule_id = '9e791167-49ac-42fc-9464-19918089226b'
  ) THEN
    RAISE EXCEPTION
      'refusing delete: schedule % has an emergency row',
      '9e791167-49ac-42fc-9464-19918089226b';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.schedules
    WHERE id = '9e791167-49ac-42fc-9464-19918089226b'
      AND btrim(site_name) = '突発'
      AND btrim(customer_name) = 'テスト'
  ) THEN
    RAISE EXCEPTION
      'refusing delete: schedule % not found or identity mismatch (expected テスト/突発)',
      '9e791167-49ac-42fc-9464-19918089226b';
  END IF;
END $$;

-- 担当がいれば CASCADE で消える（現状バックアップでは 0 件）
DELETE FROM public.schedules
WHERE id = '9e791167-49ac-42fc-9464-19918089226b'
  AND btrim(site_name) = '突発'
  AND btrim(customer_name) = 'テスト'
  AND NOT EXISTS (
    SELECT 1
    FROM public.schedule_emergencies e
    WHERE e.schedule_id = '9e791167-49ac-42fc-9464-19918089226b'
  );

-- 事後確認（期待: 0）
SELECT COUNT(*) AS remaining
FROM public.schedules
WHERE id = '9e791167-49ac-42fc-9464-19918089226b';

COMMIT;
