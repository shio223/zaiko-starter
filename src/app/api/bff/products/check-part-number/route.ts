import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { PRODUCTS_TABLE } from "@/lib/supabase/products-schema";

export async function GET(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  const url = new URL(request.url);
  const partNumber = (url.searchParams.get("partNumber") ?? "").trim();
  const excludeId = url.searchParams.get("excludeId") ?? undefined;
  if (!partNumber) {
    return NextResponse.json({ taken: false }, { headers: { "Cache-Control": "no-store" } });
  }

  const supabase = createSupabaseAdmin();
  let query = supabase.from(PRODUCTS_TABLE).select("id").eq("part_number", partNumber);
  if (excludeId) {
    query = query.neq("id", excludeId);
  }
  const { data, error } = await query.limit(1);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json(
    { taken: (data?.length ?? 0) > 0 },
    { headers: { "Cache-Control": "no-store" } }
  );
}
