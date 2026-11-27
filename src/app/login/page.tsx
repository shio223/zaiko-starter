import { Suspense } from "react";
import { LoginForm } from "@/components/auth/LoginForm";

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <main className="auth-login-page">
          <div className="auth-login-card">
            <p className="auth-login-subtitle">読み込み中…</p>
          </div>
        </main>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
