import "./env.js";
import { createPool } from "@expim/core";
import { buildApp } from "./app.js";

const pool = createPool();
const app = buildApp(pool, { logger: true });
const port = Number(process.env.API_PORT ?? 3001);

await app.listen({ port, host: "127.0.0.1" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
