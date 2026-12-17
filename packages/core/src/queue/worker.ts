import type pg from "pg";
import { withTx } from "../db/pool.js";
import { recalcPair, type RecalcStats } from "../fifo/recalc.js";
import { EPOCH } from "../ledger/order.js";

const LEASE = "5 minutes";

export interface Claimed {
  product_id: number;
  warehouse_id: number;
  fifo_dirty_from: Date | null;
  pnl_dirty_from: Date | null;
  version: number;
}

/**
 * Берёт одну пару в аренду. Транзакция короткая: строку не держим заблокированной
 * всё время пересчёта, иначе встречные каскады (A→B, B→A) приводили бы к взаимоблокировке.
 */
export async function claim(pool: pg.Pool): Promise<Claimed | null> {
  const { rows } = await pool.query<Claimed>(
    `UPDATE recalc_queue q SET locked_until = now() + interval '${LEASE}'
     WHERE (q.product_id, q.warehouse_id) = (
       SELECT product_id, warehouse_id FROM recalc_queue
       WHERE locked_until IS NULL OR locked_until < now()
       ORDER BY enqueued_at, product_id, warehouse_id
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING q.product_id, q.warehouse_id, q.fifo_dirty_from, q.pnl_dirty_from, q.version`,
  );
  return rows[0] ?? null;
}

/**
 * Обрабатывает одну пару: пересчёт в своей транзакции под advisory-локом пары,
 * затем отдельной транзакцией снимает пометку — только если за время работы не пришло новых
 * (version не изменилась). Иначе снимает аренду, и пара будет пересчитана ещё раз.
 * Падение между шагами безопасно: аренда истечёт, пересчёт идемпотентен.
 */
export async function processClaimed(pool: pg.Pool, job: Claimed): Promise<RecalcStats> {
  let stats: RecalcStats;
  try {
    stats = await withTx(pool, async (c) => {
      await lockPairs(c, job);
      return recalcPair(c, job.product_id, job.warehouse_id, job.fifo_dirty_from, job.pnl_dirty_from);
    });
  } catch (err) {
    await pool.query("UPDATE recalc_queue SET locked_until = NULL WHERE product_id = $1 AND warehouse_id = $2", [
      job.product_id,
      job.warehouse_id,
    ]);
    throw err;
  }
  const { rowCount } = await pool.query(
    "DELETE FROM recalc_queue WHERE product_id = $1 AND warehouse_id = $2 AND version = $3",
    [job.product_id, job.warehouse_id, job.version],
  );
  if (!rowCount) {
    await pool.query("UPDATE recalc_queue SET locked_until = NULL WHERE product_id = $1 AND warehouse_id = $2", [
      job.product_id,
      job.warehouse_id,
    ]);
  }
  return stats;
}

/**
 * Advisory-локи на пару и на склады назначения перемещений из её хвоста (их слои пересчёт
 * тоже меняет). Берутся в порядке warehouse_id — так два обработчика не захватят их крест-накрест.
 */
async function lockPairs(c: pg.PoolClient, job: Claimed): Promise<void> {
  const warehouses = new Set([job.warehouse_id]);
  if (job.fifo_dirty_from) {
    const { rows } = await c.query<{ to_warehouse_id: number }>(
      `SELECT DISTINCT to_warehouse_id FROM transfers
       WHERE product_id = $1 AND from_warehouse_id = $2 AND occurred_at >= $3`,
      [job.product_id, job.warehouse_id, job.fifo_dirty_from],
    );
    for (const r of rows) warehouses.add(r.to_warehouse_id);
  }
  for (const w of [...warehouses].sort((a, b) => a - b)) {
    await c.query("SELECT pg_advisory_xact_lock($1::int, $2::int)", [job.product_id, w]);
  }
}

export interface DrainResult {
  pairs: number;
  events: number;
  allocations: number;
  cascaded: number;
}

/**
 * Разбирает очередь до конца. concurrency > 1 — параллельные обработчики на разных парах
 * (SKIP LOCKED + аренда не дают двум обработчикам взять одну пару).
 */
export async function drainQueue(pool: pg.Pool, { concurrency = 1 } = {}): Promise<DrainResult> {
  const total: DrainResult = { pairs: 0, events: 0, allocations: 0, cascaded: 0 };
  let failed = false;
  const loop = async () => {
    while (!failed) {
      const job = await claim(pool);
      if (!job) return;
      const s = await processClaimed(pool, job);
      total.pairs++;
      total.events += s.events;
      total.allocations += s.allocations;
      total.cascaded += s.cascaded;
    }
  };
  // при ошибке одного обработчика останавливаем остальные и дожидаемся их, затем пробрасываем ошибку
  const results = await Promise.allSettled(
    Array.from({ length: concurrency }, () =>
      loop().catch((err) => {
        failed = true;
        throw err;
      }),
    ),
  );
  const rejected = results.find((r) => r.status === "rejected");
  if (rejected) throw (rejected as PromiseRejectedResult).reason;
  return total;
}

/** Помечает все пары для полного пересчёта с начала времён (сверка инкрементального результата). */
export async function enqueueFullRecalc(pool: pg.Pool): Promise<number> {
  const { rowCount } = await pool.query(
    `INSERT INTO recalc_queue (product_id, warehouse_id, fifo_dirty_from)
     SELECT DISTINCT product_id, warehouse_id, $1::timestamptz FROM (
       SELECT product_id, warehouse_id FROM purchases
       UNION SELECT product_id, warehouse_id FROM sales
       UNION SELECT product_id, from_warehouse_id FROM transfers
       UNION SELECT product_id, to_warehouse_id FROM transfers
       UNION SELECT product_id, warehouse_id FROM expenses
     ) p
     ON CONFLICT (product_id, warehouse_id) DO UPDATE SET
       fifo_dirty_from = EXCLUDED.fifo_dirty_from, version = recalc_queue.version + 1`,
    [EPOCH],
  );
  return rowCount ?? 0;
}
