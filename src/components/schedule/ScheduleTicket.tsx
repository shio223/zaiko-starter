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
import { seriesAccent, seriesLabel, seriesSoftBackground } from "@/lib/schedule/series-display";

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
};

const PLACE_TICKET_COLORS: Record<Exclude<ScheduleEntryType, "visit">, string> = {
  office: "border-emerald-300 bg-emerald-50 text-emerald-900",
  off: "border-slate-300 bg-slate-100 text-slate-700",
  exam: "border-violet-300 bg-violet-100 text-violet-900",
  training: "border-sky-300 bg-sky-100 text-sky-900",
  other: "border-amber-300 bg-amber-50 text-amber-950",
};

/** この幅（px）以上は、これまでと同じ大きさ（等倍）。これより狭いときは、カード全体を縮小する */
const FULL_SIZE_WIDTH = 150;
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
export function ticketScaleFor(width: number): TicketScale {
  const scale = Math.min(1, Math.max(MIN_SCALE, width / FULL_SIZE_WIDTH));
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
 * 幅が狭いときはカード全体（文字・行間・余白・作業内容ラベル）を縮小し、各項目の行数を制限して
 * 縦長にならないようにする。入りきらない文字は「…」で省略し、カードを押すと全文を確認できる。
 * 同じ日のカードは横並びで高さがそろう（親が items-stretch）。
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
}: ScheduleTicketProps) {
  const names = members.map((member) => member.name).join("・");
  const timeRange = formatTimeRange(schedule.start_time, schedule.end_time);
  const requester = scheduleRequesterNote(schedule);
  const { scale, designWidth, compact } = ticketScaleFor(width);

  // 縮小時は項目ごとに行数を制限する（超えた分は「…」）。等倍のときは制限しない
  const clamp1 = compact ? "line-clamp-1" : "";
  const clamp2 = compact ? "line-clamp-2" : "";
  // かなり小さいとき（幅が約90px未満）は、機器・赤文字メモも1行までにして、正方形に近づける
  const clampSmall = compact ? (scale < 0.6 ? "line-clamp-1" : "line-clamp-2") : "";
  const gapTop = compact ? "mt-px" : "mt-0.5";

  // zoom は見た目だけでなく、レイアウト上の大きさも縮める（高さもカード幅に連動して小さくなる）
  const innerStyle = {
    zoom: scale,
    width: designWidth,
    padding: compact ? "4px 5px" : "6px 8px",
    lineHeight: compact ? 1.2 : 1.3,
  } as const;

  const seriesText = showHeader ? seriesLabel(schedule) : null;
  const stampBox =
    schedule.case_owner && showHeader ? stampBoxForTicketWidth(width, boardWidth) : 0;
  const stampPad = stampBox ? Math.ceil(stampBox / scale) + 4 : 0;
  const connected = span !== "solo";
  const softBg = connected ? seriesSoftBackground(schedule.series_id) ?? undefined : undefined;
  const accent = seriesAccent(schedule.series_id) ?? "#94a3b8";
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
          backgroundColor: softBg,
          borderLeft: `3px solid ${accent}`,
          zIndex: 3,
        }}
      />
    ) : null;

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
        }`}
      >
        {bridge}
        {schedule.case_owner && showHeader && (
          <span className="absolute right-0.5 top-0.5 z-10">
            <CaseOwnerStamp name={schedule.case_owner} boxPx={stampBox} />
          </span>
        )}
        <div style={{ ...innerStyle, paddingRight: stampPad || innerStyle.padding }} className="min-w-0 overflow-hidden">
          {showHeader && (
            <div className={`text-[15px] font-bold ${PLACE_TEXT} ${clamp2}`}>
              {schedule.is_tentative && (
                <span className="mr-0.5 inline-block rounded border border-orange-400 bg-amber-100 px-0.5 text-[11px] font-bold text-orange-800">仮</span>
              )}
              {schedule.entry_type === "other"
                ? `${scheduleTitle(schedule)}：${names || "—"}`
                : `${SCHEDULE_ENTRY_TYPE_LABELS[schedule.entry_type]}：${names || "—"}`}
            </div>
          )}
          {seriesText && (
            <div
              className={`mt-0.5 text-[12px] font-bold text-slate-700 ${clamp1}`}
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
          {timeRange && <div className={`mt-0.5 text-[13px] text-slate-600 ${clamp1}`}>{timeRange}</div>}
          {!showHeader && names && (
            <div className={`mt-0.5 text-sm font-bold text-slate-900 ${PLACE_TEXT} ${clamp2}`}>
              担当：{names}
            </div>
          )}
        </div>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      style={{
        width,
        backgroundColor: softBg,
        borderLeftWidth: compact ? 2 : connected ? 3 : 4,
        borderTopWidth: span === "mid" || span === "end" ? 0 : connected ? 4 : undefined,
        borderBottomWidth: span === "start" || span === "mid" ? 0 : undefined,
        borderTopColor: span === "start" || span === "solo" ? accent : undefined,
        borderLeftColor: connected ? accent : undefined,
        zIndex: connected ? 2 : undefined,
      }}
      className={`relative flex h-full min-h-[3rem] shrink-0 overflow-visible border text-left shadow-sm transition ${radiusClass} ${visitToneClass(schedule)}`}
    >
      {bridge}
      {schedule.case_owner && showHeader && (
        <span className="absolute right-0.5 top-0.5 z-10">
          <CaseOwnerStamp name={schedule.case_owner} boxPx={stampBox} />
        </span>
      )}
      <div style={{ ...innerStyle, paddingRight: stampPad ? stampPad : undefined }} className="min-w-0 overflow-hidden">
        {showHeader && (
          <div className={`text-[15px] font-bold text-slate-900 ${PLACE_TEXT} ${clamp2}`}>
            {schedule.is_tentative && (
              <span className="mr-0.5 inline-block rounded border border-orange-400 bg-amber-100 px-0.5 text-[11px] font-bold text-orange-800">仮</span>
            )}
            {scheduleTitle(schedule)}
          </div>
        )}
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
        {showHeader && requester && (
          <div className={`${gapTop} text-[13px] text-slate-600 ${PLACE_TEXT} ${clamp1}`}>依頼者：{requester}</div>
        )}
        {schedule.equipment_name && (
          <div className={`${gapTop} text-[13px] text-slate-800 ${PLACE_TEXT} ${clampSmall}`}>
            機器：{schedule.equipment_name}
          </div>
        )}
        {schedule.red_note && (
          <div className={`${gapTop} text-sm font-bold text-red-600 ${PLACE_TEXT} ${clampSmall}`}>{schedule.red_note}</div>
        )}
        {(schedule.inspection_type || timeRange) && (
          <div className={`${compact ? "mt-0.5" : "mt-1"} flex flex-wrap items-center gap-x-1.5 gap-y-0.5`}>
            {schedule.inspection_type && (
              <span
                className={`min-w-0 max-w-full rounded bg-sky-700 px-1.5 text-[13px] font-bold text-white ${PLACE_TEXT} ${clamp1}`}
              >
                {schedule.inspection_type}
              </span>
            )}
            {timeRange && <span className="text-[13px] text-slate-700">{timeRange}</span>}
          </div>
        )}
        <div className={`${compact ? "mt-0.5" : "mt-1"} text-sm font-bold text-slate-900 ${PLACE_TEXT} ${clamp2}`}>
          担当：{names || "未定"}
        </div>
      </div>
    </button>
  );
});
