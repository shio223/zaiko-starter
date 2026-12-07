import {
  bffError,
  bffGuard,
  bffJson,
  clampInt,
  escapeIlikePattern,
  isIsoDate,
} from "@/lib/bff/guard";
import {
  UNREGISTERED_ENTRIES_SELECT,
  UNREGISTERED_ENTRIES_TABLE,
} from "@/lib/supabase/unregistered-entries-schema";

/** 未登録品番の一覧（読取専用・サーバー側フィルタ＋ページング） */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const sp = new URL(request.url).searchParams;
  const partNumber = (sp.get("partNumber") ?? "").trim().slice(0, 200);
  const shelfCode = (sp.get("shelfCode") ?? "").trim().slice(0, 200);
  const mode = sp.get("mode") ?? "";
  const status = sp.get("status") ?? "";
  const dateFrom = sp.get("dateFrom") ?? "";
  const dateTo = sp.get("dateTo") ?? "";

  if (mode && mode !== "1" && mode !== "2" && mode !== "3") {
    return bffError("mode が不正です。", 400);
  }
  if (status && status !== "open" && status !== "resolved") {
    return bffError("status が不正です。", 400);
  }
  if ((dateFrom && !isIsoDate(dateFrom)) || (dateTo && !isIsoDate(dateTo))) {
    return bffError("日付は YYYY-MM-DD で指定してください。", 400);
  }

  const page = clampInt(sp.get("page"), 0, 0, 100000);
  const pageSize = clampInt(sp.get("pageSize"), 50, 1, 1000);
  const from = page * pageSize;
  const to = from + pageSize - 1;

  let query = guard.supabase
    .from(UNREGISTERED_ENTRIES_TABLE)
    .select(UNREGISTERED_ENTRIES_SELECT, { count: "exact" })
    .order("created_at", { ascending: false });

  if (partNumber) query = query.ilike("part_number", `%${escapeIlikePattern(partNumber)}%`);
  if (shelfCode) query = query.ilike("shelf_code", `%${escapeIlikePattern(shelfCode)}%`);
  if (mode) query = query.eq("mode", Number(mode));
  if (status) query = query.eq("status", status);
  if (dateFrom) query = query.gte("created_at", `${dateFrom}T00:00:00`);
  if (dateTo) query = query.lte("created_at", `${dateTo}T23:59:59.999`);

  const { data, error, count } = await query.range(from, to);
  if (error) return bffError(error.message, 500, { code: error.code });

  return bffJson({ rows: data ?? [], total: count ?? 0, page, pageSize });
}
