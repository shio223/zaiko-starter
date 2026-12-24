-- 本番読み取り専用。空白手動5件が、いまも追加入力なしかを確認する。
-- このSQLは更新しない。実行前に default_transaction_read_only = on を付ける。

SELECT
  id,
  source_kind,
  work_date,
  company_name,
  equipment_name,
  machine_number,
  category,
  work_content,
  work_hours,
  customer_contact,
  workers,
  report_status,
  spass_status,
  slip_number,
  notes,
  record_status,
  created_at,
  updated_at,
  (
    btrim(company_name) = ''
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
    AND btrim(notes) = ''
  ) AS still_blank
FROM public.service_records
WHERE id IN (
  '3838b7d3-f4f9-4002-b069-5f598cd20205',
  '1b8cfa74-861a-42f8-bbae-dbe90c607a16',
  '964c8143-c1a0-4add-be88-a92336fc6b93',
  '567d2c55-79bc-45c5-aa96-6697860f36f5',
  '74a805a6-e0a0-4b8a-af66-0839d37de586'
)
ORDER BY created_at, id;

-- 正当な講習・委員会は対象外。維持確認用。
SELECT id, source_kind, work_date, work_date_text, company_name, work_content, workers, record_status
FROM public.service_records
WHERE id IN (
  'fa44bd4d-1128-460c-8fef-b40ea4890bb4',
  'a4a2b307-e42a-4f20-a6d4-fc2da038700f'
)
ORDER BY id;
