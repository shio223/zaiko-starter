/**
 * 全ページ共通のルートレイアウト
 * ブラウザタブのタイトルや日本語設定を定義
 */
import type { Metadata, Viewport } from "next";
import { AppAuthGate } from "@/components/auth/AppAuthGate";
import { LegacyBrowserCompat } from "@/components/compat/LegacyBrowserCompat";
import "./globals.css";

export const metadata: Metadata = {
  title: "Zaiko＋",
  description: "在庫管理・スケジュール管理",
  applicationName: "Zaiko＋",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Zaiko＋",
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [
      { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
      { url: "/icons/apple-touch-icon-167.png", sizes: "167x167", type: "image/png" },
      { url: "/icons/apple-touch-icon-152.png", sizes: "152x152", type: "image/png" },
      { url: "/icons/apple-touch-icon-120.png", sizes: "120x120", type: "image/png" },
    ],
  },
};

/** スマホでピンチ拡大・縮小を許可（在庫・スケジュール・ロック共通） */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <body>
        <LegacyBrowserCompat />
        <AppAuthGate>{children}</AppAuthGate>
      </body>
    </html>
  );
}
