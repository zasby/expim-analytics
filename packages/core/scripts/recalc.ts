import "./env.js";
import { createPool, drainQueue, enqueueFullRecalc } from "../src/index.js";

// pnpm recalc:full — полный пересчёт всех пар с начала времён (сверка инкрементального результата)
const pool = createPool();
if (process.argv.includes("--full")) {
  const pairs = await enqueueFullRecalc(pool);
  console.log(`Помечено пар: ${pairs}`);
}
const started = performance.now();
const r = await drainQueue(pool, { concurrency: 4 });
console.log(
  `Пересчитано пар: ${r.pairs}, событий: ${r.events}, распределений: ${r.allocations}, ` +
    `каскадов: ${r.cascaded} за ${Math.round(performance.now() - started)} мс`,
);
await pool.end();
