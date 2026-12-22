import { reduceLaneDrag, type LaneDragSession } from "../src/lib/schedule/month-lane-pointer.ts";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function session(partial: Partial<LaneDragSession> = {}): LaneDragSession {
  return {
    scheduleId: "a",
    seriesId: null,
    date: "2026-12-01",
    pointerId: 1,
    startX: 100,
    startY: 200,
    lastX: 100,
    lastY: 200,
    touch: true,
    active: false,
    ...partial,
  };
}

const held = reduceLaneDrag(session(), { type: "hold" });
assert(held.effect.type === "activate" && held.session?.active === true, "長押しで移動を始める");

const cancelled = reduceLaneDrag(held.session, { type: "pointercancel", pointerId: 1 });
assert(cancelled.session?.active === true && cancelled.effect.type === "none", "成立後のpointercancelでは移動を切らない");

const moved = reduceLaneDrag(cancelled.session, { type: "touchmove", x: 180, y: 204 });
assert(moved.effect.type === "move" && moved.effect.preventScroll, "成立後のtouchmoveはスクロールを止めて追従する");
assert(moved.session?.lastX === 180, "指のX座標を保持する");

const finished = reduceLaneDrag(moved.session, { type: "touchend", x: 180, y: 204 });
assert(finished.effect.type === "finish" && finished.effect.x === 180, "指を離した位置で確定する");
assert(finished.session === null, "確定後はドラッグを終える");

const early = reduceLaneDrag(session(), { type: "touchmove", x: 140, y: 200 });
assert(early.effect.type === "scroll" && early.session === null, "長押し前の移動はスクロールを優先する");

const beforeCancel = reduceLaneDrag(session(), { type: "pointercancel", pointerId: 1 });
assert(beforeCancel.effect.type === "cancel", "成立前のpointercancelは並び替えを始めない");

const mouse = reduceLaneDrag(session({ touch: false }), {
  type: "pointermove",
  pointerId: 1,
  x: 110,
  y: 200,
});
assert(mouse.effect.type === "activate", "PCは6px以上で従来どおりドラッグを始める");

const interrupted = reduceLaneDrag(held.session, { type: "touchcancel" });
assert(interrupted.effect.type === "cancel" && interrupted.session === null, "タッチ中断では元の位置に戻す");

console.log("verify-month-lane-pointer: ok");
