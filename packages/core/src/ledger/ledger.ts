import type pg from "pg";
import { withTx, type Db } from "../db/pool.js";
import { enqueue } from "../queue/enqueue.js";
import { lockPairs } from "../queue/locks.js";
import { recalcPair } from "../fifo/recalc.js";
import { minDate } from "./order.js";

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export type ExpenseType = "commission" | "logistics" | "ads";

export interface PurchaseInput {
  productId: number;
  warehouseId: number;
  qty: number;
  unitCost: number;
  occurredAt: Date;
}

export interface SaleInput {
  marketplaceId: number;
  productId: number;
  warehouseId: number;
  qty: number;
  unitPrice: number;
  occurredAt: Date;
}

export interface ReturnInput {
  saleId: number;
  qty: number;
  occurredAt: Date;
}

export interface TransferInput {
  productId: number;
  fromWarehouseId: number;
  toWarehouseId: number;
  qty: number;
  occurredAt: Date;
}

export interface ExpenseInput {
  marketplaceId: number;
  productId: number;
  type: ExpenseType;
  amount: number;
  occurredAt: Date;
  /** Склад берётся из продажи, если она указана. */
  saleId?: number | null;
  warehouseId?: number;
}

interface PurchaseRow {
  id: number;
  product_id: number;
  warehouse_id: number;
  qty: number;
  unit_cost: number;
  occurred_at: Date;
}

interface SaleRow {
  id: number;
  marketplace_id: number;
  product_id: number;
  warehouse_id: number;
  qty: number;
  unit_price: number;
  occurred_at: Date;
}

/**
 * Запись первичных операций. Каждый метод в одной транзакции пишет операцию
 * и помечает затронутые пары в recalc_queue (классификация изменений — design D5).
 * Методы с суффиксом Tx работают внутри уже открытой транзакции.
 */
export class Ledger {
  constructor(private readonly pool: pg.Pool) {}

  recordPurchase(input: PurchaseInput) {
    return withTx(this.pool, (c) => recordPurchaseTx(c, input));
  }

  updatePurchase(id: number, patch: Partial<Pick<PurchaseInput, "qty" | "unitCost" | "occurredAt" | "warehouseId">>) {
    return withTx(this.pool, (c) => updatePurchaseTx(c, id, patch));
  }

  recordSale(input: SaleInput, opts: { validateStock?: boolean } = {}) {
    return withTx(this.pool, (c) => recordSaleTx(c, input, opts));
  }

  updateSale(id: number, patch: Partial<Omit<SaleInput, "productId">>) {
    return withTx(this.pool, (c) => updateSaleTx(c, id, patch));
  }

  recordReturn(input: ReturnInput) {
    return withTx(this.pool, (c) => recordReturnTx(c, input));
  }

  recordTransfer(input: TransferInput) {
    return withTx(this.pool, (c) => recordTransferTx(c, input));
  }

  recordExpense(input: ExpenseInput) {
    return withTx(this.pool, (c) => recordExpenseTx(c, input));
  }

  updateExpense(id: number, patch: Partial<Pick<ExpenseInput, "amount" | "occurredAt">>) {
    return withTx(this.pool, (c) => updateExpenseTx(c, id, patch));
  }
}

export async function recordPurchaseTx(db: Db, p: PurchaseInput): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO purchases (product_id, warehouse_id, qty, unit_cost, occurred_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [p.productId, p.warehouseId, p.qty, p.unitCost, p.occurredAt],
  );
  const id = rows[0]!.id;
  await db.query(
    `INSERT INTO stock_layers (product_id, warehouse_id, origin_purchase_id, purchase_id, unit_cost,
                               fifo_ts, fifo_id, created_ts, created_event_id, qty_in)
     VALUES ($1, $2, $3, $3, $4, $5, $3, $5, $3, $6)`,
    [p.productId, p.warehouseId, id, p.unitCost, p.occurredAt, p.qty],
  );
  await enqueue(db, { productId: p.productId, warehouseId: p.warehouseId, fifoFrom: p.occurredAt });
  return id;
}

