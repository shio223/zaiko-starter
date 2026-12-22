/**
 * 在庫リスト画面
 */
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppLayout } from "@/components/layout/AppLayout";
import { PageHeader } from "@/components/layout/PageHeader";
import { SearchFilterPanel } from "@/components/inventory/SearchFilterPanel";
import { InventoryTable } from "@/components/inventory/InventoryTable";
const InventoryPrintPreview = dynamic(
  () => import("@/components/inventory/InventoryPrintPreview").then((mod) => mod.InventoryPrintPreview),
  { ssr: false }
);
import { SelectedProductPanel } from "@/components/inventory/SelectedProductPanel";
import { StockMovementDialog } from "@/components/inventory/StockMovementDialog";
import { AccessButton } from "@/components/ui/AccessButton";
import {
  PROCESS_STATUS_MESSAGES,
  ProcessStatusBanner,
} from "@/components/ui/ProcessStatusBanner";
import { fetchProducts, isSupabaseConfigured } from "@/lib/supabase/client";
import {
  fetchSmartpassBundle,
  saveSmartpassExclusions,
  saveSmartpassManualEdit,
  type SmartpassPair,
} from "@/lib/smartpass/client";
import type {
  SmartpassExclusion,
  SmartpassItem,
  SmartpassManualLink,
} from "@/lib/smartpass/catalog";
import { performStockMovement } from "@/lib/supabase/stock-movements";
import {
  distinctShelfCodes,
  filterProducts,
  sortInventoryProducts,
  type InventorySort,
  type InventorySortKey,
} from "@/lib/utils/product";
import { exportProductsToCsv } from "@/lib/utils/product-export";
import { formatSupabaseError } from "@/lib/utils/supabase-error";
import { isBelowReorderPoint, type Product, type SearchFilter } from "@/lib/types/product";

const defaultFilter: SearchFilter = {
  partNumber: "",
  productName: "",
  shelfNumber: "",
  supplier: "",
  department: "",
  mode: "AND",
};

