"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { AppLayout } from "@/components/layout/AppLayout";
import { PageHeader } from "@/components/layout/PageHeader";
import { InventoryStaffForm } from "@/components/master/InventoryStaffForm";
import { MasterTabNav } from "@/components/master/MasterTabNav";
import { AccessButton } from "@/components/ui/AccessButton";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { fetchInventoryStaffById } from "@/lib/supabase/inventory-staff";
import { emptyInventoryStaffForm } from "@/lib/types/inventory-staff";
import type { InventoryStaffFormData } from "@/lib/types/inventory-staff";
import { inventoryStaffToFormData } from "@/lib/utils/inventory-staff";
import { saveExistingInventoryStaff } from "@/lib/utils/save-inventory-staff";
import type { InventoryStaffFormErrors } from "@/lib/utils/inventory-staff-validation";
import { formatSupabaseError } from "@/lib/utils/supabase-error";

export default function InventoryStaffEditPage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;
  const [formData, setFormData] = useState<InventoryStaffFormData>(emptyInventoryStaffForm);
  const [formErrors, setFormErrors] = useState<InventoryStaffFormErrors>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadRow = useCallback(async () => {
    if (!isSupabaseConfigured()) {
      setError("Supabase（Zaiko＋）が未設定です。");
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const row = await fetchInventoryStaffById(id);
      if (!row) {
        setError("指定された担当者が見つかりません。");
        return;
      }
      setFormData(inventoryStaffToFormData(row));
    } catch (err) {
      setError(formatSupabaseError(err));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadRow();
  }, [loadRow]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setFormErrors({});
    const result = await saveExistingInventoryStaff(id, formData);
    if (result.ok) {
      router.push("/master?tab=person&notice=staff_updated");
      return;
    }
    if ("errors" in result && result.errors) setFormErrors(result.errors);
    else if ("message" in result && result.message) setError(result.message);
    setSaving(false);
  };

  if (loading) {
    return (
      <AppLayout backHref="/master?tab=person" backLabel="戻る">
        <PageHeader title="マスタ保守 - 担当者マスタ 編集" />
        <MasterTabNav active="person" />
        <div className="access-panel p-4 text-center text-sm">読み込み中です。お待ちください。</div>
      </AppLayout>
    );
  }

  return (
    <AppLayout backHref="/master?tab=person" backLabel="戻る">
      <PageHeader title="マスタ保守 - 担当者マスタ 編集">
        <AccessButton variant="green" onClick={handleSave} disabled={saving}>
          {saving ? "更新中..." : "更新"}
        </AccessButton>
        <AccessButton variant="orange" onClick={() => router.push("/master?tab=person")}>
          キャンセル
        </AccessButton>
      </PageHeader>
      <MasterTabNav active="person" />
      {error && (
        <div className="access-panel mb-3 border-2 border-red-600 p-3 text-sm text-red-700">{error}</div>
      )}
      <InventoryStaffForm data={formData} onChange={setFormData} errors={formErrors} disabled={saving} />
    </AppLayout>
  );
}
