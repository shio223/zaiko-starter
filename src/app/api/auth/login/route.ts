import { NextResponse } from "next/server";

/**
 * 旧・共有パスワード認証は廃止。
 * ログインは /login から Supabase Auth（メール＋パスワード）を使用する。
 */
export async function POST() {
  return NextResponse.json(
    {
      error:
        "共有パスワード認証は廃止されました。ログイン画面からメールアドレスとパスワードでサインインしてください。",
    },
    { status: 410 }
  );
}

export async function GET() {
  return NextResponse.json(
    {
      authenticated: false,
      message: "Use Supabase Auth session cookies. Shared-password auth is retired.",
    },
    { status: 410 }
  );
}
