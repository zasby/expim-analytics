import type { PnlRow } from "@expim/core";
import type { Json, Slice } from "../api";
import { money, percent } from "../format";

interface Props {
  rows: Json<PnlRow>[];
  loading: boolean;
  onDrill: (slice: Slice, title: string) => void;
}

/** Прибыль по товарам и площадкам: срезы «товар × площадка» по убыванию прибыли, итоги по товарам, общий итог. */
export function SliceTable({ rows, loading, onDrill }: Props) {
  const slices = rows.filter((r) => r.level === "product_marketplace").sort((a, b) => b.profit - a.profit);
  const products = rows
    .filter((r) => r.level === "product")
    .sort((a, b) => b.profit - a.profit);
  const total = rows.find((r) => r.level === "total");
  const maxProfit = Math.max(1, ...slices.map((s) => Math.abs(s.profit)));

  return (
    <section className={`card ${loading ? "loading" : ""}`}>
      <div className="card-head">
        <h2>Прибыль по товарам и площадкам</h2>
        <span className="hint muted">клик по строке — из чего сложилась цифра</span>
      </div>
      {slices.length === 0 ? (
        <p className="muted">За период нет продаж.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Срез</th>
                <th className="num">Выручка</th>
                <th className="num">Себестоимость</th>
                <th className="num">Расходы</th>
                <th className="num">Прибыль</th>
                <th className="num">Маржа</th>
              </tr>
            </thead>
            <tbody>
              {slices.map((s) => (
                <tr
                  key={`${s.productId}-${s.marketplaceId}`}
                  className="clickable"
                  onClick={() =>
                    onDrill({ productId: s.productId!, marketplaceId: s.marketplaceId! }, `${s.productName} · ${s.marketplaceName}`)
                  }
                >
                  <td>
                    <button type="button" className="row-link">
                      {s.productName} · <span className="secondary">{s.marketplaceName}</span>
                    </button>
                    {s.uncoveredQty > 0 && (
                      <span className="flag" title="Часть продаж не покрыта остатком">
                        без себестоимости: {s.uncoveredQty} шт
                      </span>
                    )}
                  </td>
                  <Cells row={s} max={maxProfit} bar />
                </tr>
              ))}
              {products.map((p) => (
                <tr
                  key={`p-${p.productId}`}
                  className="subtotal clickable"
                  onClick={() => onDrill({ productId: p.productId! }, `${p.productName} · все площадки`)}
                >
                  <td>{p.productName} · все площадки</td>
                  <Cells row={p} max={maxProfit} />
                </tr>
              ))}
              {total && (
                <tr className="total clickable" onClick={() => onDrill({}, "Весь период")}>
                  <td>Итого</td>
                  <Cells row={total} max={maxProfit} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Cells({ row, max, bar = false }: { row: Json<PnlRow>; max: number; bar?: boolean }) {
  return (
    <>
      <td className="num">{money(row.revenue)}</td>
      <td className="num secondary">{money(row.cogs)}</td>
      <td className="num secondary">{money(row.expenses)}</td>
      <td className="num">
        <div className="bar-cell">
          {bar && (
            <span
              className={`inline-bar ${row.profit < 0 ? "neg" : ""}`}
              style={{ width: `${Math.round((Math.abs(row.profit) / max) * 60)}px` }}
              aria-hidden
            />
          )}
          <span className={row.profit < 0 ? "neg" : ""}>{money(row.profit)}</span>
        </div>
      </td>
      <td className="num">{percent(row.marginPct)}</td>
    </>
  );
}
