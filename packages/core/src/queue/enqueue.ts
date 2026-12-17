import type { Db } from "../db/pool.js";

export interface DirtyMark {
  productId: number;
  warehouseId: number;
  /** С какого момента пересчитать FIFO (и P&L). */
  fifoFrom?: Date | null;
  /** С какого момента пересобрать только P&L. */
  pnlFrom?: Date | null;
}

/**
 * Помечает пару грязной. Повторные пометки схлопываются через LEAST,
 * version растёт — обработчик поймёт, что за время его работы пришло новое.
 */
export async function enqueue(db: Db, mark: DirtyMark): Promise<void> {
  const fifo = mark.fifoFrom ?? null;
  const pnl = mark.pnlFrom ?? null;
  if (!fifo && !pnl) return;
  await db.query(
    `INSERT INTO recalc_queue (product_id, warehouse_id, fifo_dirty_from, pnl_dirty_from)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (product_id, warehouse_id) DO UPDATE SET
       fifo_dirty_from = LEAST(recalc_queue.fifo_dirty_from, EXCLUDED.fifo_dirty_from),
       pnl_dirty_from  = LEAST(recalc_queue.pnl_dirty_from, EXCLUDED.pnl_dirty_from),
       version         = recalc_queue.version + 1`,
    [mark.productId, mark.warehouseId, fifo, pnl],
  );
}
