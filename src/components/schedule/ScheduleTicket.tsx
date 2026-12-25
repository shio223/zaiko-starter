import type { Schedule, ScheduleEntryType, ScheduleMember } from "@/lib/types/schedule";
import {
  SCHEDULE_ENTRY_TYPE_LABELS,
  scheduleRequesterNote,
  scheduleTitle,
} from "@/lib/types/schedule";
import { formatTimeRange } from "@/lib/utils/schedule-date";
import { visitToneClass } from "@/lib/utils/schedule-colors";
import { memo } from "react";
import { CaseOwnerStamp, stampBoxForTicketWidth } from "@/components/schedule/CaseOwnerStamp";
import { ScheduleChangedMark } from "@/components/schedule/ScheduleChangedMark";
import { SalesCompleteStamp } from "@/components/schedule/SalesCompleteStamp";
import { SalesNoneStamp } from "@/components/schedule/SalesNoneStamp";
import { EquipmentIdentityChip } from "@/components/schedule/FacilityNameChip";
import { heldMonthBadge } from "@/lib/schedule/held-work";
import { monthFactoryWorkBackground, monthSeriesPaint, monthVisitPaint } from "@/lib/schedule/month-card-tone";
import { seriesAccent, seriesLabel, seriesSoftBackground } from "@/lib/schedule/series-display";
import {
  dualBackToneClass,
  getEquipmentUnits,
  hasMultiEquipment,
  multiEquipmentLabel,
} from "@/lib/schedule/equipment-units";

type ScheduleTicketProps = {
  schedule: Schedule;
  members: ScheduleMember[];
  onOpen: () => void;
  /** カードの横幅（px）。画面幅とその日の件数に合わせて、月間予定の側で決める */
  width: number;
  /** 複数日をつなぐときの位置。省略時は単独チケット */
  span?: "solo" | "start" | "mid" | "end";
  /** 会社名・ハンコを出すか。複数日の初日以外は false */
  showHeader?: boolean;
  /** 日付行の上下余白。縦につながるように食い込ませる */
  rowPad?: number;
  /** 月間ボードの表示幅。スマホだけハンコを小さくするのに使う */
  boardWidth?: number | null;
  /**
   * month = 月間の簡素表示（依頼者・時刻は出さない）。
   * full = 詳細寄りの表示（既定）。
   */
  variant?: "full" | "month";
  /** 表示サイズ「小」のときなど、カード内文字の等倍基準を広げる（小さく見える） */
  fullSizeWidth?: number;
  /** このカードが突発の土台予定か。月間予定だけで使う */
  standaloneEmergency?: boolean;
  /** コピー選択中の青枠 */
  selected?: boolean;
  /** PCでホバーしたときのコピー。未指定ならアイコンを出さない */
  onCopy?: () => void;
};

const PLACE_TICKET_COLORS: Record<Exclude<ScheduleEntryType, "visit">, string> = {
  office: "border-emerald-300 bg-emerald-50 text-emerald-900",
  off: "border-slate-300 bg-slate-100 text-slate-700",
  exam: "border-violet-300 bg-violet-100 text-violet-900",
  training: "border-sky-300 bg-sky-100 text-sky-900",
  other: "border-amber-300 bg-amber-50 text-amber-950",
};

/** この幅（px）以上は、これまでと同じ大きさ（等倍）。これより狭いときは、カード全体を縮小する */
const DEFAULT_FULL_SIZE_WIDTH = 150;
/**
 * 縮小率の下限。これより小さくはしない（実際の文字は 見出し約4.2px・詳細約3.6px まで）。
 * 下限に達したあとは、カードの中身の幅を広げて（その分だけ折り返しを減らして）収める。
 */
const MIN_SCALE = 0.28;

type TicketScale = {
  /** カード全体の縮小率（1 = 等倍） */
  scale: number;
  /** 縮小前の座標でのカード内側の幅（px）。縮小後の幅がカード幅にちょうどなるように決める */
  designWidth: number;
  /** 縮小しているか（縮小時は各項目の行数を制限して、縦長になるのを防ぐ） */
  compact: boolean;
};

