import { buildMonthLaneDays } from "../src/lib/schedule/month-lanes.ts";
import {
  mergeMonthLaneAssignments,
  monthLaneMoveDisplaces,
  planMonthLaneMove,
} from "../src/lib/schedule/month-lane-move.ts";
import type { Schedule } from "../src/lib/types/schedule.ts";
import { groupSchedulesByDate } from "../src/lib/utils/schedule.ts";

function schedule(partial: Partial<Schedule> & Pick<Schedule, "id" | "schedule_date">): Schedule {
  return {
    entry_type: "visit",
    customer_name: "会社",
    site_name: "現場",
    equipment_name: "",
    inspection_type: "",
    equipment_name_2: "",
    inspection_type_2: "",
    equipment2_member_ids: [],
    equipment_units: [],
    start_time: null,
    end_time: null,
    notes: "",
    red_note: "",
    source_type: "manual",
    source_id: null,
    returned_at: null,
    is_factory_work: false,
    is_tentative: false,
    is_remaining: false,
    sales_completed: false,
    series_id: null,
    series_start: null,
    series_end: null,
    series_index: null,
    series_length: null,
    case_owner: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    member_ids: [],
    ...partial,
  };
}

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

const dates = ["2026-12-01", "2026-12-02", "2026-12-03"];
const seriesA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const schedules = [
  schedule({
    id: "s1",
    schedule_date: "2026-12-01",
    series_id: seriesA,
    series_length: 2,
    created_at: "2026-12-01T00:00:01Z",
  }),
  schedule({
    id: "s2",
    schedule_date: "2026-12-02",
    series_id: seriesA,
    series_length: 2,
    created_at: "2026-12-01T00:00:01Z",
  }),
  schedule({ id: "b1", schedule_date: "2026-12-01", created_at: "2026-12-01T00:00:02Z" }),
  schedule({ id: "c2", schedule_date: "2026-12-02", created_at: "2026-12-01T00:00:03Z" }),
  schedule({ id: "d3", schedule_date: "2026-12-03", created_at: "2026-12-01T00:00:04Z" }),
];
const byDate = groupSchedulesByDate(schedules);

const auto = buildMonthLaneDays(dates, byDate);
assert(auto.days[0].cells[0]?.schedule.id === "s1", "連続工事は先に列を取る");
assert(auto.days[1].cells[0]?.schedule.id === "s2", "連続工事は翌日も同じ列");
assert(auto.days[0].cells[1]?.schedule.id === "b1", "1日予定は空いている列");

const moved = planMonthLaneMove({
  dates,
  schedulesByDate: byDate,
  assignments: [],
  scheduleId: "s2",
  targetLane: 2,
});
assert(moved.ok, "連続工事を空き列へ移せる");
if (!moved.ok) throw new Error(moved.error);
const after = buildMonthLaneDays(dates, byDate, moved.assignments);
assert(after.days[0].cells[2]?.schedule.id === "s1", "連続工事は初日も同じ列へ移る");
assert(after.days[1].cells[2]?.schedule.id === "s2", "連続工事は2日目も同じ列へ移る");
assert(after.days[0].cells[2]?.schedule.series_id === seriesA, "連続工事は分断しない");

const blocked = planMonthLaneMove({
  dates,
  schedulesByDate: byDate,
  assignments: moved.ok ? moved.assignments : [],
  scheduleId: "c2",
  targetLane: 2,
});
assert(!blocked.ok, "連続工事の列へ入れると初日の別予定と重なるので止める");

const swapDates = ["2026-12-10"];
const swapSchedules = [
  schedule({ id: "left", schedule_date: "2026-12-10", created_at: "2026-12-01T00:00:01Z" }),
  schedule({ id: "right", schedule_date: "2026-12-10", created_at: "2026-12-01T00:00:02Z" }),
];
const swapped = planMonthLaneMove({
  dates: swapDates,
  schedulesByDate: groupSchedulesByDate(swapSchedules),
  assignments: [],
  scheduleId: "left",
  targetLane: 1,
});
assert(swapped.ok, "同じ日の2件は左右を入れ替えられる");
if (swapped.ok) {
  const swappedDays = buildMonthLaneDays(
    swapDates,
    groupSchedulesByDate(swapSchedules),
    swapped.assignments
  );
  assert(swappedDays.days[0].cells[0]?.schedule.id === "right", "入れ替え後は右の予定が左");
  assert(swappedDays.days[0].cells[1]?.schedule.id === "left", "入れ替え後は左の予定が右");
}

const pinned = buildMonthLaneDays(dates, byDate, [
  { schedule_id: "d3", series_id: null, lane: 3 },
]);
assert(pinned.days[2].cells[3]?.schedule.id === "d3", "保存した空き列を維持する");
assert(pinned.laneCount >= 4, "空き列を含めて列数を決める");

const same = planMonthLaneMove({
  dates,
  schedulesByDate: byDate,
  assignments: [],
  scheduleId: "b1",
  targetLane: 1,
});
assert(same.ok && same.changed === false, "同じ列への移動は保存しない");

