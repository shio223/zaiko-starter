"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AppLayout } from "@/components/layout/AppLayout";
import { PageHeader } from "@/components/layout/PageHeader";
import { InventoryStaffForm } from "@/components/master/InventoryStaffForm";
import { MasterTabNav } from "@/components/master/MasterTabNav";
import { AccessButton } from "@/components/ui/AccessButton";
import { emptyInventoryStaffForm } from "@/lib/types/inventory-staff";
import type { InventoryStaffFormData } from "@/lib/types/inventory-staff";
import { saveNewInventoryStaff } from "@/lib/utils/save-inventory-staff";
import type { InventoryStaffFormErrors } from "@/lib/utils/inventory-staff-validation";

export default function InventoryStaffNewPage() {
  const router = useRouter();
  const [formData, setFormData] = useState<InventoryStaffFormData>(emptyInventoryStaffForm);
  const [formErrors, setFormErrors] = useState<InventoryStaffFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setFormErrors({});
    const result = await saveNewInventoryStaff(formData);
    if (result.ok) {
      router.push("/master?tab=person&notice=staff_created");
      return;
    }
    if ("errors" in result && result.errors) setFormErrors(result.errors);
    else if ("message" in result && result.message) setError(result.message);
    setSaving(false);
  };

  return (
    <AppLayout backHref="/master?tab=person" backLabel="戻る">
      <PageHeader title="マスタ保守 - 担当者マスタ 新規登録">
        <AccessButton variant="green" onClick={handleSave} disabled={saving}>
          {saving ? "登録中..." : "登録"}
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
