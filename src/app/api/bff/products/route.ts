import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { PRODUCTS_SELECT, PRODUCTS_TABLE } from "@/lib/supabase/products-schema";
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
  const pageSize = 1000;
  const first = await supabase
    .from(PRODUCTS_TABLE)
    .select(PRODUCTS_SELECT, { count: "exact" })
    .order("part_number", { ascending: true })
    .range(0, pageSize - 1);
  if (first.error) {
    return NextResponse.json({ error: first.error.message }, { status: 500 });
  }

  const all: unknown[] = [...(first.data ?? [])];
  const total = first.count;
  if (typeof total === "number" && total > pageSize) {
    const requests = [];
    for (let from = pageSize; from < total; from += pageSize) {
      requests.push(
        supabase
          .from(PRODUCTS_TABLE)
          .select(PRODUCTS_SELECT)
          .order("part_number", { ascending: true })
          .range(from, from + pageSize - 1)
      );
    }
    const pages = await Promise.all(requests);
    for (const page of pages) {
      if (page.error) {
        return NextResponse.json({ error: page.error.message }, { status: 500 });
      }
      all.push(...(page.data ?? []));
    }
  } else if (typeof total !== "number" && (first.data?.length ?? 0) === pageSize) {
    let from = pageSize;
    while (true) {
      const { data, error } = await supabase
        .from(PRODUCTS_TABLE)
        .select(PRODUCTS_SELECT)
        .order("part_number", { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      const page = data ?? [];
      all.push(...page);
      if (page.length < pageSize) break;
      from += pageSize;
    }
  }

  return NextResponse.json(
    { data: all },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  return withBusinessIdempotency(request, "products", () => postProduct(request));
}

async function postProduct(request: Request) {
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
    .from(PRODUCTS_TABLE)
    .insert(body)
    .select()
    .single();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  await auditWrite(request, {
    feature: "inventory",
    action: "create",
    targetId: (data as { id?: string }).id ?? null,
    targetName: targetNameFrom(data as Record<string, unknown>, ["name", "part_number"]),
    before: null,
    after: data,
  });
  return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
}
