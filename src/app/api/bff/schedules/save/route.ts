import { NextResponse } from "next/server";
import { requireAppApiUser } from "@/lib/auth/api-auth";
import { isIsoDate } from "@/lib/bff/guard";
import { workDatesBetween, type BusinessDayOverridesMap } from "@/lib/schedule/business-days";
import { normalizeCaseOwner } from "@/lib/schedule/case-owner";
import {
  datesBetween,
  loadSeriesRows,
  readSeriesId,
  SERIES_MISSING_MESSAGE,
  seriesColumnsReady,
  syncSeriesMembers,
  writeCaseOwner,
  writeDualEquipment,
  writeSeriesMeta,
} from "@/lib/supabase/schedule-series";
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
  includeHolidayDates?: string[];
  equipmentName2?: string;
  inspectionType2?: string;
  equipment2MemberIds?: string[];
  applyDualEquipment?: boolean;
};

async function loadOverrides(
  supabase: ReturnType<typeof createSupabaseAdmin>,
  start: string,
  end: string
): Promise<BusinessDayOverridesMap> {
  const { data, error } = await supabase
    .from("schedule_business_day_overrides")
    .select("override_date,is_business_day,note")
    .gte("override_date", start)
    .lte("override_date", end);
  if (error) {
    const missing =
      error.code === "42P01" ||
      error.code === "PGRST205" ||
      error.message.includes("does not exist");
    if (missing) return {};
    throw new Error(error.message);
  }
  const map: BusinessDayOverridesMap = {};
  for (const row of data ?? []) {
    const item = row as {
      override_date: string;
      is_business_day: boolean;
      note: string | null;
    };
    map[item.override_date] = {
      override_date: item.override_date,
      is_business_day: Boolean(item.is_business_day),
      note: item.note ?? "",
    };
  }
  return map;
}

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

  const persistDualEquipment = async (ids: string[]) => {
    if (!body.applyDualEquipment || body.syncMembersOnly) return;
    const equipment2 = typeof body.equipmentName2 === "string" ? body.equipmentName2.trim() : "";
    const inspection2 =
      typeof body.inspectionType2 === "string" ? body.inspectionType2.trim() : "";
    const memberIds2 = Array.isArray(body.equipment2MemberIds)
      ? [...new Set(body.equipment2MemberIds.filter((id) => typeof id === "string" && id))]
      : [];
    const written = await writeDualEquipment(supabase, ids, {
      equipment_name_2: equipment2,
      inspection_type_2: equipment2 ? inspection2 : "",
      equipment2_member_ids: equipment2 ? memberIds2 : [],
    });
    if (written === "missing" && equipment2) {
      throw new Error(
        "2台目の機器を保存する準備がまだできていません。supabase/migrations/034_business_days_and_dual_equipment.sql を適用してください。"
      );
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
        const ids = seriesRows.length > 0 ? seriesRows.map((row) => row.id) : [id];
        await persistCaseOwner(ids);
        await persistDualEquipment(ids);
      }
      return NextResponse.json({ id }, { headers: { "Cache-Control": "no-store" } });
    }

    const start = isIsoDate(body.seriesStart) ? body.seriesStart : String(body.schedule.schedule_date ?? "");
    const end = isIsoDate(body.seriesEnd) ? body.seriesEnd : start;
    const includeHolidays = Array.isArray(body.includeHolidayDates)
      ? body.includeHolidayDates.filter((date) => isIsoDate(date))
      : [];

    let dates: string[] | null = null;
    if (isIsoDate(start) && isIsoDate(end)) {
      const overrides = await loadOverrides(supabase, start, end);
      dates = workDatesBetween(start, end, overrides, includeHolidays);
      // 営業日テーブル未適用でも既定ルールで動く。1日予定で休日だけ選んだ場合は従来どおりその日を残す。
      if (dates && dates.length === 0 && start === end) {
        dates = [start];
      }
      if (!dates) {
        dates = datesBetween(start, end);
      }
    }

    if (!dates || dates.length === 0) {
      return NextResponse.json(
        {
          error:
            "開始日と終了日を確認してください。期間内に作業日（営業日）がありません。休日を作業日に含めるか、期間を見直してください。期間の作業日は31日以内です。",
        },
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
      await persistDualEquipment([id]);
      return NextResponse.json({ id }, { headers: { "Cache-Control": "no-store" } });
    }

    if (!wantsSeries && dates.length === 1 && !body.id) {
      const id = await saveOne(null, { ...body.schedule, schedule_date: dates[0] });
      await writeSeriesMeta(supabase, [{ id, date: dates[0] }], start, end, false);
      await persistCaseOwner([id]);
      await persistDualEquipment([id]);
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

    // series_start/end は利用者が選んだ暦日の範囲。series_length は作業日数。
    await writeSeriesMeta(
      supabase,
      saved,
      start,
      end,
      Boolean(body.isTentative),
      existingSeriesId
    );
    await persistCaseOwner(saved.map((row) => row.id));
    await persistDualEquipment(saved.map((row) => row.id));

    const kept = saved.find((row) => existingIds.has(row.id)) ?? saved[0];
    return NextResponse.json({ id: kept?.id ?? saved[0]?.id }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存できませんでした。";
    const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
    return NextResponse.json({ error: message, code }, { status: 400 });
  }
}
