"use client";

import { useEffect, useState } from "react";
import { formatJstHm } from "@/lib/utils/schedule-date";

function msUntilNextMinute(now: Date): number {
  return 60000 - (now.getSeconds() * 1000 + now.getMilliseconds());
}

function canUseGlassClock(): boolean {
  if (typeof document === "undefined") return false;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (!svg || typeof svg.createSVGRect !== "function") return false;
  const probe = document.createElement("span");
  probe.style.cssText = "background-clip:text;-webkit-background-clip:text;";
  return probe.style.webkitBackgroundClip === "text" || probe.style.backgroundClip === "text";
}

function GlassGlyph({ char, colon }: { char: string; colon: boolean }) {
  return (
    <svg
      className={colon ? "today-clock-glyph today-clock-glyph-colon" : "today-clock-glyph"}
      viewBox={colon ? "0 0 18 56" : "0 0 36 56"}
      aria-hidden="true"
      focusable="false"
    >
      <text
        className="today-clock-glyph-shadow"
        x={colon ? 9 : 18}
        y="42.6"
        textAnchor="middle"
      >
        {char}
      </text>
      <text
        className="today-clock-glyph-face"
        x={colon ? 9 : 18}
        y="42"
        textAnchor="middle"
      >
        {char}
      </text>
    </svg>
  );
}

/** 今日の配置の現在時刻。通信せず、端末の時計だけで毎分更新する。 */
export function TodayClock({ alwaysOn }: { alwaysOn: boolean }) {
  const [hm, setHm] = useState<string | null>(null);
  const [glass, setGlass] = useState(false);

  useEffect(() => {
    setGlass(canUseGlassClock());
  }, []);

  useEffect(() => {
    let timer = 0;
    const tick = () => {
      setHm(formatJstHm(new Date()));
    };
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        tick();
        arm();
      }, msUntilNextMinute(new Date()));
    };
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      tick();
      arm();
    };

    tick();
    arm();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("focus", wake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("focus", wake);
    };
  }, []);

  const text = hm ?? "--:--";
  return (
    <p
      className={`today-clock${alwaysOn ? " today-clock-always" : ""}${glass ? " today-clock-glass" : ""}`}
      aria-live="off"
      aria-label={`現在時刻 ${text}`}
    >
      {glass ? (
        <svg className="today-clock-defs" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id="todayClockFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#eef4f7" />
              <stop offset="0.24" stopColor="#7f97a6" />
              <stop offset="0.58" stopColor="#3d5566" />
              <stop offset="1" stopColor="#c3ced6" />
            </linearGradient>
            <linearGradient id="todayClockEdge" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#ffffff" />
              <stop offset="0.4" stopColor="#6d8494" />
              <stop offset="1" stopColor="#243744" />
            </linearGradient>
            <filter id="todayClockSoft" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur in="SourceAlpha" stdDeviation="0.45" result="blur" />
              <feOffset in="blur" dx="0" dy="0.6" result="offset" />
              <feFlood floodColor="#4d6474" floodOpacity="0.22" result="flood" />
              <feComposite in="flood" in2="offset" operator="in" result="shadow" />
              <feMerge>
                <feMergeNode in="shadow" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
        </svg>
      ) : null}
      {text.split("").map((char, index) => {
        const colon = char === ":";
        return (
          <span
            key={`${char}-${index}`}
            className={colon ? "today-clock-colon" : "today-clock-digit"}
          >
            <span className="today-clock-fallback" aria-hidden={glass ? true : undefined}>
              {char}
            </span>
            {glass ? <GlassGlyph char={char} colon={colon} /> : null}
          </span>
        );
      })}
    </p>
  );
}
