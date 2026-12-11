import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isIsoDate } from "@/lib/bff/guard";
import {
  datesBetween,
  loadSeriesRows,
  readSeriesId,
  SERIES_MISSING_MESSAGE,
  seriesColumnsReady,
  syncSeriesMembers,
  writeCaseOwner,
  writeSeriesMeta,
} from "@/lib/supabase/schedule-series";
import { normalizeCaseOwner } from "@/lib/schedule/case-owner";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

type SaveBody = {
  id?: string | null;
  schedule?: Record<string, unknown>;
  memberIds?: string[];
  seriesStart?: string;
  seriesEnd?: string;
  isTentative?: boolean;
  syncMembersOnly?: boolean;
  applySeries?: boolean;
  caseOwner?: string | null;
  applyCaseOwner?: boolean;
};

export async function POST(request: Request) {
  const auth = await requireAppApiUser(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let body: SaveBody;
  try {
    body = (await request.json()) as SaveBody;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  if (!body.schedule || !Array.isArray(body.memberIds)) {
    return NextResponse.json({ error: "入力内容を確認してください。" }, { status: 400 });
  }

  const supabase = createSupabaseAdmin();
  const saveOne = async (id: string | null, schedule: Record<string, unknown>) => {
    const { data, error } = await supabase.rpc("save_schedule", {
      p_id: id,
      p_schedule: schedule,
      p_member_ids: body.memberIds,
    });
    if (error) {
      const failure = new Error(error.message) as Error & { code?: string };
      failure.code = error.code;
      throw failure;
    }
    return data as string;
  };

  const persistCaseOwner = async (ids: string[]) => {
    if (!body.applyCaseOwner || body.syncMembersOnly) return;
    const owner = normalizeCaseOwner(body.caseOwner);
    const written = await writeCaseOwner(supabase, ids, owner);
    if (written === "missing" && owner) {
      throw new Error("案件担当者を保存する準備がまだできていません。");
    }
  };

  try {
    if (body.syncMembersOnly || !body.applySeries) {
      const id = await saveOne(body.id ?? null, body.schedule);
      if (body.syncMembersOnly && (await seriesColumnsReady(supabase))) {
        await syncSeriesMembers(supabase, id, body.memberIds);
      }
      if (!body.syncMembersOnly) {
        const seriesRows = (await seriesColumnsReady(supabase)) ? await loadSeriesRows(supabase, id) : [];
        await persistCaseOwner(seriesRows.length > 0 ? seriesRows.map((row) => row.id) : [id]);
      }
      return NextResponse.json({ id }, { headers: { "Cache-Control": "no-store" } });
    }

    const start = isIsoDate(body.seriesStart) ? body.seriesStart : String(body.schedule.schedule_date ?? "");
    const end = isIsoDate(body.seriesEnd) ? body.seriesEnd : start;
    const dates = isIsoDate(start) && isIsoDate(end) ? datesBetween(start, end) : null;
    if (!dates) {
      return NextResponse.json(
        { error: "開始日と終了日を確認してください。期間は31日以内にしてください。" },
        { status: 400 }
      );
    }

    const wantsSeries = dates.length > 1 || Boolean(body.isTentative) || Boolean(body.id);
    const ready = await seriesColumnsReady(supabase);
    if (!ready) {
      if (dates.length > 1 || body.isTentative) {
        return NextResponse.json({ error: SERIES_MISSING_MESSAGE }, { status: 503 });
      }
      const id = await saveOne(body.id ?? null, { ...body.schedule, schedule_date: dates[0] });
      await persistCaseOwner([id]);
      return NextResponse.json({ id }, { headers: { "Cache-Control": "no-store" } });
    }

    if (!wantsSeries && dates.length === 1 && !body.id) {
      const id = await saveOne(null, { ...body.schedule, schedule_date: dates[0] });
      await writeSeriesMeta(supabase, [{ id, date: dates[0] }], dates[0], dates[0], false);
      await persistCaseOwner([id]);
      return NextResponse.json({ id }, { headers: { "Cache-Control": "no-store" } });
    }

    const existing = body.id ? await loadSeriesRows(supabase, body.id) : [];
    const existingSeriesId = body.id ? await readSeriesId(supabase, body.id) : null;
    const existingIds = new Set(existing.map((row) => row.id));
    const byDate = new Map(existing.map((row) => [row.schedule_date, row]));
    const used = new Set<string>();
    const created: string[] = [];
    const saved: { id: string; date: string }[] = [];

    try {
      for (const date of dates) {
        const sameDate = byDate.get(date);
        const reusable =
          sameDate && !used.has(sameDate.id)
            ? sameDate
            : existing.find((row) => !used.has(row.id) && !dates.includes(row.schedule_date));
        const payload = { ...body.schedule, schedule_date: date };
        if (reusable) {
          const id = await saveOne(reusable.id, payload);
          used.add(id);
          saved.push({ id, date });
        } else {
          const id = await saveOne(null, payload);
          used.add(id);
          created.push(id);
          saved.push({ id, date });
        }
      }
    } catch (error) {
      if (created.length > 0) {
        await supabase.from("schedules").delete().in("id", created);
      }
      throw error;
    }

    const stale = existing.filter((row) => !used.has(row.id)).map((row) => row.id);
    if (stale.length > 0) {
      const removed = await supabase.from("schedules").delete().in("id", stale);
      if (removed.error) {
        return NextResponse.json({ error: removed.error.message }, { status: 400 });
      }
    }

    await writeSeriesMeta(
      supabase,
      saved,
      dates[0],
      dates[dates.length - 1],
      Boolean(body.isTentative),
      existingSeriesId
    );
    await persistCaseOwner(saved.map((row) => row.id));

    const kept = saved.find((row) => existingIds.has(row.id)) ?? saved[0];
    return NextResponse.json({ id: kept?.id ?? saved[0]?.id }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存できませんでした。";
    const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
    return NextResponse.json({ error: message, code }, { status: 400 });
  }
}
