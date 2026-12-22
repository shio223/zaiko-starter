export const TOUCH_HOLD_MS = 450;
export const TOUCH_SCROLL_SLOP = 12;
export const MOUSE_DRAG_SLOP = 6;

/** 長押し成立後の指の移動。成立前は通常スクロールを残す。 */
export type LaneDragSession = {
  scheduleId: string;
  seriesId: string | null;
  date: string;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  touch: boolean;
  active: boolean;
};

export type LaneDragEffect =
  | { type: "none" }
  | { type: "scroll" }
  | { type: "activate"; session: LaneDragSession }
  | { type: "move"; session: LaneDragSession; preventScroll: boolean }
  | { type: "finish"; session: LaneDragSession; x: number; y: number }
  | { type: "cancel"; session: LaneDragSession | null };

export type LaneDragEvent =
  | { type: "pointermove"; pointerId: number; x: number; y: number }
  | { type: "pointerup"; pointerId: number; x: number; y: number }
  | { type: "pointercancel"; pointerId: number }
  | { type: "touchmove"; x: number; y: number }
  | { type: "touchend"; x: number; y: number }
  | { type: "touchcancel" }
  | { type: "hold" };

export function distance(session: LaneDragSession, x: number, y: number): number {
  const dx = x - session.startX;
  const dy = y - session.startY;
  return Math.sqrt(dx * dx + dy * dy);
}

export function moved(session: LaneDragSession, x: number, y: number): LaneDragSession {
  return { ...session, lastX: x, lastY: y };
}

export function activate(session: LaneDragSession, x: number, y: number): LaneDragSession {
  return { ...moved(session, x, y), active: true };
}

/**
 * 長押し成立後の移動判定。
 * Safari は指を動かし始めた瞬間に pointercancel を出すことがある。
 * その場合でもタッチ移動は続け、指を離した位置で確定する。
 */
export function reduceLaneDrag(
  session: LaneDragSession | null,
  event: LaneDragEvent
): { session: LaneDragSession | null; effect: LaneDragEffect } {
  if (event.type === "hold") {
    if (!session || !session.touch || session.active) return { session, effect: { type: "none" } };
    const next = activate(session, session.lastX, session.lastY);
    return { session: next, effect: { type: "activate", session: next } };
  }

  if (!session) return { session: null, effect: { type: "none" } };

  if (event.type === "pointercancel") {
    if (session.touch && session.active) {
      return { session, effect: { type: "none" } };
    }
    return { session: null, effect: { type: "cancel", session } };
  }

  if (event.type === "touchcancel") {
    return { session: null, effect: { type: "cancel", session } };
  }

  if (event.type === "pointermove") {
    if (event.pointerId !== session.pointerId) {
      return { session, effect: { type: "none" } };
    }
    if (!session.active) {
      const movedBy = distance(session, event.x, event.y);
      if (session.touch) {
        if (movedBy > TOUCH_SCROLL_SLOP) return { session: null, effect: { type: "scroll" } };
        return { session: moved(session, event.x, event.y), effect: { type: "none" } };
      }
      if (movedBy < MOUSE_DRAG_SLOP) {
        return { session: moved(session, event.x, event.y), effect: { type: "none" } };
      }
      const next = activate(session, event.x, event.y);
      return { session: next, effect: { type: "activate", session: next } };
    }
    const next = moved(session, event.x, event.y);
    return {
      session: next,
      effect: { type: "move", session: next, preventScroll: session.touch },
    };
  }

  if (event.type === "touchmove") {
    if (!session.touch) return { session, effect: { type: "none" } };
    if (!session.active) {
      if (distance(session, event.x, event.y) > TOUCH_SCROLL_SLOP) {
        return { session: null, effect: { type: "scroll" } };
      }
      return { session: moved(session, event.x, event.y), effect: { type: "none" } };
    }
    const next = moved(session, event.x, event.y);
    return { session: next, effect: { type: "move", session: next, preventScroll: true } };
  }

  if (event.type === "pointerup") {
    if (event.pointerId !== session.pointerId) return { session, effect: { type: "none" } };
    const active = session.active;
    const finished = moved(session, event.x, event.y);
    return {
      session: null,
      effect: active
        ? { type: "finish", session: finished, x: event.x, y: event.y }
        : { type: "none" },
    };
  }

  if (!session.touch) return { session, effect: { type: "none" } };
  const active = session.active;
  const x = event.x;
  const y = event.y;
  return {
    session: null,
    effect: active ? { type: "finish", session: moved(session, x, y), x, y } : { type: "none" },
  };
}
