"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CompanyLogoMark } from "@/components/admin/AdminLogoTap";

const FONT =
  '"Hiragino Kaku Gothic ProN", "Hiragino Sans", "Meiryo", "Yu Gothic UI", sans-serif';

export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "ログインに失敗しました。");
        setSubmitting(false);
        return;
      }
      router.replace("/admin/devices");
      router.refresh();
    } catch {
      setError("通信エラーが発生しました。");
      setSubmitting(false);
    }
  };

  return (
    <main
      className="flex min-h-screen-safe items-center justify-center px-4 py-8"
      style={{
        fontFamily: FONT,
        minHeight: "100vh",
        background: "linear-gradient(180deg, #f4f7fb 0%, #e8eef6 100%)",
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-[#c5d0de] bg-white p-6 shadow-sm">
        <div className="mb-5 flex flex-col items-center gap-2">
          <CompanyLogoMark />
          <h1 className="text-xl font-bold text-[#1e3a5f]">管理者ログイン</h1>
          <p className="text-sm text-[#5a6b7d]">端末管理・お知らせ配信</p>
        </div>
        <form
          onSubmit={handleSubmit}
          className="flex flex-col gap-3"
          noValidate={false}
        >
          <label className="flex flex-col gap-1 text-sm font-bold text-[#334155]">
            ID（メールアドレス）
            <input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              disabled={submitting}
              className="min-h-11 rounded-lg border border-[#cbd5e1] px-3 text-base font-normal"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm font-bold text-[#334155]">
            パスワード
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              disabled={submitting}
              className="min-h-11 rounded-lg border border-[#cbd5e1] px-3 text-base font-normal"
            />
          </label>
          {error && (
            <p className="text-sm font-bold text-[#b91c1c]" role="alert">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="mt-2 min-h-12 rounded-lg bg-[#1e40af] text-base font-bold text-white disabled:opacity-60"
          >
            {submitting ? "確認中…" : "ログイン"}
          </button>
        </form>
      </div>
    </main>
  );
}
