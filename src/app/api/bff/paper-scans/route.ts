import { bffError, bffGuard, bffJson, isMissingDbObject, isUuid } from "@/lib/bff/guard";
import { PAPER_SCANS_MISSING_MESSAGE } from "@/lib/supabase/paper-scans";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";

const TABLE = "paper_scans";
const BUCKET = "paper-scans";
const ENGINE = "ppocr-v5-mobile";
/** バケット（021）の上限に合わせる */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** 直近いくつ分の履歴まで見るか */
const MAX_HISTORY_ROWS = 600;

/** Asia/Tokyo の年月フォルダ（YYYYMM） */
function monthFolder(): string {
  const jst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return `${jst.getUTCFullYear()}${String(jst.getUTCMonth() + 1).padStart(2, "0")}`;
}

function failure(message: string, status: number) {
  return bffError(message, status, { ok: false, message });
}

/** ?mode=corrections … 紙スキャン候補用の「過去の手動修正」。取得失敗時は空（soft-fail） */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  if (new URL(request.url).searchParams.get("mode") !== "corrections") {
    return bffError("不明な操作です。", 400);
  }

  const { data, error } = await guard.supabase
    .from(TABLE)
    .select("recognized,confirmed")
    .order("created_at", { ascending: false })
    .limit(MAX_HISTORY_ROWS);
  if (error) {
    return bffJson({ rows: [], supported: false });
  }
  return bffJson({ rows: data ?? [], supported: true });
}

function parseJsonObject(value: FormDataEntryValue | null): Record<string, unknown> | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * 紙スキャンの保存（画像は service_role で Storage へ、履歴は paper_scans へ）
 * FormData: batchId(uuid) / slipIndex / recognized(JSON) / confirmed(JSON) / scheduleId(uuid|"")
 *           / original(JPEG, 任意) / slip(JPEG, 任意) / originalPath（同じ写真の2枚目以降。先に返した path）
 * 画像パスはサーバーで決める。画像の保存に失敗しても履歴は残し warning を返す。
 */
export async function POST(request: Request) {
  return withBusinessIdempotency(request, "paper-scans", () => postPaperScan(request));
}

async function postPaperScan(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return failure("リクエスト形式が不正です。", 400);
  }

  const batchIdRaw = form.get("batchId");
  const slipIndex = Number(form.get("slipIndex"));
  const recognized = parseJsonObject(form.get("recognized"));
  const confirmed = parseJsonObject(form.get("confirmed"));
  const scheduleIdRaw = form.get("scheduleId");
  const scheduleId = typeof scheduleIdRaw === "string" && scheduleIdRaw ? scheduleIdRaw : null;
  const original = form.get("original");
  const slip = form.get("slip");
  const originalPathRaw = form.get("originalPath");

  if (
    !isUuid(batchIdRaw) ||
    !Number.isInteger(slipIndex) ||
    slipIndex < 0 ||
    slipIndex > 99 ||
    !recognized ||
    !confirmed ||
    (scheduleId !== null && !isUuid(scheduleId))
  ) {
    return failure("入力内容を確認してください。", 400);
  }
  const batchId = batchIdRaw.toLowerCase();

  for (const file of [original, slip]) {
    if (file === null || file === "") continue;
    if (!(file instanceof Blob) || file.type !== "image/jpeg") {
      return failure("JPEG 画像のみ保存できます。", 400);
    }
    if (file.size === 0 || file.size > MAX_IMAGE_BYTES) {
      return failure("画像のサイズが大きすぎます（5MB まで）。", 413);
    }
  }

  const folder = `${monthFolder()}/${batchId}`;
  let imageFailed = false;

  const upload = async (path: string, blob: Blob): Promise<string | null> => {
    const { error } = await guard.supabase.storage
      .from(BUCKET)
      .upload(path, blob, { contentType: "image/jpeg", upsert: true });
    if (error) {
      console.warn("[paper-scans] upload failed", path, error.message);
      imageFailed = true;
      return null;
    }
    return path;
  };

  let originalPath: string | null = null;
  if (original instanceof Blob) {
    originalPath = await upload(`${folder}/original.jpg`, original);
  } else if (typeof originalPathRaw === "string" && originalPathRaw) {
    // 同じ写真の2枚目以降：先にサーバーが返したパス（形式を検証）だけ受け付ける
    const re = new RegExp(`^\\d{6}/${batchId}/original\\.jpg$`);
    if (!re.test(originalPathRaw)) {
      return failure("画像パスが不正です。", 400);
    }
    originalPath = originalPathRaw;
  }
  const slipPath =
    slip instanceof Blob ? await upload(`${folder}/slip-${slipIndex + 1}.jpg`, slip) : null;

  const { error } = await guard.supabase.from(TABLE).insert({
    batch_id: batchId,
    slip_index: slipIndex,
    original_path: originalPath,
    slip_path: slipPath,
    engine: ENGINE,
    recognized,
    confirmed,
    schedule_id: scheduleId,
  });
  if (error) {
    if (isMissingDbObject(error)) {
      return failure(PAPER_SCANS_MISSING_MESSAGE, 503);
    }
    return failure(`スキャン履歴を保存できませんでした：${error.message}`, 400);
  }

  await auditWrite(request, {
    feature: "paper_scans",
    action: "create",
    targetId: batchId,
    targetName: `紙スキャン ${slipIndex + 1}`,
    after: {
      batch_id: batchId,
      slip_index: slipIndex,
      original_path: originalPath,
      slip_path: slipPath,
      engine: ENGINE,
      schedule_id: scheduleId,
      original_bytes: original instanceof Blob ? original.size : 0,
      slip_bytes: slip instanceof Blob ? slip.size : 0,
    },
    summary: "紙スキャンを保存",
  });
  return bffJson({
    ok: true,
    originalPath,
    ...(imageFailed
      ? {
          warning:
            "読み取り履歴は保存しましたが、画像を保存できませんでした（Storage の paper-scans を確認してください）。",
        }
      : {}),
  });
}
