import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePurchases, useReference, useReport, useSales, useStock, useDaily, type Slice } from "./api";
import { presetPeriod, todayMsk, type Period, type PresetId } from "./period";
import { businessDateShort } from "./format";
import { PeriodFilter } from "./components/PeriodFilter";
import { KpiTiles } from "./components/KpiTiles";
import { SliceTable } from "./components/SliceTable";
import { ExpenseChart } from "./components/ExpenseChart";
import { DailyChart } from "./components/DailyChart";
import { OperationsTabs, type TabId } from "./components/OperationsTabs";
import { DrilldownPanel } from "./components/DrilldownPanel";
import { OperationForm, type FormKind } from "./components/OperationForm";

export function App() {
  const reference = useReference();
  const anchor = reference.data?.dataRange.to ?? todayMsk();
  const dataFrom = reference.data?.dataRange.from ?? anchor;

  const [preset, setPreset] = useState<PresetId>("month");
  const [custom, setCustom] = useState<Period | null>(null);
  const period = preset === "custom" && custom ? custom : presetPeriod(preset === "custom" ? "month" : preset, anchor, dataFrom);

  const report = useReport(period);
  const daily = useDaily(period);
  const stock = useStock(period.to);
  const sales = useSales(period);
  const purchases = usePurchases(period);

  const [tab, setTab] = useState<TabId>("sales");
  const [drill, setDrill] = useState<{ slice: Slice; title: string } | null>(null);
  const [form, setForm] = useState<FormKind | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const rows = report.data?.rows ?? [];
  const stale = report.data?.freshness;
  const stockDate = businessDateShort(period.to);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <h1>Управленческая аналитика</h1>
          <span className="muted">Ozon · Wildberries</span>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => setForm("purchase")} disabled={!reference.data}>
            + Поступление
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setForm("sale")} disabled={!reference.data}>
            + Продажа
          </button>
        </div>
      </header>

      <PeriodFilter
        period={period}
        preset={preset}
        onPreset={(id) => {
          setPreset(id);
          setCustom(null);
        }}
        onCustom={(p) => {
          setPreset("custom");
          setCustom(p);
        }}
      />

      {report.error && <div className="banner">Не удалось загрузить данные: {(report.error as Error).message}</div>}
      {stale?.stale && (
        <div className="banner" role="status">
          ⏳ Идёт пересчёт: {stale.products.map((p) => p.productName).join(", ")} — цифры по этим товарам могут измениться
        </div>
      )}

      <KpiTiles
        total={report.data?.total}
        stock={stock.data}
        stockDate={stockDate}
        loading={report.isFetching || stock.isFetching}
        onDrill={() => setDrill({ slice: {}, title: "Весь период" })}
        onStock={() => {
          setTab("stock");
          document.getElementById("operations")?.scrollIntoView({ behavior: "smooth" });
        }}
      />

      <div className="grid-2">
        <SliceTable rows={rows} loading={report.isFetching} onDrill={(slice, title) => setDrill({ slice, title })} />
        <ExpenseChart rows={rows} loading={report.isFetching} />
      </div>

      <DailyChart points={daily.data ?? []} loading={daily.isFetching} />

      <OperationsTabs
        tab={tab}
        onTab={setTab}
        sales={sales.data}
        purchases={purchases.data}
        stock={stock.data}
        stockDate={stockDate}
        loading={sales.isFetching || purchases.isFetching || stock.isFetching}
      />

      {drill && <DrilldownPanel period={period} slice={drill.slice} title={drill.title} onClose={() => setDrill(null)} />}
      {form && reference.data && (
        <OperationForm
          kind={form}
          reference={reference.data}
          onClose={() => setForm(null)}
          onSaved={(message) => {
            setForm(null);
            setToast(message);
            void queryClient.invalidateQueries();
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
