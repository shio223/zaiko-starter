"use client";

import { useState } from "react";
import { AdminLogoTap, CompanyLogoMark } from "@/components/admin/AdminLogoTap";

const LOCK_FONT =
  '"Hiragino Maru Gothic ProN", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", sans-serif';

type PasswordUnlockScreenProps = {
  onUnlocked: (unlockToken: string) => void;
};

/**
 * イラスト解除を5回失敗したあとのフォールバック。
 * 既存の業務用 ID・パスワード（Supabase Auth）を使用する。
 * 成功しても端末に Auth Cookie は残さない（サーバー側で保証）。
 */
export function PasswordUnlockScreen({ onUnlocked }: PasswordUnlockScreenProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/device/unlock-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify({
          email: email.trim(),
          password,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        unlockToken?: string;
        error?: string;
      };
      if (!res.ok || !data.unlockToken) {
        setError(data.error ?? "IDまたはパスワードが正しくありません。");
        setSubmitting(false);
        return;
      }
      setPassword("");
      onUnlocked(data.unlockToken);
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
          <p className="text-xl font-bold text-[#5a4e3f] sm:text-2xl">確認が必要です</p>
          <h1 className="mt-2 text-lg font-bold leading-snug text-[#3a3127] sm:text-xl">
            業務用のIDとパスワードを入力してください。
          </h1>
        </header>

        <form
          method="post"
          action="#"
          onSubmit={handleSubmit}
          className="flex flex-col gap-4"
        >
          <label className="flex flex-col gap-1 text-base font-bold">
            ID（メールアドレス）
            <input
              type="email"
              name="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={submitting}
              required
              className="min-h-12 rounded-xl border-2 border-[#d5cbb8] bg-white px-3 text-lg font-normal"
            />
          </label>

          <label className="flex flex-col gap-1 text-base font-bold">
            パスワード
            <div className="flex gap-2">
              <input
                type={showPassword ? "text" : "password"}
                name="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
                required
                className="min-h-12 flex-1 rounded-xl border-2 border-[#d5cbb8] bg-white px-3 text-lg font-normal"
              />
              <button
                type="button"
                className="min-h-12 rounded-xl border-2 border-[#d5cbb8] bg-white px-3 text-sm font-bold text-[#5a4e3f]"
                onClick={() => setShowPassword((v) => !v)}
                disabled={submitting}
                aria-pressed={showPassword}
              >
                {showPassword ? "非表示" : "表示"}
              </button>
            </div>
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
            {submitting ? "確認中…" : "解除する"}
          </button>
        </form>
      </div>
    </main>
  );
}
