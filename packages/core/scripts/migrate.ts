import "./env.js";
import { createPool } from "../src/db/pool.js";
import { migrate } from "../src/db/migrate.js";

const pool = createPool();
const applied = await migrate(pool, { reset: process.argv.includes("--reset") });
console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Nothing to migrate");
await pool.end();
