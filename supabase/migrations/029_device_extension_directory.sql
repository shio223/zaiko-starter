-- ============================================================
-- 029: 内線番号マスタ + 端末登録時の表示名
--
-- 目的:
--   個人端末登録で内線番号から氏名を確定し、registered_devices に保存する。
--   共通登録コード運用（サーバー env）と併用する。既存端末行は変更しない。
--
-- 前提: 025 適用済み
-- 戻す場合: supabase/rollback/029_rollback.sql
-- ============================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.registered_devices') IS NULL THEN
    RAISE EXCEPTION '025（registered_devices）が未適用です。';
  END IF;
END $$;

ALTER TABLE public.registered_devices
  ADD COLUMN IF NOT EXISTS registered_display_name TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN public.registered_devices.registered_display_name IS
  '個人端末の登録時氏名（内線マスタまたは55の手入力）。既存行は空のまま。';

CREATE TABLE IF NOT EXISTS public.device_extension_directory (
  extension TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('fixed', 'free_name')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT device_extension_directory_display_name_not_blank
    CHECK (btrim(display_name) <> '')
);

COMMENT ON TABLE public.device_extension_directory IS
  '端末登録用の内線番号マスタ。fixed=氏名固定 / free_name=手入力（55）。';

CREATE INDEX IF NOT EXISTS device_extension_directory_active_sort_idx
  ON public.device_extension_directory (is_active, sort_order, extension);

ALTER TABLE public.device_extension_directory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_extension_directory FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.device_extension_directory FROM PUBLIC;
REVOKE ALL ON TABLE public.device_extension_directory FROM anon, authenticated;
GRANT ALL ON TABLE public.device_extension_directory TO service_role;

-- 初期データ（同 extension があれば表示名などを更新しない＝既存運用を壊さない）
INSERT INTO public.device_extension_directory (extension, display_name, kind, is_active, sort_order)
VALUES
  ('10', '藏元', 'fixed', true, 10),
  ('11', '寛子', 'fixed', true, 11),
  ('12', '衣笠', 'fixed', true, 12),
  ('13', '社長', 'fixed', true, 13),
  ('14', '杏菜', 'fixed', true, 14),
  ('15', '子機', 'fixed', true, 15),
  ('20', '社長', 'fixed', true, 20),
  ('21', '健吾', 'fixed', true, 21),
  ('22', '山田', 'fixed', true, 22),
  ('23', '松浦', 'fixed', true, 23),
  ('24', '内海', 'fixed', true, 24),
  ('25', '紘平', 'fixed', true, 25),
  ('26', 'バオ', 'fixed', true, 26),
  ('27', '未貴', 'fixed', true, 27),
  ('55', '未割当（手入力）', 'free_name', true, 55)
ON CONFLICT (extension) DO NOTHING;

COMMIT;

NOTIFY pgrst, 'reload schema';
