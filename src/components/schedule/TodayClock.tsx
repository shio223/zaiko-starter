"use client";

import { useEffect, useState } from "react";
import { formatJstHm } from "@/lib/utils/schedule-date";

function msUntilNextMinute(now: Date): number {
  return 60000 - (now.getSeconds() * 1000 + now.getMilliseconds());
}

/** 今日の配置の現在時刻。通信せず、端末の時計だけで毎分更新する。 */
export function TodayClock({ alwaysOn }: { alwaysOn: boolean }) {
  const [hm, setHm] = useState<string | null>(null);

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
      className={`today-clock${alwaysOn ? " today-clock-always" : ""}`}
      aria-live="off"
      aria-label={`現在時刻 ${text}`}
    >
      {text.split("").map((char, index) => (
        <span
          key={`${char}-${index}`}
          className={char === ":" ? "today-clock-colon" : "today-clock-digit"}
        >
          {char}
        </span>
      ))}
    </p>
  );
}
