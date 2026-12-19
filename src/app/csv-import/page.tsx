/**
 * SmartPass CSV読み込み画面
 */
"use client";

import { AppLayout } from "@/components/layout/AppLayout";
import { PageHeader } from "@/components/layout/PageHeader";
import { SmartpassCsvImportPanel } from "@/components/smartpass/SmartpassCsvImportPanel";

export default function CsvImportPage() {
  return (
    <AppLayout>
      <PageHeader title="CSV読み込み" />
      <SmartpassCsvImportPanel />
    </AppLayout>
  );
}
