"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { InventoryStaffSearchPanel } from "@/components/master/InventoryStaffSearchPanel";
import { InventoryStaffTable } from "@/components/master/InventoryStaffTable";
import { AccessButton } from "@/components/ui/AccessButton";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { deleteInventoryStaff, fetchInventoryStaff } from "@/lib/supabase/inventory-staff";
import { filterInventoryStaff } from "@/lib/utils/inventory-staff";
import { formatInventoryStaffSaveError } from "@/lib/utils/inventory-staff-validation";
import { formatSupabaseError } from "@/lib/utils/supabase-error";
import type { InventoryStaff, InventoryStaffSearchFilter } from "@/lib/types/inventory-staff";

const defaultFilter: InventoryStaffSearchFilter = {
  staffCode: "",
  staffName: "",
  mode: "AND",
};

type InventoryStaffPanelProps = {
  onNotice: (notice: string) => void;
};

export function InventoryStaffPanel({ onNotice }: InventoryStaffPanelProps) {
  const router = useRouter();
  const [rows, setRows] = useState<InventoryStaff[]>([]);
  const [filter, setFilter] = useState<InventoryStaffSearchFilter>(defaultFilter);
  const [selected, setSelected] = useState<InventoryStaff | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadRows = useCallback(async () => {
    if (!isSupabaseConfigured()) {
      setError("Supabase（Zaiko＋）が未設定です。");
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const data = await fetchInventoryStaff();
      setRows(data);
      setSelected((current) => {
        if (!current) return null;
        return data.find((row) => row.id === current.id) ?? null;
      });
    } catch (err) {
      setError(formatSupabaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRows();
  }, [loadRows]);

  const filtered = filterInventoryStaff(rows, filter);

  const handleDelete = async () => {
    if (!selected) {
      alert("削除する担当者を選択してください。");
      return;
    }
    const confirmed = window.confirm(
      `「${selected.staff_name}」（コード: ${selected.staff_code}）を削除しますか？\n過去の入出庫履歴は変更しません。`
    );
    if (!confirmed) return;
    try {
      setDeleting(true);
      await deleteInventoryStaff(selected.id);
      setSelected(null);
      onNotice("staff_deleted");
      await loadRows();
    } catch (err) {
      alert(formatInventoryStaffSaveError(err));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <div className="page-header-actions mb-3">
        <Link href="/master/staff/new">
          <AccessButton variant="green">新規登録</AccessButton>
        </Link>
        <AccessButton
          variant="blue"
          onClick={() => selected && router.push(`/master/staff/${selected.id}/edit`)}
          disabled={!selected}
        >
          編集
        </AccessButton>
        <AccessButton variant="red" onClick={handleDelete} disabled={!selected || deleting}>
          {deleting ? "削除中..." : "削除"}
        </AccessButton>
        <AccessButton variant="orange" onClick={loadRows} disabled={loading}>
          更新
        </AccessButton>
      </div>

      {error && (
        <div className="access-panel mb-3 border-2 border-red-600 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="content-layout">
        <InventoryStaffSearchPanel
          filter={filter}
          onChange={setFilter}
          onClear={() => setFilter(defaultFilter)}
        />
        <div className="content-main">
          <div className="text-sm content-summary">
            表示件数: {filtered.length} / {rows.length} 件
            {selected && (
              <span className="content-summary-selected">
                選択中: {selected.staff_code} - {selected.staff_name}
              </span>
            )}
          </div>
          {loading ? (
            <div className="access-panel p-4 text-center text-sm">読み込み中です。お待ちください。</div>
          ) : (
            <InventoryStaffTable
              rows={filtered}
              selectedId={selected?.id ?? null}
              onSelect={setSelected}
              onEdit={(row) => router.push(`/master/staff/${row.id}/edit`)}
            />
          )}
        </div>
      </div>
    </>
  );
}
