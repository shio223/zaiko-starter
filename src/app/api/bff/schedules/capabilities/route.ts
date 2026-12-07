import { bffError, bffGuard, bffJson } from "@/lib/bff/guard";

/** 赤文字メモ（022: schedules.red_note）を保存できるか */
export async function GET(request: Request) {
  const guard = await bffGuard(request);
  if (!guard.ok) return guard.response;

  const { error } = await guard.supabase.from("schedules").select("red_note").limit(1);
  if (error) {
    const missingColumn =
      error.code === "42703" || error.code === "PGRST204" || error.message.includes("red_note");
    if (!missingColumn) {
      return bffError(error.message, 500, { code: error.code });
    }
    return bffJson({ redNoteSupported: false });
  }
  return bffJson({ redNoteSupported: true });
}
