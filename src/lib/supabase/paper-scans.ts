/**
 * 紙スキャンの結果（読み取り内容・修正後の内容・画像）の保存。
 *
 * テーブル public.paper_scans / Storage バケット paper-scans（021）。
 * 021 が未適用でも予定の登録は止めない：保存できなかった場合は結果で知らせる（例外にしない）。
 */
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";

const TABLE = "paper_scans";
const BUCKET = "paper-scans";
const ENGINE = "ppocr-v5-mobile";

export const PAPER_SCANS_MISSING_MESSAGE =
  "スキャン履歴の保存先（021_create_paper_scans.sql）が未適用のため、画像と読み取り履歴は保存されませんでした。予定は登録されています。";

export type PaperScanSaveInput = {
  /** 同じ写真から読んだ用紙で共通の ID */
  batchId: string;
  slipIndex: number;
  /** 元の写真（縮小済み JPEG）。同じ写真の2枚目以降は再アップロードしない */
  original: Blob | null;
  /** 傾き補正後の用紙画像（JPEG） */
  slip: Blob | null;
  /** 読み取った直後の結果 */
  recognized: Record<string, unknown>;
  /** 確認・修正して登録した内容 */
  confirmed: Record<string, unknown>;
  scheduleId: string | null;
};

export type PaperScanSaveResult =
  | { ok: true; /** 履歴は保存したが、画像を保存できなかったときの案内 */ warning?: string }
  | { ok: false; message: string };

/** batchId ごとに、元の写真のアップロードを1回にまとめる */
const originalUploads = new Map<string, Promise<string | null>>();

function monthFolder(): string {
  const now = new Date();
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
}

async function upload(path: string, blob: Blob): Promise<string | null> {
  const { error } = await createBrowserSupabaseClient()
    .storage.from(BUCKET)
    .upload(path, blob, { contentType: "image/jpeg", upsert: true });
  if (error) {
    console.warn("[paper-scans] upload failed", path, error.message);
    return null;
  }
  return path;
}

function isMissing(error: { message: string; code?: string }): boolean {
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    error.message.includes("does not exist") ||
    error.message.includes("Could not find")
  );
}

export async function savePaperScan(input: PaperScanSaveInput): Promise<PaperScanSaveResult> {
  try {
    const folder = `${monthFolder()}/${input.batchId}`;

    let originalPath: string | null = null;
    if (input.original) {
      let pending = originalUploads.get(input.batchId);
      if (!pending) {
        pending = upload(`${folder}/original.jpg`, input.original);
        originalUploads.set(input.batchId, pending);
      }
      originalPath = await pending;
    }
    const slipPath = input.slip
      ? await upload(`${folder}/slip-${input.slipIndex + 1}.jpg`, input.slip)
      : null;

    const { error } = await createBrowserSupabaseClient()
      .from(TABLE)
      .insert({
        batch_id: input.batchId,
        slip_index: input.slipIndex,
        original_path: originalPath,
        slip_path: slipPath,
        engine: ENGINE,
        recognized: input.recognized,
        confirmed: input.confirmed,
        schedule_id: input.scheduleId,
      });
    if (error) {
      return {
        ok: false,
        message: isMissing(error)
          ? PAPER_SCANS_MISSING_MESSAGE
          : `スキャン履歴を保存できませんでした：${error.message}`,
      };
    }
    const imageFailed = (input.original && !originalPath) || (input.slip && !slipPath);
    return imageFailed
      ? {
          ok: true,
          warning:
            "読み取り履歴は保存しましたが、画像を保存できませんでした（Storage の paper-scans を確認してください）。",
        }
      : { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: `スキャン履歴を保存できませんでした：${
        error instanceof Error ? error.message : "不明なエラー"
      }`,
    };
  }
}
