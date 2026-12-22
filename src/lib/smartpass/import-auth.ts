import { NextResponse } from "next/server";
import { requireSmartpassManualEditor } from "@/lib/smartpass/manual-auth";

/**
 * CSV読み込みは、SmartPass手入力と同じ端末条件。
 * 登録済みの共用端末、または管理者の通常端末。SE権限だけでは許可しない。
 */
export async function requireSmartpassImportAdmin(request: Request) {
  const auth = await requireSmartpassManualEditor(request);
  if (auth.ok) return auth;
  if (auth.response.status === 403) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "この端末ではCSVを読み込めません。" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }
  return auth;
}
