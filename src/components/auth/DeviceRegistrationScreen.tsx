"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AdminLogoTap, CompanyLogoMark } from "@/components/admin/AdminLogoTap";
import type { DeviceType, OwnershipType } from "@/lib/device-auth/types";

function newIdempotencyKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `reg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const LOCK_FONT =
  '"Hiragino Maru Gothic ProN", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", sans-serif';

type ExtensionInfo = {
  extension: string;
  displayName: string | null;
  kind: "fixed" | "free_name";
};

export type DeviceRegistrationInitialValues = {
  ownershipType?: OwnershipType;
  externalLineNumber?: string;
  deviceLabel?: string;
  deviceType?: DeviceType;
  registrationCode?: string;
};

type DeviceRegistrationScreenProps = {
  onRegistered: () => void;
  initialValues?: DeviceRegistrationInitialValues;
};

function digitsOnly(value: string): string {
  return value.replace(/[^\d]/g, "");
}

export function DeviceRegistrationScreen({
  onRegistered,
  initialValues,
}: DeviceRegistrationScreenProps) {
  const [ownershipType, setOwnershipType] = useState<OwnershipType>(
    initialValues?.ownershipType ?? "personal"
  );
  const [externalLineNumber, setExternalLineNumber] = useState(
    initialValues?.externalLineNumber ?? ""
  );
  const [personalDisplayName, setPersonalDisplayName] = useState("");
  const [deviceType, setDeviceType] = useState<DeviceType>(
    initialValues?.deviceType ?? "smartphone"
  );
  const [deviceLabel, setDeviceLabel] = useState(initialValues?.deviceLabel ?? "");
  const [registrationCode, setRegistrationCode] = useState(
    initialValues?.registrationCode ?? ""
  );
  const [extensions, setExtensions] = useState<ExtensionInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idempotencyKeyRef = useRef(newIdempotencyKey());

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/auth/device/extensions", {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = (await res.json()) as { extensions?: ExtensionInfo[] };
        if (!cancelled) setExtensions(data.extensions ?? []);
      } catch {
        // マスタ取得失敗時はサーバー側検証に任せる
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const lineDigits = useMemo(
    () => digitsOnly(externalLineNumber),
    [externalLineNumber]
  );

  const matched = useMemo(
    () => extensions.find((e) => e.extension === lineDigits) ?? null,
    [extensions, lineDigits]
  );

  const isFreeName = matched?.kind === "free_name";
  const autoName = matched && matched.kind === "fixed" ? matched.displayName : null;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/device/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify({
          ownershipType,
          externalLineNumber:
            ownershipType === "personal" ? lineDigits : undefined,
          personalDisplayName:
            ownershipType === "personal" && isFreeName
              ? personalDisplayName
              : undefined,
          deviceType,
          deviceLabel: ownershipType === "shared" ? deviceLabel : undefined,
          registrationCode,
          idempotencyKey: idempotencyKeyRef.current,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "登録できませんでした。入力内容を確認してください。");
        setSubmitting(false);
        // 失敗時のみ新しいキー（成功時は画面遷移、連打は同一キーで conflict）
        if (res.status !== 409) {
          idempotencyKeyRef.current = newIdempotencyKey();
        }
        return;
      }
      onRegistered();
    } catch {
      setError("通信エラーが発生しました。時間をおいてもう一度お試しください。");
      setSubmitting(false);
    }
  };

  return (
    <main
      className="flex min-h-screen-safe w-full flex-col items-center justify-center px-4 py-8"
      style={{
        fontFamily: LOCK_FONT,
        minHeight: "100vh",
        background:
          "radial-gradient(ellipse at 50% 42%, #fffefa 0%, #fcf9f2 55%, #f5efe1 100%)",
        color: "#3f382f",
      }}
    >
      <div className="mb-4">
        <AdminLogoTap>
          <CompanyLogoMark compact />
        </AdminLogoTap>
      </div>
      <div className="w-full max-w-md">
        <header className="mb-6 text-center">
          <p className="text-xl font-bold text-[#5a4e3f] sm:text-2xl">はじめまして！</p>
          <h1 className="mt-2 text-lg font-bold leading-snug text-[#3a3127] sm:text-xl">
            初回のみ、利用端末の登録をお願いします。
          </h1>
        </header>

        <form
          method="post"
          action="#"
          onSubmit={handleSubmit}
          className="flex flex-col gap-4"
        >
          <fieldset className="flex flex-col gap-2">
            <legend className="text-base font-bold">利用区分</legend>
            <label className="flex items-center gap-2 text-base">
              <input
                type="radio"
                name="ownership"
                checked={ownershipType === "personal"}
                onChange={() => setOwnershipType("personal")}
                disabled={submitting}
              />
              個人端末
            </label>
            <label className="flex items-center gap-2 text-base">
              <input
                type="radio"
                name="ownership"
                checked={ownershipType === "shared"}
                onChange={() => setOwnershipType("shared")}
                disabled={submitting}
              />
              会社の共用端末
            </label>
          </fieldset>

          {ownershipType === "personal" ? (
            <>
              <label className="flex flex-col gap-1 text-base font-bold">
                内線番号
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={externalLineNumber}
                  onChange={(e) => setExternalLineNumber(digitsOnly(e.target.value))}
                  disabled={submitting}
                  className="min-h-12 rounded-xl border-2 border-[#d5cbb8] bg-white px-3 text-lg font-normal"
                  required
                />
              </label>
              <p className="text-sm font-bold text-[#6b5e4e]">
                内線番号がない方は 55 を入力してください。
              </p>
              {autoName && (
                <p className="rounded-xl border border-[#d5cbb8] bg-[#fffdf8] px-3 py-3 text-base font-bold">
                  氏名: {autoName}
                </p>
              )}
              {isFreeName && (
                <label className="flex flex-col gap-1 text-base font-bold">
                  氏名（必須）
                  <input
                    type="text"
                    autoComplete="off"
                    value={personalDisplayName}
                    onChange={(e) => setPersonalDisplayName(e.target.value)}
                    disabled={submitting}
                    className="min-h-12 rounded-xl border-2 border-[#d5cbb8] bg-white px-3 text-lg font-normal"
                    required
                  />
                </label>
              )}
              {lineDigits && !matched && (
                <p className="text-sm font-bold text-[#9f3a38]">
                  この内線番号は登録マスタにありません。
                </p>
              )}
            </>
          ) : (
            <label className="flex flex-col gap-1 text-base font-bold">
              端末の管理用名称
              <input
                type="text"
                autoComplete="off"
                value={deviceLabel}
                onChange={(e) => setDeviceLabel(e.target.value)}
                disabled={submitting}
                placeholder="例: 倉庫iPad 1号機"
                className="min-h-12 rounded-xl border-2 border-[#d5cbb8] bg-white px-3 text-lg font-normal"
                required
              />
            </label>
          )}

          <label className="flex flex-col gap-1 text-base font-bold">
            端末の種類
            <select
              value={deviceType}
              onChange={(e) => setDeviceType(e.target.value as DeviceType)}
              disabled={submitting}
              className="min-h-12 rounded-xl border-2 border-[#d5cbb8] bg-white px-3 text-lg font-normal"
            >
              <option value="smartphone">スマートフォン</option>
              <option value="tablet">タブレット</option>
              <option value="pc">パソコン</option>
              <option value="other">その他</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-base font-bold">
            登録用認証コード
            <input
              type="text"
              autoComplete="one-time-code"
              value={registrationCode}
              onChange={(e) => setRegistrationCode(e.target.value)}
              disabled={submitting}
              className="min-h-12 rounded-xl border-2 border-[#d5cbb8] bg-white px-3 text-lg font-normal tracking-widest"
              required
            />
          </label>

          {error && (
            <p className="text-base font-bold text-[#9f3a38]" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mt-2 min-h-14 rounded-full bg-[#6d8764] text-lg font-bold text-white shadow-sm transition hover:bg-[#5c7454] disabled:opacity-60"
          >
            {submitting ? "登録中…" : "端末を登録する"}
          </button>
        </form>
      </div>
    </main>
  );
}
