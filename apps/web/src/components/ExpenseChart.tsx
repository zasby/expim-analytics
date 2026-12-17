import { useState } from "react";
import type { PnlRow } from "@expim/core";
import type { Json } from "../api";
import { money, percent } from "../format";
import { useWidth } from "./useWidth";

const TYPES = [
  { key: "commission", label: "Комиссия", color: "var(--series-1)" },
  { key: "logistics", label: "Логистика", color: "var(--series-2)" },
  { key: "ads", label: "Реклама", color: "var(--series-3)" },
] as const;

type TypeKey = (typeof TYPES)[number]["key"];

interface Props {
  rows: Json<PnlRow>[];
  loading: boolean;
}

const LABEL_W = 96;
const VALUE_W = 72;
const BAR_H = 22;
const ROW_H = 44;
const GAP = 2;

/** Расходы по площадкам: горизонтальные столбцы с накоплением по типу расхода. */
export function ExpenseChart({ rows, loading }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>(400);
  const [hover, setHover] = useState<{ x: number; y: number; mp: string; type: TypeKey; value: number; share: number } | null>(null);
  const marketplaces = rows.filter((r) => r.level === "marketplace").sort((a, b) => b.expenses - a.expenses);
  const max = Math.max(1, ...marketplaces.map((m) => m.expenses));
  const plotW = Math.max(60, width - LABEL_W - VALUE_W);
  const height = marketplaces.length * ROW_H;

  return (
    <section className={`card ${loading ? "loading" : ""}`}>
      <div className="card-head">
        <h2>Расходы по площадкам</h2>
        <span className="hint muted">комиссия, логистика, реклама</span>
      </div>
      {marketplaces.length === 0 ? (
        <p className="muted">За период нет расходов.</p>
      ) : (
        <>
          <div className="legend">
            {TYPES.map((t) => (
              <span key={t.key} className="legend-item">
                <span className="key-rect" style={{ background: t.color }} />
                {t.label}
              </span>
            ))}
          </div>
          <div className="chart" ref={ref} onPointerLeave={() => setHover(null)}>
            <svg width={width} height={height} role="img" aria-label="Расходы по площадкам">
              {marketplaces.map((m, i) => {
                const y = i * ROW_H + (ROW_H - BAR_H) / 2;
                let x = LABEL_W;
                const segments = TYPES.map((t) => ({ ...t, value: m[t.key] })).filter((s) => s.value > 0);
                return (
                  <g key={m.marketplaceId}>
                    <text x={0} y={y + BAR_H / 2 + 4} className="label">
                      {m.marketplaceName}
                    </text>
                    {segments.map((s, si) => {
                      const w = Math.max(2, (s.value / max) * plotW - (si < segments.length - 1 ? GAP : 0));
                      const isLast = si === segments.length - 1;
                      const rect = (
                        <path
                          key={s.key}
                          d={barPath(x, y, w, BAR_H, isLast ? 4 : 0)}
                          fill={s.color}
                          opacity={hover && (hover.mp !== m.marketplaceName || hover.type !== s.key) ? 0.55 : 1}
                          onPointerMove={(e) => {
                            const box = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                            setHover({
                              x: e.clientX - box.left,
                              y: e.clientY - box.top,
                              mp: m.marketplaceName ?? "",
                              type: s.key,
                              value: s.value,
                              share: (s.value / m.expenses) * 100,
                            });
                          }}
                        />
                      );
                      x += w + GAP;
                      return rect;
                    })}
                    <text x={LABEL_W + (m.expenses / max) * plotW + 8} y={y + BAR_H / 2 + 4} className="value-label">
                      {money(m.expenses)}
                    </text>
                  </g>
                );
              })}
            </svg>
            {hover && (
              <div className="tooltip" style={{ left: Math.min(hover.x + 12, width - 160), top: hover.y + 12 }}>
                <div className="tooltip-title">{hover.mp}</div>
                <div className="tooltip-row">
                  <span>
                    <span className="key-line" style={{ background: TYPES.find((t) => t.key === hover.type)!.color }} />
                    {TYPES.find((t) => t.key === hover.type)!.label}
                  </span>
                  <strong>{money(hover.value)}</strong>
                </div>
                <div className="tooltip-row">
                  <span>доля в расходах площадки</span>
                  <strong>{percent(hover.share)}</strong>
                </div>
              </div>
            )}
          </div>
          {/* те же суммы таблицей: значения доступны без наведения */}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Площадка</th>
                  {TYPES.map((t) => (
                    <th key={t.key} className="num">
                      {t.label}
                    </th>
                  ))}
                  <th className="num">Всего</th>
                  <th className="num">от выручки</th>
                </tr>
              </thead>
              <tbody>
                {marketplaces.map((m) => (
                  <tr key={m.marketplaceId}>
                    <td>{m.marketplaceName}</td>
                    {TYPES.map((t) => (
                      <td key={t.key} className="num secondary">
                        {money(m[t.key])}
                      </td>
                    ))}
                    <td className="num">{money(m.expenses)}</td>
                    <td className="num">{m.revenue ? percent((m.expenses / m.revenue) * 100) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** Прямоугольник со скруглением только правого (конечного) края. */
function barPath(x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  return `M${x},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h - rr} Q${x + w},${y + h} ${x + w - rr},${y + h} H${x} Z`;
}
