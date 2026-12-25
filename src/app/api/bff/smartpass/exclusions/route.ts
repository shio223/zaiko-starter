import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Pair = { product_id: string; smartpass_item_id: string };

/**
 * 候補除外の保存と復元。
 * smartpass_items と products の中身は更新しない。組だけを増減する。
 */
export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const action = (body as { action?: unknown }).action;
  if (action !== "exclude" && action !== "restore") {
    return NextResponse.json({ error: "操作が不正です。" }, { status: 400 });
  }
  const pairs = readPairs((body as { pairs?: unknown }).pairs);
  if (!pairs) {
    return NextResponse.json(
      { error: "除外する候補を1件以上、100件以内で指定してください。" },
      { status: 400 }
    );
  }

  const supabase = createSupabaseAdmin();
  const productIds = [...new Set(pairs.map((pair) => pair.product_id))];
  const itemIds = [...new Set(pairs.map((pair) => pair.smartpass_item_id))];

  const [products, items] = await Promise.all([
    supabase.from("products").select("id").in("id", productIds),
    supabase.from("smartpass_items").select("id").in("id", itemIds),
  ]);
  if (products.error) return tableError(products.error.message);
  if (items.error) return tableError(items.error.message);
  if ((products.data ?? []).length !== productIds.length || (items.data ?? []).length !== itemIds.length) {
    return NextResponse.json(
      { error: "指定した製品またはSmartPass候補が見つかりません。" },
      { status: 400 }
    );
  }

  if (action === "exclude") {
    const { error } = await supabase.from("smartpass_exclusions").upsert(pairs, {
      onConflict: "product_id,smartpass_item_id",
      ignoreDuplicates: true,
    });
    if (error) return tableError(error.message);
    await auditWrite(request, {
      feature: "smartpass",
      action: "update",
      targetName: "SmartPass候補除外",
      summary: `候補除外: ${pairs.length}件`,
      after: { action, count: pairs.length },
      details: pairs.map((pair) => ({
        targetId: pair.product_id,
        targetName: `${pair.product_id}:${pair.smartpass_item_id}`,
        action: "update",
        after: pair,
      })),
    });
    return NextResponse.json(
      { ok: true, count: pairs.length },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const deleted = await Promise.all(
    pairs.map((pair) =>
      supabase
        .from("smartpass_exclusions")
        .delete()
        .eq("product_id", pair.product_id)
        .eq("smartpass_item_id", pair.smartpass_item_id)
    )
  );
  const failure = deleted.find((result) => result.error);
  if (failure?.error) return tableError(failure.error.message);

  await auditWrite(request, {
    feature: "smartpass",
    action: "restore",
    targetName: "SmartPass候補除外の復元",
    summary: `候補除外を復元: ${pairs.length}件`,
    after: { action, count: pairs.length },
    details: pairs.map((pair) => ({
      targetId: pair.product_id,
      targetName: `${pair.product_id}:${pair.smartpass_item_id}`,
      action: "restore",
      after: pair,
    })),
  });
  return NextResponse.json(
    { ok: true, count: pairs.length },
    { headers: { "Cache-Control": "no-store" } }
  );
}

function readPairs(value: unknown): Pair[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null;
  const seen = new Set<string>();
  const pairs: Pair[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const productId = (entry as { product_id?: unknown }).product_id;
    const itemId = (entry as { smartpass_item_id?: unknown }).smartpass_item_id;
    if (typeof productId !== "string" || typeof itemId !== "string") return null;
    if (!UUID_RE.test(productId) || !UUID_RE.test(itemId)) return null;
    const key = `${productId}:${itemId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ product_id: productId, smartpass_item_id: itemId });
  }
  return pairs.length > 0 ? pairs : null;
}

function tableError(message: string) {
  if (
    /smartpass_(items|exclusions|imports)/i.test(message) &&
    /schema cache|does not exist|relation/i.test(message)
  ) {
    return NextResponse.json(
      {
        error: "SmartPassのテーブルがまだありません。在庫の品番・数量・金額は変更していません。",
        code: "smartpass_not_ready",
      },
      { status: 503 }
    );
  }
  return NextResponse.json({ error: message }, { status: 500 });
}
