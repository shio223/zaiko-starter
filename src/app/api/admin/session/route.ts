import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/device-auth/api-guard";

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return NextResponse.json(
      { authenticated: false },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    { authenticated: true, userId: auth.auth.kind === "admin" ? auth.auth.userId : null },
    { headers: { "Cache-Control": "no-store" } }
  );
}