export default function InventoryPage() {
  const router = useRouter();
  const [products, setProducts] = useState<Product[]>([]);
  const [filter, setFilter] = useState<SearchFilter>(defaultFilter);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [movementType, setMovementType] = useState<"in" | "out" | null>(null);
  const [showLowStockOnly, setShowLowStockOnly] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [sort, setSort] = useState<InventorySort>(null);
  const [smartpassItems, setSmartpassItems] = useState<SmartpassItem[]>([]);
  const [smartpassExclusions, setSmartpassExclusions] = useState<SmartpassExclusion[]>([]);
  const [smartpassManualLinks, setSmartpassManualLinks] = useState<SmartpassManualLink[]>([]);
  const [smartpassNotice, setSmartpassNotice] = useState<string | null>(null);
  const [smartpassBusy, setSmartpassBusy] = useState(false);
  const [smartpassCanEdit, setSmartpassCanEdit] = useState(false);

  const loadSmartpass = useCallback(async () => {
    try {
      const bundle = await fetchSmartpassBundle();
      setSmartpassItems(bundle.items);
      setSmartpassExclusions(bundle.exclusions);
      setSmartpassManualLinks(bundle.manualLinks);
      setSmartpassNotice(null);
    } catch (err) {
      setSmartpassItems([]);
      setSmartpassExclusions([]);
      setSmartpassManualLinks([]);
      setSmartpassNotice(formatSupabaseError(err));
    }
  }, []);

  const loadProducts = useCallback(async () => {
    if (!isSupabaseConfigured()) {
      setError(
        "Supabase（Zaiko＋）が未設定です。.env.local に接続情報を設定してください。"
      );
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError(null);
      const data = await fetchProducts();
      setProducts(data);
      setSelectedId((current) => {
        if (!current) return null;
        return data.find((p) => p.id === current)?.id ?? null;
      });
    } catch (err) {
      setError(formatSupabaseError(err));
    } finally {
      setLoading(false);
    }
    await loadSmartpass();
  }, [loadSmartpass]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/bff/smartpass/manual", { credentials: "include", cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { canEdit?: boolean };
        if (!cancelled) setSmartpassCanEdit(res.ok && body.canEdit === true);
      })
      .catch(() => {
        if (!cancelled) setSmartpassCanEdit(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.add("inventory-scroll-lock");
    document.body.classList.add("inventory-scroll-lock");
    return () => {
      document.documentElement.classList.remove("inventory-scroll-lock");
      document.body.classList.remove("inventory-scroll-lock");
    };
  }, []);

  const filteredProducts = useMemo(() => {
    const searched = filterProducts(products, filter);
    const scoped = showLowStockOnly
      ? searched.filter((p) => isBelowReorderPoint(p))
      : searched;
    return sortInventoryProducts(scoped, sort);
  }, [products, filter, showLowStockOnly, sort]);

  const sortedAllProducts = useMemo(
    () => sortInventoryProducts(products, sort),
    [products, sort]
  );

  const handleHeaderSort = (key: InventorySortKey) => {
    setSort((current) => {
      if (current && current.key === key) {
        return {
          key,
          direction: current.direction === "asc" ? "desc" : "asc",
        };
      }
      return { key, direction: "asc" };
    });
  };

  const shelfOptions = useMemo(() => distinctShelfCodes(products), [products]);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedId) ?? null,
    [products, selectedId]
  );

  const handleSaveSmartpass = async (input: {
    productId: string;
    itemId: string | null;
    parentPartNumber: string;
    modelNumber: string;
    modelName: string;
    standardAmount: string;
    expectedUpdatedAt: string | null;
    expectedExistingItemId: string | null;
    expectedParentPartNumber: string;
    expectedModelNumber: string;
    expectedModelName: string;
    expectedStandardAmount: string;
    expectedOrderAmount: string;
    expectedSiblings: Array<{
      id: string;
      updatedAt: string;
      standardAmount: string;
      orderAmount: string;
    }>;
    expectedAmountItemCount: number;
    expectedLinkedCount: number;
    expectedManualLinkCount: number;
  }) => {
    if (smartpassBusy) {
      throw new Error("保存中です。完了するまで待ってください。");
    }
    try {
      setSmartpassBusy(true);
      await saveSmartpassManualEdit(input);
      await loadSmartpass();
    } catch (err) {
      const message = formatSupabaseError(err);
      setSmartpassNotice(message);
      if (message.includes("他の端末またはCSV取込によってデータが更新されました")) {
        await loadSmartpass();
      }
      throw err;
    } finally {
      setSmartpassBusy(false);
    }
  };

  const changeSmartpassExclusions = async (
    action: "exclude" | "restore",
    pairs: SmartpassPair[],
    confirmMessage: string
  ) => {
    if (pairs.length === 0 || smartpassBusy) return;
    if (!window.confirm(confirmMessage)) return;
    try {
      setSmartpassBusy(true);
      await saveSmartpassExclusions(action, pairs);
      await loadSmartpass();
    } catch (err) {
      setSmartpassNotice(formatSupabaseError(err));
    } finally {
      setSmartpassBusy(false);
    }
  };

  const handleExclude = (pairs: SmartpassPair[]) => {
    void changeSmartpassExclusions(
      "exclude",
      pairs,
      `選択した${pairs.length}件を、それぞれの製品の候補から外します。\nSmartPassの元データは削除しません。\n他の製品に同じ候補が付いている場合、その製品の表示は変わりません。`
    );
  };

  const handleRestore = (pairs: SmartpassPair[]) => {
    void changeSmartpassExclusions(
      "restore",
      pairs,
      `選択した${pairs.length}件を候補に戻します。\n他の製品の除外状態は変わりません。`
    );
  };

  const handleMovement = async (quantity: number, memo: string) => {
    if (!selectedProduct || !movementType) return;
    await performStockMovement({
      productId: selectedProduct.id,
      movementType,
      quantity,
      memo,
    });
    setMovementType(null);
    await loadProducts();
  };

  return (
    <>
    <AppLayout className="inventory-screen">
      <PageHeader title="在庫リスト">
        <AccessButton
          variant="green"
          onClick={() => selectedProduct && setMovementType("in")}
          disabled={!selectedProduct}
        >
          入庫
        </AccessButton>
        <AccessButton
          variant="blue"
          onClick={() => selectedProduct && setMovementType("out")}
          disabled={!selectedProduct}
        >
          出庫
        </AccessButton>
        <AccessButton
          variant="blue"
          onClick={() =>
            selectedProduct &&
            router.push(`/master/${selectedProduct.id}/edit`)
          }
          disabled={!selectedProduct}
        >
          編集
        </AccessButton>
        <AccessButton
          variant="orange"
          onClick={() => exportProductsToCsv(filteredProducts)}
          disabled={filteredProducts.length === 0}
        >
          CSV出力
        </AccessButton>
        <AccessButton
          variant="blue"
          onClick={() => setPrintOpen(true)}
          disabled={loading || products.length === 0}
        >
          印刷
        </AccessButton>
        <AccessButton variant="orange" onClick={loadProducts} disabled={loading}>
          更新
        </AccessButton>
        <Link href="/master?tab=product">
          <AccessButton variant="blue">マスタ保守</AccessButton>
        </Link>
      </PageHeader>

      {error && (
        <div className="access-panel mb-3 border-2 border-red-600 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="content-layout inventory-page">
        <div className="content-sidebar-stack">
          <SearchFilterPanel
            filter={filter}
            onChange={setFilter}
            onClear={() => {
              setFilter(defaultFilter);
              setShowLowStockOnly(false);
              setSort(null);
            }}
            shelfOptions={shelfOptions}
            shelfSearch="inventory"
          />
          <SelectedProductPanel product={selectedProduct} />
          <label className="access-panel p-3 text-sm flex items-center gap-2">
            <input
              type="checkbox"
              checked={showLowStockOnly}
              onChange={(e) => setShowLowStockOnly(e.target.checked)}
            />
            発注点以下のみ表示
          </label>
        </div>

        <div className="content-main">
          <div className="text-sm content-summary">
            表示件数: {filteredProducts.length} / {products.length} 件
            {selectedProduct && (
              <span className="content-summary-selected">
                選択中: {selectedProduct.part_number} -{" "}
                {selectedProduct.name}
              </span>
            )}
          </div>

          {loading ? (
            <ProcessStatusBanner tone="progress" className="access-panel text-center">
              {PROCESS_STATUS_MESSAGES.loading}
            </ProcessStatusBanner>
          ) : (
            <InventoryTable
              products={filteredProducts}
              catalogProducts={products}
              selectedId={selectedId}
              onSelect={(p) => setSelectedId(p.id)}
              sort={sort}
              onSort={handleHeaderSort}
              smartpassItems={smartpassItems}
              smartpassExclusions={smartpassExclusions}
              smartpassManualLinks={smartpassManualLinks}
              smartpassNotice={smartpassNotice}
              smartpassBusy={smartpassBusy}
              smartpassAdmin={smartpassCanEdit}
              onExclude={handleExclude}
              onRestore={handleRestore}
              onSaveSmartpass={handleSaveSmartpass}
            />
          )}
        </div>
      </div>

      {selectedProduct && movementType && (
        <StockMovementDialog
          product={selectedProduct}
          type={movementType}
          onConfirm={handleMovement}
          onCancel={() => setMovementType(null)}
        />
      )}
    </AppLayout>
    <InventoryPrintPreview
      open={printOpen}
      allProducts={sortedAllProducts}
      filteredProducts={filteredProducts}
      onClose={() => setPrintOpen(false)}
    />
    </>
  );
}
