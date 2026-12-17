import { useState } from "react";
import type { DailyPoint } from "@expim/core";
import type { Json } from "../api";
import { businessDate, businessDateShort, money, moneyAxis } from "../format";
import { useWidth } from "./useWidth";

const SERIES = [
  { key: "revenue", label: "Выручка", color: "var(--series-1)" },
  { key: "profit", label: "Прибыль", color: "var(--series-2)" },
] as const;

const HEIGHT = 220;
const M = { top: 12, right: 72, bottom: 24, left: 56 };

interface Props {
  points: Json<DailyPoint>[];
  loading: boolean;
}

/** Выручка и прибыль по дням: две линии на одной оси в рублях, перекрестие с общей подсказкой. */
export function DailyChart({ points, loading }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>(800);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const plotW = Math.max(80, width - M.left - M.right);
  const plotH = HEIGHT - M.top - M.bottom;
  const values = points.flatMap((p) => [p.revenue, p.profit]);
  const [lo, hi] = niceDomain(Math.min(0, ...values), Math.max(1, ...values));
  const x = (i: number) => M.left + (points.length <= 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v: number) => M.top + plotH - ((v - lo) / (hi - lo)) * plotH;
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(plotW / 56))));
  const hasData = points.some((p) => p.revenue !== 0 || p.profit !== 0);

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left - M.left;
    const i = points.length <= 1 ? 0 : Math.round((px / plotW) * (points.length - 1));
    setHoverIdx(Math.max(0, Math.min(points.length - 1, i)));
  };

  const last = points[points.length - 1];
  const hovered = hoverIdx != null ? points[hoverIdx] : undefined;

  return (
    <section className={`card ${loading ? "loading" : ""}`}>
      <div className="card-head">
        <h2>Выручка и прибыль по дням</h2>
      </div>
      {!hasData ? (
        <p className="muted">За период нет продаж.</p>
      ) : (
        <>
          <div className="legend">
            {SERIES.map((s) => (
              <span key={s.key} className="legend-item">
                <span className="key-line" style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
          </div>
          <div className="chart" ref={ref}>
            <svg
              width={width}
              height={HEIGHT}
              role="img"
              aria-label="Выручка и прибыль по дням"
              onPointerMove={onMove}
              onPointerLeave={() => setHoverIdx(null)}
            >
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--axis)" : "var(--grid)"} />
                  <text x={M.left - 8} y={y(t) + 4} textAnchor="end">
                    {moneyAxis(t)}
                  </text>
                </g>
              ))}
              {points.map((p, i) =>
                i % labelEvery === 0 || i === points.length - 1 ? (
                  <text key={p.day} x={x(i)} y={HEIGHT - 6} textAnchor="middle">
                    {businessDateShort(p.day)}
                  </text>
                ) : null,
              )}
              {SERIES.map((s) => (
                <path
                  key={s.key}
                  d={points.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p[s.key])}`).join(" ")}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}
              {/* прямые подписи у конца линий: серия читается без легенды и без цвета */}
              {last &&
                endLabelYs(SERIES.map((s) => y(last[s.key]))).map((ly, si) => (
                  <text key={SERIES[si]!.key} x={x(points.length - 1) + 8} y={ly + 4} className="label">
                    {SERIES[si]!.label}
                  </text>
                ))}
              {hovered && hoverIdx != null && (
                <g>
                  <line x1={x(hoverIdx)} x2={x(hoverIdx)} y1={M.top} y2={M.top + plotH} stroke="var(--axis)" />
                  {SERIES.map((s) => (
                    <circle
                      key={s.key}
                      cx={x(hoverIdx)}
                      cy={y(hovered[s.key])}
                      r={4.5}
                      fill={s.color}
                      stroke="var(--surface)"
                      strokeWidth={2}
                    />
                  ))}
                </g>
              )}
            </svg>
            {hovered && hoverIdx != null && (
              <div
                className="tooltip"
                role="status"
                style={{ left: Math.min(x(hoverIdx) + 12, width - 170), top: M.top }}
              >
                <div className="tooltip-title">{businessDate(hovered.day)}</div>
                {SERIES.map((s) => (
                  <div key={s.key} className="tooltip-row">
                    <span>
                      <span className="key-line" style={{ background: s.color }} />
                      {s.label}
                    </span>
                    <strong>{money(hovered[s.key])}</strong>
                  </div>
                ))}
                <div className="tooltip-row">
                  <span>Расходы</span>
                  <strong>{money(hovered.expenses)}</strong>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** Разводит подписи концов линий ближе 14px друг к другу — вверх, чтобы не задеть подписи дат под осью. */
function endLabelYs(ys: number[]): number[] {
  // при равных значениях первая серия (выручка) остаётся сверху, как в легенде
  const order = ys.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v || b.i - a.i);
  for (let k = 1; k < order.length; k++) {
    const prev = order[k - 1]!;
    const cur = order[k]!;
    if (prev.v - cur.v < 14) cur.v = prev.v - 14;
  }
  const out = [...ys];
  for (const o of order) out[o.i] = o.v;
  return out;
}

function niceDomain(min: number, max: number): [number, number] {
  const span = max - min || 1;
  const step = 10 ** Math.floor(Math.log10(span / 4));
  const nice = [1, 2, 2.5, 5, 10].map((m) => m * step).find((s) => span / s <= 4) ?? step * 10;
  return [Math.floor(min / nice) * nice, Math.ceil(max / nice) * nice];
}