export async function updatePurchaseTx(
  db: Db,
  id: number,
  patch: Partial<Pick<PurchaseInput, "qty" | "unitCost" | "occurredAt" | "warehouseId">>,
): Promise<void> {
  const old = await one<PurchaseRow>(db, "SELECT * FROM purchases WHERE id = $1 FOR UPDATE", [id], "purchase");
  const next = {
    qty: patch.qty ?? old.qty,
    unitCost: patch.unitCost ?? old.unit_cost,
    occurredAt: patch.occurredAt ?? old.occurred_at,
    warehouseId: patch.warehouseId ?? old.warehouse_id,
  };
  await db.query(
    `UPDATE purchases SET qty = $2, unit_cost = $3, occurred_at = $4, warehouse_id = $5, updated_at = now()
     WHERE id = $1`,
    [id, next.qty, next.unitCost, next.occurredAt, next.warehouseId],
  );
  await db.query(
    `UPDATE stock_layers SET qty_in = $2, unit_cost = $3, fifo_ts = $4, created_ts = $4, warehouse_id = $5
     WHERE purchase_id = $1`,
    [id, next.qty, next.unitCost, next.occurredAt, next.warehouseId],
  );

  const movedInTime = next.occurredAt.getTime() !== old.occurred_at.getTime();
  const structural = next.qty !== old.qty || movedInTime || next.warehouseId !== old.warehouse_id;
  if (structural) {
    const from = minDate(old.occurred_at, next.occurredAt);
    await enqueue(db, { productId: old.product_id, warehouseId: old.warehouse_id, fifoFrom: from });
    if (next.warehouseId !== old.warehouse_id) {
      await enqueue(db, { productId: old.product_id, warehouseId: next.warehouseId, fifoFrom: from });
    }
    if (movedInTime) {
      // fifo_ts слоёв, переехавших перемещениями, тоже зависит от даты поступления
      await db.query("UPDATE stock_layers SET fifo_ts = $2 WHERE origin_purchase_id = $1", [id, next.occurredAt]);
      await markTransferredLayers(db, id, old.product_id);
    }
  }
  if (next.unitCost !== old.unit_cost) {
    await reprice(db, id, old.product_id, next.unitCost);
  }
}

/**
 * Reprice без replay: цена закупки однозначно связана с origin_purchase_id,
 * поэтому обновляем её во всех слоях и распределениях по всем складам
 * и пересобираем только P&L с самого раннего затронутого распределения.
 */
async function reprice(db: Db, purchaseId: number, productId: number, unitCost: number): Promise<void> {
  await db.query("UPDATE stock_layers SET unit_cost = $2 WHERE origin_purchase_id = $1", [purchaseId, unitCost]);
  const { rows } = await db.query<{ warehouse_id: number; from: Date }>(
    `WITH upd AS (
       UPDATE fifo_allocations SET unit_cost = $3
       WHERE product_id = $1 AND origin_purchase_id = $2
       RETURNING warehouse_id, order_ts
     )
     SELECT warehouse_id, MIN(order_ts) AS from FROM upd GROUP BY warehouse_id`,
    [productId, purchaseId, unitCost],
  );
  for (const r of rows) {
    await enqueue(db, { productId, warehouseId: r.warehouse_id, pnlFrom: r.from });
  }
}

/** Склады, куда переехали слои поступления, становятся грязными с момента их прихода. */
async function markTransferredLayers(db: Db, purchaseId: number, productId: number): Promise<void> {
  const { rows } = await db.query<{ warehouse_id: number; from: Date }>(
    `SELECT warehouse_id, MIN(created_ts) AS from FROM stock_layers
     WHERE origin_purchase_id = $1 AND transfer_id IS NOT NULL GROUP BY warehouse_id`,
    [purchaseId],
  );
  for (const r of rows) {
    await enqueue(db, { productId, warehouseId: r.warehouse_id, fifoFrom: r.from });
  }
}

export async function recordSaleTx(db: Db, s: SaleInput, opts: { validateStock?: boolean } = {}): Promise<number> {
  await assertWarehouseServesMarketplace(db, s.warehouseId, s.marketplaceId);
  if (opts.validateStock) {
    // проверка и запись под локом пары: параллельная продажа не пройдёт ту же проверку
    await lockPairs(db, s.productId, s.warehouseId, s.occurredAt);
  }
  const before = opts.validateStock ? await uncoveredQty(db, s.productId, s.warehouseId) : 0;
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO sales (marketplace_id, product_id, warehouse_id, qty, unit_price, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [s.marketplaceId, s.productId, s.warehouseId, s.qty, s.unitPrice, s.occurredAt],
  );
  await enqueue(db, { productId: s.productId, warehouseId: s.warehouseId, fifoFrom: s.occurredAt });
  if (opts.validateStock) {
    // Пробный пересчёт хвоста в этой же транзакции: продажа задним числом не должна
    // оставить без себестоимости ни себя, ни более поздние продажи и перемещения.
    await recalcPair(db, s.productId, s.warehouseId, s.occurredAt, null);
    const shortage = (await uncoveredQty(db, s.productId, s.warehouseId)) - before;
    if (shortage > 0) {
      throw new ValidationError(`Недостаточно остатка: доступно ${Math.max(0, s.qty - shortage)}, запрошено ${s.qty}`);
    }
  }
  return rows[0]!.id;
}