/**
 * カード幅から縮小率を決める。文字・行間・余白・作業内容ラベルを含むカード全体を、同じ率で縮める
 * （横幅だけを縮めて折り返す方式にしない）。幅と高さが連動し、正方形に近い形になる。
 */
export function ticketScaleFor(width: number, fullSizeWidth = DEFAULT_FULL_SIZE_WIDTH): TicketScale {
  const basis = Math.max(80, fullSizeWidth);
  const scale = Math.min(1, Math.max(MIN_SCALE, width / basis));
  return { scale, designWidth: width / scale, compact: scale < 1 };
}

const PLACE_TEXT = "[overflow-wrap:anywhere]";

function spanRadius(span: "solo" | "start" | "mid" | "end"): string {
  if (span === "start") return "rounded-t-md rounded-b-none";
  if (span === "mid") return "rounded-none";
  if (span === "end") return "rounded-b-md rounded-t-none";
  return "rounded-md";
}

/**
 * 月間予定の「紙のチケット」風カード（コンパクト版）。
 * 2台以上のときは背面を上に広げて「1日N台」を出し、前面に会社名・機器・ハンコを重ねる。
 */
export const ScheduleTicket = memo(function ScheduleTicket({
  schedule,
  members,
  onOpen,
  width,
  span = "solo",
  showHeader = true,
  rowPad = 0,
  boardWidth = null,
  variant = "full",
  fullSizeWidth = DEFAULT_FULL_SIZE_WIDTH,
  standaloneEmergency = false,
  selected = false,
  onCopy,
}: ScheduleTicketProps) {
  const monthView = variant === "month";
  const sharedNames =
    members.map((member) => member.name).join("・") || (schedule.display_workers ?? "").trim();
  const memberById = new Map(members.map((member) => [member.id, member.name]));
  const equipmentUnits = getEquipmentUnits(schedule);
  const dual = hasMultiEquipment(schedule);
  const multiLabel = multiEquipmentLabel(equipmentUnits.length);
  const hasSeparateUnitMembers = equipmentUnits.some(
    (unit, index) => index > 0 && unit.member_ids.length > 0
  );
  const timeRange = formatTimeRange(schedule.start_time, schedule.end_time);
  const requester = scheduleRequesterNote(schedule);
  const { scale, designWidth, compact } = ticketScaleFor(width, fullSizeWidth);

  const clamp1 = compact ? "line-clamp-1" : "";
  const clamp2 = compact ? "line-clamp-2" : "";
  const clampSmall = compact ? (scale < 0.6 ? "line-clamp-1" : "line-clamp-2") : "";
  const gapTop = compact ? "mt-px" : "mt-0.5";

  const padY = monthView ? (compact ? 3 : 4) : compact ? 4 : 6;
  const padX = monthView ? (compact ? 4 : 5) : compact ? 5 : 8;
  const salesDone = schedule.sales_completed;
  const salesNone = Boolean(schedule.sales_none) && !salesDone;
  const salesVisual = width < 96 ? 12 : 16;
  const salesPad = salesDone || salesNone ? Math.ceil(salesVisual / scale) : 0;
  const innerStyle = {
    zoom: scale,
    width: designWidth,
    paddingTop: padY,
    paddingRight: padX,
    paddingBottom: padY + salesPad,
    paddingLeft: padX,
    lineHeight: monthView ? 1.4 : compact ? 1.4 : 1.45,
  } as const;

  const seriesText = showHeader ? seriesLabel(schedule) : null;
  const stampBox =
    schedule.case_owner && showHeader ? stampBoxForTicketWidth(width, boardWidth) : 0;
  const stampPad = stampBox ? Math.ceil(stampBox / scale) + 4 : 0;
  const salesBox = width < 96 ? 14 : 18;
  const salesMinHeight = salesDone || salesNone ? (stampBox > 0 ? stampBox + 6 : 0) + salesBox : 0;
  const monthBadge = heldMonthBadge(schedule.preferred_month);
  const partsBadge = schedule.parts_waiting ? "部品待ち" : null;
  const connected = span !== "solo";
  const monthVisit = monthView && schedule.entry_type === "visit";
  const monthSeries = monthVisit ? monthSeriesPaint(schedule.series_length) : null;
  const monthPaint = monthVisit
    ? monthVisitPaint({
        seriesLength: schedule.series_length,
        emergency: standaloneEmergency,
      })
    : null;
  const factoryBackground =
    monthVisit && schedule.is_factory_work && !standaloneEmergency
      ? monthFactoryWorkBackground(schedule.series_length)
      : null;
  const softBg = monthPaint
    ? monthPaint.background
    : connected
      ? seriesSoftBackground(schedule.series_id) ?? undefined
      : undefined;
  const accent = monthSeries
    ? monthSeries.border
    : seriesAccent(schedule.series_id) ?? "#94a3b8";
  const bridgeFill = monthSeries?.background ?? softBg;
  const radiusClass = spanRadius(span);
  const bridgeHeight = rowPad * 2 + 2;
  const bridge =
    connected && (span === "start" || span === "mid") ? (
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-0 right-0"
        style={{
          top: "100%",
          height: bridgeHeight,
          backgroundColor: bridgeFill,
          borderLeft: `3px solid ${accent}`,
          zIndex: 3,
        }}
      />
    ) : null;

  // 背面の上方向の帯（「1日2台」）＋右上への重ねずらし
  const dualLabelBand =
    boardWidth === null ? 20 : boardWidth < 640 ? 18 : boardWidth < 1024 ? 20 : 22;
  const dualOffset = boardWidth !== null && boardWidth < 640 ? 5 : 7;
  const dualPadTop = dual ? dualLabelBand : 0;
  const dualPadRight = dual ? dualOffset : 0;
  const dualLabelSize =
    boardWidth !== null && boardWidth < 640 ? 10 : boardWidth !== null && boardWidth < 1024 ? 11 : 12;

  if (schedule.entry_type !== "visit") {
    return (
      <button
        type="button"
        onClick={onOpen}
        style={{
          width,
          backgroundColor: softBg,
          borderTopWidth: span === "mid" || span === "end" ? 0 : connected ? 4 : undefined,
          borderBottomWidth: span === "start" || span === "mid" ? 0 : undefined,
          borderTopColor: connected && span === "start" ? accent : undefined,
          borderLeftColor: connected ? accent : undefined,
          borderLeftWidth: connected ? 3 : undefined,
          zIndex: connected ? 2 : undefined,
        }}
        className={`relative flex h-full min-h-[3rem] shrink-0 overflow-visible border text-left shadow-sm ${radiusClass} ${
          PLACE_TICKET_COLORS[schedule.entry_type]
        } ${selected ? "outline outline-2 outline-blue-600" : ""}`}
      >
        {bridge}
        {schedule.case_owner && showHeader && (
          <span className="absolute right-0.5 top-0.5 z-10">
            <CaseOwnerStamp name={schedule.case_owner} boxPx={stampBox} />
          </span>
        )}
        {schedule.schedule_changed && showHeader && !equipmentUnits.some((unit) => unit.schedule_changed) && (
          <ScheduleChangedMark
            changed
            reason={schedule.schedule_changed_reason}
            className="absolute right-0.5 z-10"
            style={{ top: stampBox ? stampBox + 4 : 2 }}
          />
        )}
        <div style={{ ...innerStyle, paddingRight: stampPad || padX }} className="min-w-0 overflow-hidden">
          {showHeader && (
            <div className={`min-w-0 max-w-full whitespace-normal text-[15px] font-bold ${PLACE_TEXT} ${monthView ? "break-words" : clamp2}`}>
              {schedule.is_tentative && (
                <span className="mr-0.5 inline-block rounded border border-orange-400 bg-amber-100 px-0.5 text-[11px] font-bold text-orange-800">仮</span>
              )}
              {schedule.is_remaining && (
                <span className="mr-0.5 inline-block rounded border border-red-600 bg-white px-0.5 text-[11px] font-bold text-red-700">残</span>
              )}
              {schedule.entry_type === "other"
                ? `${scheduleTitle(schedule)}：${sharedNames || "—"}`
                : `${SCHEDULE_ENTRY_TYPE_LABELS[schedule.entry_type]}：${sharedNames || "—"}`}
            </div>
          )}
          {seriesText && (
            <div
              className={`mt-0.5 text-[12px] font-bold text-slate-700 ${monthView ? "break-words" : clamp1}`}
              style={{ borderLeft: `4px solid ${accent}`, paddingLeft: 4 }}
            >
              {seriesText}
            </div>
          )}
          {!showHeader && (
            <div className={`text-[12px] font-bold text-slate-600 ${clamp1}`}>
              {seriesLabel(schedule) ?? "続き"}
            </div>
          )}
          {!monthView && timeRange && (
            <div className={`mt-0.5 text-[13px] text-slate-600 ${clamp1}`}>{timeRange}</div>
          )}
          {!showHeader && sharedNames && (
            <div className={`mt-0.5 text-sm font-bold text-slate-900 ${PLACE_TEXT} ${clamp2}`}>
              担当：{sharedNames}
            </div>
          )}
        </div>
      </button>
    );
  }

  const frontTone = monthPaint
    ? "border-2 text-black"
    : monthView
      ? "border-sky-200 border-l-sky-500 bg-sky-50 text-slate-900"
      : visitToneClass(schedule);
  const backTone = monthPaint
    ? "border-2"
    : monthView
      ? "border-sky-400 bg-sky-200"
      : dualBackToneClass(frontTone) || "border-sky-400 bg-sky-200";

  const body = (
    <div
      style={{ ...innerStyle, paddingRight: stampPad || padX }}
      className="relative z-[2] min-w-0 overflow-hidden"
    >
      {showHeader && (
        <div
          className={`min-w-0 max-w-full whitespace-normal break-words text-[15px] font-bold text-slate-900 ${
            monthView ? "" : clamp2
          }`}
        >
          {schedule.is_tentative && (
            <span className="mr-0.5 inline-block rounded border border-orange-400 bg-amber-100 px-0.5 text-[11px] font-bold text-orange-800">仮</span>
          )}
          {schedule.is_remaining && (
            <span className="mr-0.5 inline-block rounded border border-red-600 bg-white px-0.5 text-[11px] font-bold text-red-700">残</span>
          )}
          {scheduleTitle(schedule)}
        </div>
      )}
      {monthVisit &&
        equipmentUnits.map((unit) => {
          const name = unit.equipment_name.trim();
          const work = unit.inspection_type.trim();
          const facility = (unit.facility_name ?? "").trim();
          if (!name && !work && !facility) return null;
          return (
            <div key={unit.unit_index} className={`${gapTop} flex w-full min-w-0 max-w-full flex-wrap items-start gap-x-1 text-[12px] leading-snug text-slate-900`}>
              {work ? (
                <span className="min-w-0 whitespace-normal break-words font-bold text-red-700">
                  {dual ? `${unit.unit_index}台目 ` : ""}
                  {work}
                </span>
              ) : null}
              <EquipmentIdentityChip
                facilityName={facility}
                equipmentName={name}
                sizeClass="text-[10px]"
              />
              {unit.schedule_changed ? (
                <span className="inline-flex max-w-full flex-wrap items-baseline text-[10px] font-bold text-green-800">
                  <span className="rounded bg-green-100 px-0.5">予定変更</span>
                  {unit.schedule_changed_reason?.trim() ? (
                    <span className="ml-1 truncate">{unit.schedule_changed_reason.trim()}</span>
                  ) : null}
                </span>
              ) : null}
            </div>
          );
        })}
      {seriesText && (
        <div
          className={`${gapTop} text-[12px] font-bold text-slate-700 ${clamp1}`}
          style={{ borderLeft: `4px solid ${accent}`, paddingLeft: 4 }}
        >
          {seriesText}
        </div>
      )}
      {!showHeader && (
        <div className={`text-[12px] font-bold text-slate-600 ${clamp1}`}>
          {seriesLabel(schedule) ?? "続き"}
        </div>
      )}
      {showHeader && !monthView && requester && (
        <div className={`${gapTop} text-[13px] text-slate-600 ${PLACE_TEXT} ${clamp1}`}>依頼者：{requester}</div>
      )}
      {monthVisit ? null : dual ? (
          <>
            {equipmentUnits.map((unit) =>
              unit.equipment_name || unit.inspection_type || (unit.facility_name ?? "").trim() ? (
                <div
                  key={`f-eq-${unit.unit_index}`}
                  className={`${gapTop} flex max-w-full flex-wrap items-start gap-x-1 text-[12px] text-slate-800 ${PLACE_TEXT}`}
                >
                  <span className="min-w-0 whitespace-normal break-words">
                    <span className="font-bold">{unit.unit_index}:</span>{" "}
                    {unit.inspection_type}
                  </span>
                  <EquipmentIdentityChip
                    facilityName={unit.facility_name ?? ""}
                    equipmentName={unit.equipment_name}
                    sizeClass="text-[10px]"
                  />
                  {unit.schedule_changed ? (
                    <span className="inline-flex max-w-full flex-wrap items-baseline text-[10px] font-bold text-green-800">
                      <span className="rounded bg-green-100 px-0.5">予定変更</span>
                      {unit.schedule_changed_reason?.trim() ? (
                        <span className="ml-1 truncate">{unit.schedule_changed_reason.trim()}</span>
                      ) : null}
                    </span>
                  ) : null}
                </div>
              ) : null
            )}
          </>
      ) : (
        !monthView &&
        (schedule.equipment_name || (equipmentUnits[0]?.facility_name ?? "").trim()) && (
          <div className={`${gapTop} flex max-w-full flex-wrap items-start gap-x-1 text-[13px] text-slate-800 ${PLACE_TEXT}`}>
            {(equipmentUnits[0]?.facility_name ?? "").trim() ? (
              <EquipmentIdentityChip
                facilityName={equipmentUnits[0]?.facility_name ?? ""}
                equipmentName={schedule.equipment_name}
                sizeClass="text-[10px]"
              />
            ) : schedule.equipment_name ? (
              <span className={clampSmall}>機器：{schedule.equipment_name}</span>
            ) : null}
            {equipmentUnits[0]?.schedule_changed ? (
              <span className="inline-flex max-w-full flex-wrap items-baseline text-[10px] font-bold text-green-800">
                <span className="rounded bg-green-100 px-0.5">予定変更</span>
                {equipmentUnits[0]?.schedule_changed_reason?.trim() ? (
                  <span className="ml-1 truncate">{equipmentUnits[0].schedule_changed_reason.trim()}</span>
                ) : null}
              </span>
            ) : null}
          </div>
        )
      )}
      {schedule.red_note && (
        <div className={`${gapTop} text-sm font-bold text-red-600 ${PLACE_TEXT} ${clampSmall}`}>{schedule.red_note}</div>
      )}
      {!monthVisit && !dual && (schedule.inspection_type || (!monthView && timeRange)) && (
        <div className={`${compact || monthView ? "mt-0.5" : "mt-1"} flex flex-wrap items-center gap-x-1.5 gap-y-0.5`}>
          {schedule.inspection_type && (
            <span
              className={
                monthView
                  ? `min-w-0 max-w-full text-[13px] font-bold text-slate-900 ${PLACE_TEXT} ${clamp1}`
                  : `min-w-0 max-w-full rounded bg-sky-700 px-1.5 text-[13px] font-bold text-white ${PLACE_TEXT} ${clamp1}`
              }
            >
              {schedule.inspection_type}
            </span>
          )}
          {!monthView && timeRange && <span className="text-[13px] text-slate-700">{timeRange}</span>}
        </div>
      )}
      {!monthView && dual && timeRange && (
        <div className={`${gapTop} text-[13px] text-slate-700 ${clamp1}`}>{timeRange}</div>
      )}
      {(sharedNames || (dual && hasSeparateUnitMembers)) && (
      <div className={`${compact || monthView ? "mt-0.5" : "mt-1"} text-sm font-bold text-slate-900 ${PLACE_TEXT} ${clamp2}`}>
        {dual && hasSeparateUnitMembers ? (
          <>
            {sharedNames ? <span className="block">共通：{sharedNames}</span> : null}
            {equipmentUnits.map((unit, index) => {
              if (index === 0 || unit.member_ids.length === 0) return null;
              const names = unit.member_ids
                .map((id) => memberById.get(id))
                .filter((name): name is string => Boolean(name))
                .join("・");
              if (!names) return null;
              return (
                <span key={`mem-${unit.unit_index}`} className="block">
                  {unit.unit_index}担当：{names}
                </span>
              );
            })}
          </>
        ) : (
          <>担当：{sharedNames}</>
        )}
      </div>
      )}
    </div>
  );

  return (
    <div
      className="group relative shrink-0"
      style={{
        width: width + dualPadRight,
        paddingTop: dualPadTop,
        paddingRight: dualPadRight,
        zIndex: connected ? 2 : undefined,
      }}
    >
      {dual && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute flex flex-col overflow-hidden border shadow-sm ${radiusClass} ${backTone}`}
          style={{
            top: 0,
            right: 0,
            bottom: dualOffset,
            left: dualPadRight,
            zIndex: 0,
            backgroundColor: factoryBackground ?? monthPaint?.background,
            borderColor: monthPaint?.border,
          }}
        >
          <span
            className={`flex shrink-0 items-center justify-center px-0.5 text-center font-bold leading-none ${
              monthPaint ? "text-black" : "text-sky-950"
            }`}
            style={{ height: dualLabelBand, fontSize: dualLabelSize }}
          >
            {multiLabel}
          </span>
        </span>
      )}
      <button
        type="button"
        onClick={onOpen}
        style={{
          width,
          minHeight: salesMinHeight > 48 ? salesMinHeight : undefined,
          backgroundColor: factoryBackground ?? (monthPaint ? monthPaint.background : softBg),
          color: monthPaint ? "#111111" : undefined,
          borderLeftWidth: compact ? 2 : connected ? 3 : 4,
          borderTopWidth: span === "mid" || span === "end" ? 0 : connected ? 4 : undefined,
          borderBottomWidth: span === "start" || span === "mid" ? 0 : undefined,
          borderTopColor: monthPaint
            ? monthPaint.border
            : span === "start" || span === "solo"
              ? accent
              : undefined,
          borderLeftColor: monthPaint ? monthPaint.border : connected ? accent : undefined,
          borderRightColor: monthPaint ? monthPaint.border : undefined,
          borderBottomColor:
            monthPaint && (span === "end" || span === "solo") ? monthPaint.border : undefined,
        }}
        className={`relative z-[1] flex h-full min-h-[3rem] overflow-visible border text-left shadow-sm transition ${radiusClass} ${frontTone} ${
          selected ? "outline outline-2 outline-blue-600" : ""
        }`}
      >
        {bridge}
        {schedule.case_owner && showHeader && (
          <span className="absolute right-0.5 top-0.5 z-10">
            <CaseOwnerStamp name={schedule.case_owner} boxPx={stampBox} />
          </span>
        )}
        {schedule.schedule_changed && showHeader && !equipmentUnits.some((unit) => unit.schedule_changed) && (
          <ScheduleChangedMark
            changed
            reason={schedule.schedule_changed_reason}
            className="absolute right-0.5 z-10"
            style={{ top: stampBox ? stampBox + 4 : 2 }}
          />
        )}
        {(monthBadge || partsBadge) && showHeader && (
          <span className="absolute right-0.5 top-0.5 z-10 flex flex-col items-end gap-0.5">
            {monthBadge && (
              <span className="rounded bg-blue-100 px-0.5 text-[10px] font-bold text-blue-900">{monthBadge}</span>
            )}
            {partsBadge && (
              <span className="rounded bg-orange-100 px-0.5 text-[10px] font-bold text-orange-900">{partsBadge}</span>
            )}
          </span>
        )}
        {body}
        {schedule.sales_completed && <SalesCompleteStamp cardWidth={width} />}
        {salesNone && <SalesNoneStamp cardWidth={width} />}
      </button>
      {onCopy && !schedule.display_only && (
        <button
          type="button"
          aria-label="この予定をコピー"
          onClick={(event) => {
            event.stopPropagation();
            onCopy();
          }}
          className="pointer-events-none absolute bottom-0.5 left-0.5 z-20 flex h-6 items-center justify-center rounded border border-blue-700 bg-white px-1 text-[10px] font-bold leading-none text-blue-800 opacity-0 shadow [@media(hover:hover)]:group-hover:pointer-events-auto [@media(hover:hover)]:group-hover:opacity-100"
        >
          コピー
        </button>
      )}
    </div>
  );
});
