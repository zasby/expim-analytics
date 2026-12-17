import type { Db } from "../db/pool.js";

/**
 * Advisory-локи на пару (товар, склад) и на склады назначения перемещений из её хвоста:
 * пересчёт пары меняет и их слои. Берутся в порядке warehouse_id, чтобы два пересчёта
 * не захватили их крест-накрест. Ключ — 64-битный хэш пары (id могут быть больше 2^31).
 */
export async function lockPairs(db: Db, productId: number, warehouseId: number, fifoFrom: Date | null): Promise<void> {
  const warehouses = new Set([warehouseId]);
  if (fifoFrom) {
    const { rows } = await db.query<{ to_warehouse_id: number }>(
      `SELECT DISTINCT to_warehouse_id FROM transfers
       WHERE product_id = $1 AND from_warehouse_id = $2 AND occurred_at >= $3`,
      [productId, warehouseId, fifoFrom],
    );
    for (const r of rows) warehouses.add(r.to_warehouse_id);
  }
  for (const w of [...warehouses].sort((a, b) => a - b)) {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))", [productId, w]);
  }
}
