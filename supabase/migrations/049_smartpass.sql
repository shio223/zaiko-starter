-- SmartPassのカタログ、取り込み履歴、製品ごとの候補除外。
-- products の行は更新しない。品番・品名・仕入先・数量・単価・在庫金額の列も変えない。
-- このファイルは表だけを作る。カタログの行は投入しない。
-- 空の親品番・型式番号・型式名称は登録できない。同じ3項目は1行に制限する。
-- 再取り込みは既存行を消さず、同じ3項目は追加しない。除外は smartpass_item_id を残すことで維持する。
-- anon / authenticated には権限を付けない。画面は端末認証済みの BFF（service_role）だけが読む。

BEGIN;

CREATE TABLE IF NOT EXISTS public.smartpass_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_filename TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source_row_count INTEGER NOT NULL,
  unique_count INTEGER NOT NULL,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  skipped_duplicate_count INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT smartpass_imports_filename_present CHECK (btrim(source_filename) <> ''),
  CONSTRAINT smartpass_imports_counts_nonnegative CHECK (
    source_row_count >= 0
    AND unique_count >= 0
    AND inserted_count >= 0
    AND skipped_duplicate_count >= 0
  )
);

COMMENT ON TABLE public.smartpass_imports IS
  'SmartPass CSVの取り込み履歴。製品テーブルは更新しない。';

CREATE TABLE IF NOT EXISTS public.smartpass_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_part_number TEXT NOT NULL,
  model_number TEXT NOT NULL,
  model_name TEXT NOT NULL,
  standard_amount NUMERIC(14, 2),
  order_amount NUMERIC(14, 2),
  import_id UUID REFERENCES public.smartpass_imports (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT smartpass_items_fields_present CHECK (
    parent_part_number <> ''
    AND model_number <> ''
    AND model_name <> ''
    AND parent_part_number = btrim(parent_part_number)
    AND model_number = btrim(model_number)
    AND model_name = btrim(model_name)
  ),
  CONSTRAINT smartpass_items_triple_unique UNIQUE (
    parent_part_number,
    model_number,
    model_name
  )
);

COMMENT ON TABLE public.smartpass_items IS
  'SmartPassカタログ。品番は文字のまま。先頭の0、ハイフン、記号を残す。標準金額と発注金額は空で登録し、CSVの販売単価は入れない。';
COMMENT ON COLUMN public.smartpass_items.parent_part_number IS
  '親品番。在庫品番との照合は完全一致だけ。空文字では照合しない。';
COMMENT ON COLUMN public.smartpass_items.model_number IS
  '型式番号。在庫品番との照合は完全一致だけ。';
COMMENT ON COLUMN public.smartpass_items.standard_amount IS
  '標準金額。取り込み時はNULL。';
COMMENT ON COLUMN public.smartpass_items.order_amount IS
  '発注金額。取り込み時はNULL。';

CREATE INDEX IF NOT EXISTS idx_smartpass_items_parent
  ON public.smartpass_items (parent_part_number);
CREATE INDEX IF NOT EXISTS idx_smartpass_items_model
  ON public.smartpass_items (model_number);

DROP TRIGGER IF EXISTS smartpass_items_set_updated_at ON public.smartpass_items;
CREATE TRIGGER smartpass_items_set_updated_at
  BEFORE UPDATE ON public.smartpass_items
  FOR EACH ROW
  EXECUTE FUNCTION public.zaiko_web_update_updated_at_column();

CREATE TABLE IF NOT EXISTS public.smartpass_exclusions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products (id) ON DELETE CASCADE,
  smartpass_item_id UUID NOT NULL REFERENCES public.smartpass_items (id) ON DELETE RESTRICT,
  excluded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT smartpass_exclusions_pair_unique UNIQUE (product_id, smartpass_item_id)
);

COMMENT ON TABLE public.smartpass_exclusions IS
  '製品とSmartPass候補の組だけの除外。カタログ行は削除しない。他の製品の同じ候補は残る。カタログ行を消して作り直すと組が切れるため、再取り込みでは行を消さない。';

CREATE INDEX IF NOT EXISTS idx_smartpass_exclusions_product
  ON public.smartpass_exclusions (product_id);

ALTER TABLE public.smartpass_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smartpass_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smartpass_exclusions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.smartpass_imports FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.smartpass_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.smartpass_exclusions FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.smartpass_imports TO service_role;
GRANT ALL ON TABLE public.smartpass_items TO service_role;
GRANT ALL ON TABLE public.smartpass_exclusions TO service_role;

COMMIT;
