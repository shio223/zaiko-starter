/**
 * 紙スキャン履歴の保存（BFF 経由。ロック解除前は requireAppApiUser で拒否）
 */
import { authedFetch } from "@/lib/api/authed-fetch";

export const PAPER_SCANS_MISSING_MESSAGE =
  "スキャン履歴の保存先（021_create_paper_scans.sql）が未適用のため、画像と読み取り履歴は保存されませんでした。予定は登録されています。";

export type PaperScanSaveInput = {
  batchId: string;
  slipIndex: number;
  original: Blob | null;
  slip: Blob | null;
  recognized: Record<string, unknown>;
  confirmed: Record<string, unknown>;
  scheduleId: string | null;
};

export type PaperScanSaveResult =
  | { ok: true; warning?: string }
  | { ok: false; message: string };

/**
 * batchId ごとに、元の写真のアップロードを1回にまとめる。
 * 最初の用紙の保存で送信し、サーバーが返した保存先パスを同じ写真の2枚目以降で再利用する。
 */
const originalUploads = new Map<string, Promise<string | null>>();

export async function savePaperScan(input: PaperScanSaveInput): Promise<PaperScanSaveResult> {
  let settleOriginal: ((path: string | null) => void) | null = null;
  try {
    let originalBlob: Blob | null = null;
    let originalPath: string | null = null;
    if (input.original) {
      const pending = originalUploads.get(input.batchId);
      if (pending) {
        originalPath = await pending;
      } else {
        originalBlob = input.original;
        originalUploads.set(
          input.batchId,
          new Promise<string | null>((resolve) => {
            settleOriginal = resolve;
          })
        );
      }
    }

    const form = new FormData();
    form.set("batchId", input.batchId);
    form.set("slipIndex", String(input.slipIndex));
    form.set("recognized", JSON.stringify(input.recognized));
    form.set("confirmed", JSON.stringify(input.confirmed));
    form.set("scheduleId", input.scheduleId ?? "");
    if (originalBlob) {
      form.set("original", originalBlob, "original.jpg");
    } else if (originalPath) {
      form.set("originalPath", originalPath);
    }
    if (input.slip) {
      form.set("slip", input.slip, `slip-${input.slipIndex + 1}.jpg`);
    }

    const res = await authedFetch("/api/bff/paper-scans", {
      method: "POST",
      body: form,
    });
    const body = (await res.json()) as {
      ok?: boolean;
      warning?: string;
      message?: string;
      originalPath?: string | null;
    };
    (settleOriginal as ((path: string | null) => void) | null)?.(
      res.ok ? (body.originalPath ?? null) : null
    );
    settleOriginal = null;

    if (!res.ok || body.ok === false) {
      return {
        ok: false,
        message: body.message ?? PAPER_SCANS_MISSING_MESSAGE,
      };
    }
    return body.warning ? { ok: true, warning: body.warning } : { ok: true };
  } catch (error) {
    // 他の用紙が待ち続けないよう、失敗として確定する
    (settleOriginal as ((path: string | null) => void) | null)?.(null);
    return {
      ok: false,
      message: `スキャン履歴を保存できませんでした：${
        error instanceof Error ? error.message : "不明なエラー"
      }`,
    };
  }
}
