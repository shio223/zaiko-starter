"use client";

import { useEffect } from "react";

/**
 * Edge 83 / 古い Chromium 向けの最小クライアント互換処理
 * - flex gap 非対応検出 → html.no-flex-gap（CSS フォールバック用）
 * - String.prototype.replaceAll polyfill
 * - 可能なら crypto.randomUUID の簡易フォールバック
 */
function detectFlexGapSupport(): boolean {
  if (typeof document === "undefined") return true;
  try {
    const flex = document.createElement("div");
    flex.style.display = "flex";
    flex.style.flexDirection = "column";
    flex.style.rowGap = "1px";
    flex.appendChild(document.createElement("div"));
    flex.appendChild(document.createElement("div"));
    document.documentElement.appendChild(flex);
    const supported = flex.scrollHeight === 1;
    document.documentElement.removeChild(flex);
    return supported;
  } catch {
    return false;
  }
}

function installReplaceAllPolyfill() {
  if (typeof String.prototype.replaceAll === "function") return;
  String.prototype.replaceAll = function replaceAll(search, replacement) {
    if (Object.prototype.toString.call(search) === "[object RegExp]") {
      const re = search as RegExp;
      if (!re.global) {
        throw new TypeError("replaceAll with RegExp requires global flag");
      }
      return this.replace(re, replacement as string);
    }
    const target = String(search);
    return this.split(target).join(String(replacement));
  };
}

function installRandomUUIDPolyfill() {
  if (typeof crypto === "undefined") return;
  if (typeof crypto.randomUUID === "function") return;
  try {
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      writable: true,
      value: function randomUUID() {
        const bytes = new Uint8Array(16);
        if (typeof crypto.getRandomValues === "function") {
          crypto.getRandomValues(bytes);
        } else {
          for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      },
    });
  } catch {
    // defineProperty 不可環境は無視（呼び出し側に既存フォールバックあり）
  }
}

export function LegacyBrowserCompat() {
  useEffect(() => {
    installReplaceAllPolyfill();
    installRandomUUIDPolyfill();

    if (!detectFlexGapSupport()) {
      document.documentElement.classList.add("no-flex-gap");
    } else {
      document.documentElement.classList.remove("no-flex-gap");
    }
  }, []);

  return null;
}
