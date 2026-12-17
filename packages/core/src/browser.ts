/**
 * Точка входа ядра для браузерной демо-сборки: без node-модулей и без runtime-зависимости от pg.
 * Пул подменяется адаптером над PGlite (apps/web/src/demo).
 */
export { withTx, type Db } from "./db/tx.js";
export { Ledger, ValidationError } from "./ledger/ledger.js";
export { drainQueue } from "./queue/worker.js";
export { getPnlReport } from "./pnl/report.js";
export { getStock } from "./pnl/stock.js";
export { getDrilldown } from "./pnl/drilldown.js";
export { getDailySeries, getReference, listPurchases, listSales } from "./pnl/operations.js";
export { loadFixture, type Fixture } from "./fixtures.js";
