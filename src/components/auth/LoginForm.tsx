"use client";

import { useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { getSafeRedirectPath } from "@/lib/auth/safe-redirect";
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";
import { isSupabaseConfigured } from "@/lib/supabase/env";

const LOGIN_FONT =
  '"Hiragino Kaku Gothic ProN", "Hiragino Sans", "Meiryo", "Yu Gothic UI", sans-serif';

function mapAuthErrorMessage(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("invalid login credentials")) {
    return "メールアドレスまたはパスワードが正しくありません。";
  }
  if (lower.includes("email not confirmed")) {
    return "メールアドレスの確認が完了していません。確認メールをご確認ください。";
  }
  if (lower.includes("too many requests")) {
    return "しばらく時間をおいてから再度お試しください。";
  }
  return "ログインに失敗しました。入力内容をご確認ください。";
}

function mapQueryError(code: string | null): string | null {
  if (code === "not_allowed") {
    return "このアカウントは利用が許可されていません。管理者に連絡してください。";
  }
  if (code === "check_failed") {
    return "利用許可の確認に失敗しました。時間をおいて再度ログインしてください。";
  }
  return null;
}

export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = useMemo(
    () => getSafeRedirectPath(searchParams.get("next")),
    [searchParams]
  );
  const initialError = useMemo(
    () => mapQueryError(searchParams.get("error")),
    [searchParams]
  );

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) {
      return;
    }

    setSubmitting(true);
    setError(null);

    if (!isSupabaseConfigured()) {
      setError("システムの接続設定が完了していません。管理者に連絡してください。");
      setSubmitting(false);
      return;
    }

    const supabase = createBrowserSupabaseClient();

    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (signInError) {
        setError(mapAuthErrorMessage(signInError.message));
        setSubmitting(false);
        return;
      }

      const { data: allowed, error: allowedError } =
        await supabase.rpc("is_app_user");

      if (allowedError) {
        await supabase.auth.signOut({ scope: "local" });
        setError("利用許可の確認に失敗しました。時間をおいて再度お試しください。");
        setSubmitting(false);
        return;
      }

      if (allowed !== true) {
        await supabase.auth.signOut({ scope: "local" });
        setError(
          "このアカウントは利用が許可されていません。管理者に連絡してください。"
        );
        setSubmitting(false);
        return;
      }

      router.replace(nextPath);
      router.refresh();
    } catch {
      setError("ログインに失敗しました。通信状況をご確認ください。");
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-login-page" style={{ fontFamily: LOGIN_FONT }}>
      <div className="auth-login-card">
        <header className="auth-login-header">
          <p className="auth-login-brand">Zaiko STARTER</p>
          <h1 className="auth-login-title">業務管理システム</h1>
          <p className="auth-login-subtitle">ログインして業務を開始してください</p>
        </header>

        <form className="auth-login-form" onSubmit={handleSubmit}>
          <label className="auth-login-label" htmlFor="login-email">
            メールアドレス
          </label>
          <input
            id="login-email"
            className="auth-login-input"
            type="email"
            name="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
            required
          />

          <label className="auth-login-label" htmlFor="login-password">
            パスワード
          </label>
          <div className="auth-login-password-row">
            <input
              id="login-password"
              className="auth-login-input auth-login-input-password"
              type={showPassword ? "text" : "password"}
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              required
            />
            <button
              type="button"
              className="auth-login-toggle"
              onClick={() => setShowPassword((v) => !v)}
              disabled={submitting}
              aria-pressed={showPassword}
            >
              {showPassword ? "非表示" : "表示"}
            </button>
          </div>

          {error && (
            <p className="auth-login-error" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            className="auth-login-submit"
            disabled={submitting}
          >
            {submitting ? "ログイン中…" : "ログイン"}
          </button>
        </form>
      </div>
    </main>
  );
}
