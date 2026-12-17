import type { PnlRow, StockReport } from "@expim/core";
import type { Json } from "../api";
import { money, percent } from "../format";

interface Props {
  total: Json<PnlRow> | null | undefined;
  stock: Json<StockReport> | undefined;
  stockDate: string;
  loading: boolean;
  onDrill: () => void;
  onStock: () => void;
}

export function KpiTiles({ total, stock, stockDate, loading, onDrill, onStock }: Props) {
  const revenue = total?.revenue ?? 0;
  const profit = total?.profit ?? 0;
  const expenses = total?.expenses ?? 0;
  const stockQty = stock?.byProduct.reduce((s, p) => s + p.qty, 0) ?? 0;

  return (
    <section className={`tiles ${loading ? "loading" : ""}`} aria-label="Ключевые показатели">
      <button type="button" className="tile" onClick={onDrill}>
        <span className="tile-label">Выручка</span>
        <span className="tile-value">{money(revenue)}</span>
        <span className="tile-sub">{total ? `${total.qty} шт продано` : "нет продаж"}</span>
      </button>
      <button type="button" className="tile" onClick={onDrill}>
        <span className="tile-label">Прибыль</span>
        <span className={`tile-value ${profit < 0 ? "neg" : ""}`}>{money(profit)}</span>
        <span className="tile-sub">валовая {money(total?.grossProfit ?? 0)}</span>
      </button>
      <button type="button" className="tile" onClick={onDrill}>
        <span className="tile-label">Маржинальность</span>
        <span className="tile-value">{percent(total?.marginPct ?? null)}</span>
        <span className="tile-sub">прибыль / выручка</span>
      </button>
      <button type="button" className="tile" onClick={onDrill}>
        <span className="tile-label">Расходы площадок</span>
        <span className="tile-value">{money(expenses)}</span>
        <span className="tile-sub">{revenue ? `${percent((expenses / revenue) * 100)} от выручки` : "—"}</span>
      </button>
      <button type="button" className="tile" onClick={onStock}>
        <span className="tile-label">В товарных остатках</span>
        <span className="tile-value">{money(stock?.totalValue ?? 0)}</span>
        <span className="tile-sub">
          {stockQty} шт на {stockDate}
        </span>
      </button>
    </section>
  );
}