/** Сколько единиц пары сейчас списано без слоя (не покрыто остатком). */
async function uncoveredQty(db: Db, productId: number, warehouseId: number): Promise<number> {
  const { rows } = await db.query<{ qty: number }>(
    `SELECT COALESCE(SUM(qty), 0) AS qty FROM fifo_allocations
     WHERE product_id = $1 AND warehouse_id = $2 AND layer_id IS NULL AND qty > 0`,
    [productId, warehouseId],
  );
  return rows[0]!.qty;
}

/** Со склада FBO можно продавать только на его площадке. */
async function assertWarehouseServesMarketplace(db: Db, warehouseId: number, marketplaceId: number): Promise<void> {
  const { rows } = await db.query<{ type: string; marketplace_id: number | null }>(
    "SELECT type, marketplace_id FROM warehouses WHERE id = $1",
    [warehouseId],
  );
  const w = rows[0];
  if (!w) throw new ValidationError("Склад не найден");
  if (w.type === "fbo" && w.marketplace_id !== marketplaceId) {
    throw new ValidationError("Со склада FBO можно продавать только на его площадке");
  }
}

export async function updateSaleTx(db: Db, id: number, patch: Partial<Omit<SaleInput, "productId">>): Promise<void> {
  const old = await one<SaleRow>(db, "SELECT * FROM sales WHERE id = $1 FOR UPDATE", [id], "sale");
  const next = {
    marketplaceId: patch.marketplaceId ?? old.marketplace_id,
    warehouseId: patch.warehouseId ?? old.warehouse_id,
    qty: patch.qty ?? old.qty,
    unitPrice: patch.unitPrice ?? old.unit_price,
    occurredAt: patch.occurredAt ?? old.occurred_at,
  };
  await assertWarehouseServesMarketplace(db, next.warehouseId, next.marketplaceId);
  // исправление продажи не должно сделать возвраты по ней невозможными
  const { rows: ret } = await db.query<{ returned: number; first_return: Date | null }>(
    "SELECT COALESCE(SUM(qty), 0) AS returned, MIN(occurred_at) AS first_return FROM returns WHERE sale_id = $1",
    [id],
  );
  const { returned, first_return } = ret[0]!;
  if (next.qty < returned) {
    throw new ValidationError(`По продаже уже возвращено ${returned} шт — количество не может быть меньше`);
  }
  if (first_return && next.occurredAt >= first_return) {
    throw new ValidationError("Продажа не может быть позже или в момент возврата по ней");
  }
  await db.query(
    `UPDATE sales SET marketplace_id = $2, warehouse_id = $3, qty = $4, unit_price = $5, occurred_at = $6,
                      updated_at = now()
     WHERE id = $1`,
    [id, next.marketplaceId, next.warehouseId, next.qty, next.unitPrice, next.occurredAt],
  );
  if (next.warehouseId !== old.warehouse_id) {
    await db.query("UPDATE returns SET warehouse_id = $2 WHERE sale_id = $1", [id, next.warehouseId]);
    await db.query("UPDATE expenses SET warehouse_id = $2 WHERE sale_id = $1", [id, next.warehouseId]);
  }
  const from = minDate(old.occurred_at, next.occurredAt);
  const structural =
    next.qty !== old.qty ||
    next.warehouseId !== old.warehouse_id ||
    next.occurredAt.getTime() !== old.occurred_at.getTime();
  if (structural) {
    // returns/expenses этой продажи могли быть раньше её нового момента — берём минимум
    const { rows } = await db.query<{ from: Date | null }>(
      `SELECT LEAST((SELECT MIN(occurred_at) FROM returns WHERE sale_id = $1),
                    (SELECT MIN(occurred_at) FROM expenses WHERE sale_id = $1)) AS from`,
      [id],
    );
    const fifoFrom = minDate(from, rows[0]?.from);
    await enqueue(db, { productId: old.product_id, warehouseId: old.warehouse_id, fifoFrom });
    if (next.warehouseId !== old.warehouse_id) {
      await enqueue(db, { productId: old.product_id, warehouseId: next.warehouseId, fifoFrom });
    }
  } else if (next.unitPrice !== old.unit_price || next.marketplaceId !== old.marketplace_id) {
    await enqueue(db, { productId: old.product_id, warehouseId: old.warehouse_id, pnlFrom: from });
  }
}

