-- 本番の空白手動5件だけを非表示にする。物理削除はしない。
-- 承認前は実行しない。実行直前に scripts/precheck-hide-blank-manual-records.sql で
-- 5件すべて still_blank = true かつ record_status = active であることを確認する。
-- 1件でも追加入力があれば中止する。
-- 確認と更新の間に入力された行は、UPDATE 条件でも除外する。
-- 初級コース受講・サービス委員会は対象外。

BEGIN;

DO $$
DECLARE
  v_ready INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_ready
  FROM public.service_records
  WHERE id IN (
    '3838b7d3-f4f9-4002-b069-5f598cd20205',
    '1b8cfa74-861a-42f8-bbae-dbe90c607a16',
    '964c8143-c1a0-4add-be88-a92336fc6b93',
    '567d2c55-79bc-45c5-aa96-6697860f36f5',
    '74a805a6-e0a0-4b8a-af66-0839d37de586'
  )
    AND source_kind = 'manual'
    AND record_status = 'active'
    AND btrim(company_name) = ''
    AND btrim(equipment_name) = ''
    AND btrim(machine_number) = ''
    AND btrim(category) = ''
    AND btrim(work_content) = ''
    AND btrim(work_hours) = ''
    AND btrim(customer_contact) = ''
    AND btrim(workers) = ''
    AND btrim(report_status) = ''
    AND btrim(spass_status) = ''
    AND btrim(slip_number) = ''
    AND btrim(notes) = '';

  IF v_ready <> 5 THEN
    RAISE EXCEPTION '空白5件の条件を満たさないため中止します。ready=%', v_ready;
  END IF;
END $$;

UPDATE public.service_records
SET record_status = 'hidden'
WHERE id IN (
  '3838b7d3-f4f9-4002-b069-5f598cd20205',
  '1b8cfa74-861a-42f8-bbae-dbe90c607a16',
  '964c8143-c1a0-4add-be88-a92336fc6b93',
  '567d2c55-79bc-45c5-aa96-6697860f36f5',
  '74a805a6-e0a0-4b8a-af66-0839d37de586'
)
  AND source_kind = 'manual'
  AND record_status = 'active'
  AND btrim(company_name) = ''
  AND btrim(equipment_name) = ''
  AND btrim(machine_number) = ''
  AND btrim(category) = ''
  AND btrim(work_content) = ''
  AND btrim(work_hours) = ''
  AND btrim(customer_contact) = ''
  AND btrim(workers) = ''
  AND btrim(report_status) = ''
  AND btrim(spass_status) = ''
  AND btrim(slip_number) = ''
  AND btrim(notes) = '';

DO $$
DECLARE
  v_hidden INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_hidden
  FROM public.service_records
  WHERE id IN (
    '3838b7d3-f4f9-4002-b069-5f598cd20205',
    '1b8cfa74-861a-42f8-bbae-dbe90c607a16',
    '964c8143-c1a0-4add-be88-a92336fc6b93',
    '567d2c55-79bc-45c5-aa96-6697860f36f5',
    '74a805a6-e0a0-4b8a-af66-0839d37de586'
  )
    AND source_kind = 'manual'
    AND record_status = 'hidden';

  IF v_hidden <> 5 THEN
    RAISE EXCEPTION '空白5件の非表示件数が一致しないため中止します。hidden=%', v_hidden;
  END IF;
END $$;

COMMIT;
