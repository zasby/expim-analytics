import { readFileSync } from "node:fs";

/** Текст отчётного запроса из sql/pnl_report.sql. В браузерной сборке подменяется на reportSql.browser.ts. */
export const PNL_REPORT_SQL = readFileSync(new URL("../../sql/pnl_report.sql", import.meta.url), "utf8");
