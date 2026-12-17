import { useEffect } from "react";
import { useDrilldown, type Slice } from "../api";
import { dateTime, money, shortDate } from "../format";
import type { Period } from "../period";

const EXPENSE_LABEL = { commission: "Комиссия", logistics: "Логистика", ads: "Реклама" } as const;

interface Props {
  period: Period;
  slice: Slice;
  title: string;
  onClose: () => void;
}

/** Из чего сложилась цифра: формула, продажи и возвраты с партиями FIFO, расходы. */
export function DrilldownPanel({ period, slice, title, onClose }: Props) {
  const { data, isLoading, error } = useDrilldown(period, slice);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const expensesBySale = new Map<number, { type: keyof typeof EXPENSE_LABEL; amount: number }[]>();
  const looseExpenses: NonNullable<typeof data>["expenses"] = [];
  // расход с продажей вне периода (например, логистика списана на следующий день) иначе нигде не показался бы
  const salesInView = new Set((data?.operations ?? []).filter((o) => o.type === "sale").map((o) => o.id));
  for (const e of data?.expenses ?? []) {
    if (e.saleId == null || !salesInView.has(e.saleId)) looseExpenses.push(e);
    else expensesBySale.set(e.saleId, [...(expensesBySale.get(e.saleId) ?? []), e]);
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={`Детализация: ${title}`}>
        <div className="drawer-head">
          <div>
            <h2>{title}</h2>
            <div className="muted">
              {period.from.split("-").reverse().join(".")} — {period.to.split("-").reverse().join(".")}
            </div>
          </div>
          <button type="button" className="btn" onClick={onClose} aria-label="Закрыть">
            ✕
          </button>
        </div>

        {isLoading && <p className="muted">Загрузка…</p>}
        {error && <p className="form-error">{(error as Error).message}</p>}

        {data && (
          <>
            <div className="formula" aria-label="Формула прибыли">
              <span className="term">
                <small>выручка</small>
                <b>{money(data.totals.revenue)}</b>
              </span>
              <span className="op">−</span>
              <span className="term">
                <small>себестоимость FIFO</small>
                <b>{money(data.totals.cogs)}</b>
              </span>
              <span className="op">−</span>
              <span className="term">
                <small>расходы</small>
                <b>{money(data.totals.expenses)}</b>
              </span>
              <span className="op">=</span>
              <span className="term">
                <small>прибыль</small>
                <b className={data.totals.profit < 0 ? "neg" : ""}>{money(data.totals.profit)}</b>
              </span>
            </div>

            <h3>Операции · {data.operations.length}</h3>
            {data.operations.length === 0 && <p className="muted">Нет продаж за период.</p>}
            {data.operations.map((op) => (
              <article key={`${op.type}-${op.id}`} className="op-card">
                <header>
                  <span>
                    <b>{op.type === "sale" ? "Продажа" : "Возврат"}</b> · {dateTime(op.occurredAt)} · {op.marketplaceName}
                  </span>
                  <span className="num">{money(op.revenue)}</span>
                </header>
                <div className="secondary">
                  {Math.abs(op.qty)} шт × {money(op.unitPrice)}
                  {op.type === "return" && " — выручка и себестоимость уменьшены"}
                </div>
                {op.allocations.map((a, i) => (
                  <div key={i} className="alloc">
                    <span>
                      {a.uncovered
                        ? "Не хватило остатка — себестоимость неизвестна"
                        : `Партия от ${a.purchasedAt ? shortDate(a.purchasedAt) : "—"}: ${Math.abs(a.qty)} × ${money(a.unitCost)}`}
                    </span>
                    <span className="num">{money(a.cost)}</span>
                  </div>
                ))}
                <div className="alloc">
                  <span>Себестоимость</span>
                  <span className="num">{money(op.cogs)}</span>
                </div>
                {(expensesBySale.get(op.id) ?? []).map((e, i) =>
                  op.type === "sale" ? (
                    <div key={`e${i}`} className="alloc">
                      <span>{EXPENSE_LABEL[e.type]}</span>
                      <span className="num">{money(e.amount)}</span>
                    </div>
                  ) : null,
                )}
              </article>
            ))}

            {looseExpenses.length > 0 && (
              <>
                <h3>Расходы без продажи в этом периоде</h3>
                {looseExpenses.map((e) => (
                  <div key={e.id} className="alloc">
                    <span>
                      {EXPENSE_LABEL[e.type]} · {dateTime(e.occurredAt)}
                      {e.saleId != null && ` · к продаже №${e.saleId}`}
                    </span>
                    <span className="num">{money(e.amount)}</span>
                  </div>
                ))}
              </>
            )}
          </>
        )}
      </aside>
    </>
  );
}
