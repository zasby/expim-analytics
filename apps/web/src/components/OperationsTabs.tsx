import type { PurchaseListItem, SaleListItem, StockReport } from "@expim/core";
import type { Json } from "../api";
import { dateTime, money, shortDate } from "../format";

export type TabId = "sales" | "purchases" | "stock";

interface Props {
  tab: TabId;
  onTab: (t: TabId) => void;
  sales: Json<SaleListItem>[] | undefined;
  purchases: Json<PurchaseListItem>[] | undefined;
  stock: Json<StockReport> | undefined;
  stockDate: string;
  loading: boolean;
}

const TABS: { id: TabId; label: string }[] = [
  { id: "sales", label: "Продажи" },
  { id: "purchases", label: "Поступления" },
  { id: "stock", label: "Остатки по партиям" },
];

export function OperationsTabs({ tab, onTab, sales, purchases, stock, stockDate, loading }: Props) {
  return (
    <section className={`card ${loading ? "loading" : ""}`} id="operations">
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" className="tab" aria-selected={tab === t.id} onClick={() => onTab(t.id)}>
            {t.label}
            {t.id === "sales" && sales ? ` · ${sales.length}` : ""}
            {t.id === "purchases" && purchases ? ` · ${purchases.length}` : ""}
          </button>
        ))}
      </div>
      <div className="table-wrap">
        {tab === "sales" && <SalesTable rows={sales ?? []} />}
        {tab === "purchases" && <PurchasesTable rows={purchases ?? []} />}
        {tab === "stock" && <StockTable stock={stock} date={stockDate} />}
      </div>
    </section>
  );
}

function SalesTable({ rows }: { rows: Json<SaleListItem>[] }) {
  if (!rows.length) return <p className="muted">За период нет продаж.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Дата</th>
          <th>Площадка</th>
          <th>Товар</th>
          <th className="num">Кол-во</th>
          <th className="num">Цена</th>
          <th className="num">Выручка</th>
          <th className="num">Себестоимость FIFO</th>
          <th className="num">Расходы</th>
          <th className="num">Прибыль</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => (
          <tr key={s.id}>
            <td className="secondary">{dateTime(s.occurredAt)}</td>
            <td>{s.marketplaceName}</td>
            <td>
              {s.productName}
              {s.uncovered && <span className="flag">не хватило остатка</span>}
            </td>
            <td className="num">{s.qty}</td>
            <td className="num secondary">{money(s.unitPrice)}</td>
            <td className="num">{money(s.revenue)}</td>
            <td className="num secondary">{money(s.cogs)}</td>
            <td className="num secondary">{money(s.expenses)}</td>
            <td className={`num ${s.profit < 0 ? "neg" : ""}`}>{money(s.profit)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PurchasesTable({ rows }: { rows: Json<PurchaseListItem>[] }) {
  if (!rows.length) return <p className="muted">За период нет поступлений.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Дата</th>
          <th>Товар</th>
          <th>Склад</th>
          <th className="num">Кол-во</th>
          <th className="num">Цена закупки</th>
          <th className="num">Сумма</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.id}>
            <td className="secondary">{dateTime(p.occurredAt)}</td>
            <td>{p.productName}</td>
            <td className="secondary">{p.warehouseName}</td>
            <td className="num">{p.qty}</td>
            <td className="num secondary">{money(p.unitCost)}</td>
            <td className="num">{money(p.amount)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StockTable({ stock, date }: { stock: Json<StockReport> | undefined; date: string }) {
  if (!stock?.layers.length) return <p className="muted">На {date} остатков нет.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Товар</th>
          <th>Склад</th>
          <th>Партия от</th>
          <th className="num">Остаток</th>
          <th className="num">Цена закупки</th>
          <th className="num">Стоимость</th>
        </tr>
      </thead>
      <tbody>
        {stock.layers.map((l) => (
          <tr key={l.layerId}>
            <td>{l.productName}</td>
            <td className="secondary">{l.warehouseName}</td>
            <td className="secondary">{shortDate(l.purchasedAt)}</td>
            <td className="num">{l.qty} шт</td>
            <td className="num secondary">{money(l.unitCost)}</td>
            <td className="num">{money(l.value)}</td>
          </tr>
        ))}
        <tr className="total">
          <td colSpan={5}>Итого на {date}</td>
          <td className="num">{money(stock.totalValue)}</td>
        </tr>
      </tbody>
    </table>
  );
}
