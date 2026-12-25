import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { SHELVES_SELECT, SHELVES_TABLE } from "@/lib/supabase/shelves-schema";
import { auditWrite } from "@/lib/operation-log/hooks";
import { withBusinessIdempotency } from "@/lib/operation-log/idempotency";
import { targetNameFrom } from "@/lib/operation-log/record";

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from(SHELVES_TABLE)
    .select(SHELVES_SELECT)
    .order("shelf_number", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json(
    { data: data ?? [] },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  return withBusinessIdempotency(request, "shelves", () => postShelf(request));
}

async function postShelf(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const { data, error } = await supabase
    .from(SHELVES_TABLE)
    .insert(body)
    .select()
    .single();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  await auditWrite(request, {
    feature: "masters",
    action: "create",
    targetId: (data as { id?: string }).id ?? null,
    targetName: targetNameFrom(data as Record<string, unknown>, ["shelf_name", "shelf_number", "name"]),
    before: null,
    after: data,
  });
  return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
}