export async function recordReturnTx(db: Db, r: ReturnInput): Promise<number> {
  const sale = await one<SaleRow>(db, "SELECT * FROM sales WHERE id = $1 FOR UPDATE", [r.saleId], "sale");
  const { rows: ret } = await db.query<{ returned: number }>(
    "SELECT COALESCE(SUM(qty), 0) AS returned FROM returns WHERE sale_id = $1",
    [r.saleId],
  );
  const returnable = sale.qty - ret[0]!.returned;
  if (r.qty > returnable) {
    throw new ValidationError(`Возврат ${r.qty} шт больше доступного к возврату (${returnable} шт)`);
  }
  // строго позже: при равном моменте возврат (rank 1) провёлся бы раньше своей продажи (rank 2)
  if (r.occurredAt <= sale.occurred_at) {
    throw new ValidationError("Возврат должен быть позже продажи");
  }
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO returns (sale_id, product_id, warehouse_id, qty, occurred_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [r.saleId, sale.product_id, sale.warehouse_id, r.qty, r.occurredAt],
  );
  await enqueue(db, { productId: sale.product_id, warehouseId: sale.warehouse_id, fifoFrom: r.occurredAt });
  return rows[0]!.id;
}

export async function recordTransferTx(db: Db, t: TransferInput): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO transfers (product_id, from_warehouse_id, to_warehouse_id, qty, occurred_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [t.productId, t.fromWarehouseId, t.toWarehouseId, t.qty, t.occurredAt],
  );
  // склад назначения пометит пересчёт источника, когда появятся слои перемещения
  await enqueue(db, { productId: t.productId, warehouseId: t.fromWarehouseId, fifoFrom: t.occurredAt });
  return rows[0]!.id;
}

export async function recordExpenseTx(db: Db, e: ExpenseInput): Promise<number> {
  let warehouseId = e.warehouseId;
  if (e.saleId != null) {
    const sale = await one<SaleRow>(db, "SELECT * FROM sales WHERE id = $1", [e.saleId], "sale");
    if (sale.product_id !== e.productId || sale.marketplace_id !== e.marketplaceId) {
      throw new ValidationError("Расход относится к другому товару или площадке, чем продажа");
    }
    warehouseId = sale.warehouse_id;
  }
  if (warehouseId == null) throw new ValidationError("Для расхода без продажи нужен склад");
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO expenses (marketplace_id, product_id, warehouse_id, sale_id, type, amount, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [e.marketplaceId, e.productId, warehouseId, e.saleId ?? null, e.type, e.amount, e.occurredAt],
  );
  await enqueue(db, { productId: e.productId, warehouseId, pnlFrom: e.occurredAt });
  return rows[0]!.id;
}

export async function updateExpenseTx(
  db: Db,
  id: number,
  patch: Partial<Pick<ExpenseInput, "amount" | "occurredAt">>,
): Promise<void> {
  const old = await one<{ product_id: number; warehouse_id: number; amount: number; occurred_at: Date }>(
    db,
    "SELECT * FROM expenses WHERE id = $1 FOR UPDATE",
    [id],
    "expense",
  );
  const amount = patch.amount ?? old.amount;
  const occurredAt = patch.occurredAt ?? old.occurred_at;
  await db.query("UPDATE expenses SET amount = $2, occurred_at = $3, updated_at = now() WHERE id = $1", [
    id,
    amount,
    occurredAt,
  ]);
  await enqueue(db, {
    productId: old.product_id,
    warehouseId: old.warehouse_id,
    pnlFrom: minDate(old.occurred_at, occurredAt),
  });
}

async function one<T extends pg.QueryResultRow>(db: Db, sql: string, params: unknown[], what: string): Promise<T> {
  const { rows } = await db.query<T>(sql, params);
  if (!rows[0]) throw new ValidationError(`${what} not found`);
  return rows[0];
}
