import { NextResponse } from "next/server";
import { mapInventoryCountError } from "@/lib/api/inventory-count-errors";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { INVENTORY_COUNT_LINES_TABLE, INVENTORY_COUNTS_TABLE } from "@/lib/supabase/inventory-counts-schema";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { snapshotRow } from "@/lib/operation-log/record";

type RouteContext = {
  params: Promise<{ id: string }>;
};

type CompleteBody = {
  staffCode?: string;
  location?: string;
  comment?: string;
};

export async function POST(request: Request, context: RouteContext) {
  return withBusinessIdempotency(request, "inventory-counts/complete", () =>
    postInventoryCountComplete(request, context)
  );
}

async function postInventoryCountComplete(request: Request, context: RouteContext) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) {
    return auth.response;
  }

  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json(
      { error: "サーバー設定が完了していません。" },
      { status: 503 }
    );
  }

  const { id } = await context.params;
  if (!id) {
    return NextResponse.json({ error: "棚卸が指定されていません。" }, { status: 400 });
  }

  let body: CompleteBody = {};
  try {
    const text = await request.text();
    if (text.trim()) {
      body = JSON.parse(text) as CompleteBody;
    }
  } catch {
    return NextResponse.json(
      { error: "リクエスト形式が不正です。" },
      { status: 400 }
    );
  }

  const supabase = createSupabaseAdmin();
  const before = await snapshotRow(supabase, INVENTORY_COUNTS_TABLE, id);
  const { data: header, error: headerError } = await supabase
    .from(INVENTORY_COUNTS_TABLE)
    .select("status")
    .eq("id", id)
    .maybeSingle();
  if (headerError) {
    return NextResponse.json({ error: "棚卸の確認に失敗しました。" }, { status: 500 });
  }
  if (!header) {
    return NextResponse.json({ error: "棚卸が見つかりません。" }, { status: 404 });
  }
  if (header.status === "completed") {
    return NextResponse.json({ error: "この棚卸は既に確定済みです。" }, { status: 400 });
  }

  const lines: { counted_quantity: number | null }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from(INVENTORY_COUNT_LINES_TABLE)
      .select("counted_quantity")
      .eq("inventory_count_id", id)
      .range(from, from + 999);
    if (error) {
      return NextResponse.json({ error: "棚卸明細の確認に失敗しました。" }, { status: 500 });
    }
    const page = data ?? [];
    lines.push(...page);
    if (page.length < 1000) break;
  }

  const unentered = lines.filter((line) => line.counted_quantity === null).length;
  const negative = lines.filter(
    (line) => line.counted_quantity !== null && Number(line.counted_quantity) < 0
  ).length;
  if (unentered > 0) {
    return NextResponse.json(
      { error: `未入力の商品が${unentered}件あります` },
      { status: 400 }
    );
  }
  if (negative > 0) {
    return NextResponse.json(
      { error: `実棚数がマイナスの商品が${negative}件あります` },
      { status: 400 }
    );
  }

  const { data, error } = await supabase.rpc("complete_inventory_count", {
    p_count_id: id,
    p_staff_code: body.staffCode ?? null,
    p_location: body.location ?? "",
    p_comment: body.comment ?? null,
  });

  if (error) {
    return NextResponse.json(
      { error: mapInventoryCountError(error.message) },
      { status: 400 }
    );
  }

  const after = await snapshotRow(supabase, INVENTORY_COUNTS_TABLE, id);
  const changed: Array<{
    targetId: string | null;
    targetName: string;
    action: string;
    before: unknown;
    after: unknown;
  }> = [];
  for (let from = 0; ; from += 1000) {
    const { data: page } = await supabase
      .from(INVENTORY_COUNT_LINES_TABLE)
      .select("id,product_id,part_number,product_name,book_quantity,counted_quantity,variance")
      .eq("inventory_count_id", id)
      .range(from, from + 999);
    const rows = page ?? [];
    for (const line of rows as Array<Record<string, unknown>>) {
      const book = Number(line.book_quantity ?? 0);
      const counted = Number(line.counted_quantity ?? 0);
      if (book === counted) continue;
      changed.push({
        targetId: typeof line.product_id === "string" ? line.product_id : String(line.id ?? ""),
        targetName: String(line.part_number || line.product_name || ""),
        action: "update",
        before: { quantity: book, counted_quantity: line.counted_quantity, variance: line.variance },
        after: { quantity: counted, counted_quantity: line.counted_quantity, variance: line.variance },
      });
    }
    if (rows.length < 1000) break;
  }
  await auditWrite(request, {
    feature: "inventory_count",
    action: "complete",
    targetId: id,
    targetName: String(after?.title ?? before?.title ?? ""),
    before,
    after: after ?? data,
    summary: `棚卸確定（変更 ${changed.length}件）`,
    details: changed,
  });
  return NextResponse.json({ data });
}
