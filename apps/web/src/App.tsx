import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { IS_DEMO, usePurchases, useReference, useReport, useSales, useStock, useDaily, type Slice } from "./api";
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

  // до справочника период ещё не известен (якорь — дата последних операций): не запрашиваем лишний месяц
  const ready = reference.isSuccess;
  const report = useReport(period, ready);
  const daily = useDaily(period, ready);
  const stock = useStock(period.to, ready);
  const sales = useSales(period, ready);
  const purchases = usePurchases(period, ready);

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

  // пересчёт закончился — обновляем остальные блоки, чтобы все цифры снова согласовались
  const wasStale = useRef(false);
  useEffect(() => {
    if (wasStale.current && stale && !stale.stale) void queryClient.invalidateQueries();
    wasStale.current = stale?.stale ?? false;
  }, [stale, queryClient]);
  const stockDate = businessDateShort(period.to);

  // пока нет справочника и первого отчёта, нули на экране выглядели бы как «ничего не заработали»
  if (reference.error) {
    return (
      <div className="app">
        <div className="banner">Не удалось загрузить данные: {(reference.error as Error).message}</div>
      </div>
    );
  }
  if (!reference.data || (!report.data && !report.error)) {
    return (
      <div className="app">
        <div className="boot card" role="status">
          <div className="spinner" aria-hidden />
          <div>
            <b>{IS_DEMO ? "Запускаю Postgres в браузере…" : "Загружаю данные…"}</b>
            {IS_DEMO && (
              <div className="muted">
                Первый запуск занимает несколько секунд: база создаётся по тем же миграциям, что и на сервере, и
                заполняется данными задания.
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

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

      {IS_DEMO && (
        <div className="banner banner-info">
          <span>
            Демо: Postgres и учётное ядро работают прямо в браузере (PGlite). Добавленные операции видны только вам.
          </span>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const { resetDemo } = await import("./demo/backend");
              await resetDemo();
              setPreset("month");
              setCustom(null);
              await queryClient.resetQueries();
              setToast("Демо сброшено к данным задания");
            }}
          >
            Сбросить демо
          </button>
        </div>
      )}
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