const holidayDates = ["2026-12-04", "2026-12-05", "2026-12-06"];
const holidaySeries = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const holidaySchedules = [
  schedule({
    id: "h1",
    schedule_date: "2026-12-04",
    series_id: holidaySeries,
    series_length: 2,
    created_at: "2026-12-01T00:00:01Z",
  }),
  schedule({
    id: "h3",
    schedule_date: "2026-12-06",
    series_id: holidaySeries,
    series_length: 2,
    created_at: "2026-12-01T00:00:01Z",
  }),
  schedule({ id: "mid", schedule_date: "2026-12-05", created_at: "2026-12-01T00:00:02Z" }),
  schedule({ id: "hold", schedule_date: "2026-12-04", created_at: "2026-12-01T00:00:03Z" }),
];
const holidayMoved = planMonthLaneMove({
  dates: holidayDates,
  schedulesByDate: groupSchedulesByDate(holidaySchedules),
  assignments: [],
  scheduleId: "h1",
  targetLane: 2,
});
assert(holidayMoved.ok, "休日を挟む連続工事を移せる");
if (holidayMoved.ok) {
  const holidayDays = buildMonthLaneDays(
    holidayDates,
    groupSchedulesByDate(holidaySchedules),
    holidayMoved.assignments
  );
  assert(holidayDays.days[0].cells[2]?.schedule.id === "h1", "休日前後の初日も同じ列");
  assert(holidayDays.days[2].cells[2]?.schedule.id === "h3", "休日前後の後日も同じ列");
  const blockedMid = planMonthLaneMove({
    dates: holidayDates,
    schedulesByDate: groupSchedulesByDate(holidaySchedules),
    assignments: holidayMoved.assignments,
    scheduleId: "mid",
    targetLane: 2,
  });
  assert(!blockedMid.ok, "休日の列でも連続工事と重ねない");
  assert(holidayDays.days[1].cells[2] === undefined, "休日行にはチケットを置かない");
  assert(holidayDays.days[0].cells[2]?.schedule.series_id === holidaySeries, "休日を挟んでも列は維持");
}

const kept = buildMonthLaneDays(dates, byDate, moved.ok ? moved.assignments : []);
const reloaded = buildMonthLaneDays(dates, byDate, moved.ok ? moved.assignments : []);
assert(
  kept.days[0].cells[2]?.schedule.id === reloaded.days[0].cells[2]?.schedule.id,
  "保存した列は再読み込み後も同じ"
);

const withNew = [
  ...schedules,
  schedule({ id: "new1", schedule_date: "2026-12-01", created_at: "2026-12-02T00:00:00Z" }),
];
const afterAdd = buildMonthLaneDays(
  dates,
  groupSchedulesByDate(withNew),
  moved.ok ? moved.assignments : []
);
assert(afterAdd.days[0].cells[2]?.schedule.id === "s1", "新規追加後も手動配置した連続工事は残る");
assert(
  afterAdd.days[0].cells.some((cell) => cell?.schedule.id === "new1"),
  "新規予定は空いている列へ入る"
);

const crossDates = ["2026-12-31", "2027-01-01"];
const crossSeries = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const crossSchedules = [
  schedule({
    id: "c31",
    schedule_date: "2026-12-31",
    series_id: crossSeries,
    series_length: 2,
    created_at: "2026-12-01T00:00:01Z",
  }),
  schedule({
    id: "c01",
    schedule_date: "2027-01-01",
    series_id: crossSeries,
    series_length: 2,
    created_at: "2026-12-01T00:00:01Z",
  }),
  schedule({ id: "jan", schedule_date: "2027-01-01", created_at: "2026-12-01T00:00:02Z" }),
];
const crossMoved = planMonthLaneMove({
  dates: crossDates,
  schedulesByDate: groupSchedulesByDate(crossSchedules),
  assignments: [],
  scheduleId: "c31",
  targetLane: 2,
});
assert(crossMoved.ok, "月をまたぐ連続工事を移せる");
if (crossMoved.ok) {
  const crossDays = buildMonthLaneDays(
    crossDates,
    groupSchedulesByDate(crossSchedules),
    crossMoved.assignments
  );
  assert(crossDays.days[0].cells[2]?.schedule.id === "c31", "12月側も同じ列");
  assert(crossDays.days[1].cells[2]?.schedule.id === "c01", "1月側も同じ列");
}

const januaryDates = ["2027-01-01", "2027-01-02"];
const januarySchedules = [
  schedule({
    id: "c01b",
    schedule_date: "2027-01-01",
    series_id: crossSeries,
    series_length: 2,
    created_at: "2026-12-01T00:00:01Z",
  }),
  schedule({ id: "kept", schedule_date: "2027-01-01", created_at: "2026-12-01T00:00:02Z" }),
];
const januaryCurrent = [
  { schedule_id: null, series_id: crossSeries, lane: 0 },
  { schedule_id: "kept", series_id: null, lane: 2 },
];
const januaryBlocked = mergeMonthLaneAssignments(januaryCurrent, [
  { schedule_id: null, series_id: crossSeries, lane: 2 },
]);
assert(
  monthLaneMoveDisplaces(
    januaryDates,
    groupSchedulesByDate(januarySchedules),
    januaryCurrent,
    januaryBlocked
  ),
  "他月に保存済みの列と連続工事が重なる場合は保存しない"
);
const januaryAllowed = mergeMonthLaneAssignments(januaryCurrent, [
  { schedule_id: null, series_id: crossSeries, lane: 1 },
]);
assert(
  !monthLaneMoveDisplaces(
    januaryDates,
    groupSchedulesByDate(januarySchedules),
    januaryCurrent,
    januaryAllowed
  ),
  "他月の予定が別の列なら保存できる"
);
const droppedOtherMonth = mergeMonthLaneAssignments(
  [{ schedule_id: null, series_id: crossSeries, lane: 0 }],
  [{ schedule_id: null, series_id: crossSeries, lane: 2 }]
);
assert(
  monthLaneMoveDisplaces(
    januaryDates,
    groupSchedulesByDate(januarySchedules),
    [],
    droppedOtherMonth
  ),
  "他月の保存列を落としても、今ある予定と重なる移動は保存しない"
);

console.log("verify-month-lanes: ok");
