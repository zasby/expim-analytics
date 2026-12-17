import Fastify, { type FastifyInstance } from "fastify";
import type pg from "pg";
import {
  drainQueue,
  getDailySeries,
  getDrilldown,
  getPnlReport,
  getReference,
  getStock,
  Ledger,
  listPurchases,
  listSales,
  ValidationError,
} from "@expim/core";

const DATE = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
const PERIOD_QUERY = {
  type: "object",
  required: ["from", "to"],
  properties: { from: DATE, to: DATE },
} as const;

interface Period {
  from: string;
  to: string;
}

/** Деньги — копейки, даты — бизнес-даты YYYY-MM-DD (Europe/Moscow). */
export function buildApp(pool: pg.Pool, opts: { logger?: boolean } = {}): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? false });
  const ledger = new Ledger(pool);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ValidationError) return reply.status(400).send({ error: err.message });
    const e = err as { validation?: unknown; message: string; statusCode?: number };
    if (e.validation) return reply.status(400).send({ error: e.message });
    app.log.error(err);
    return reply.status(e.statusCode ?? 500).send({ error: e.statusCode ? e.message : "Внутренняя ошибка" });
  });

  const assertPeriod = (p: Period) => {
    if (p.from > p.to) throw new ValidationError("Начало периода позже конца");
  };

  app.get("/api/reference", () => getReference(pool));

  app.get<{ Querystring: Period }>("/api/report", { schema: { querystring: PERIOD_QUERY } }, (req) => {
    assertPeriod(req.query);
    return getPnlReport(pool, req.query);
  });

  app.get<{ Querystring: Period }>("/api/daily", { schema: { querystring: PERIOD_QUERY } }, (req) => {
    assertPeriod(req.query);
    return getDailySeries(pool, req.query);
  });

  app.get<{ Querystring: { asOf?: string } }>(
    "/api/stock",
    { schema: { querystring: { type: "object", properties: { asOf: DATE } } } },
    (req) => getStock(pool, { asOf: req.query.asOf }),
  );

  app.get<{ Querystring: Period & { productId?: number; marketplaceId?: number } }>(
    "/api/drilldown",
    {
      schema: {
        querystring: {
          type: "object",
          required: ["from", "to"],
          properties: { from: DATE, to: DATE, productId: { type: "integer" }, marketplaceId: { type: "integer" } },
        },
      },
    },
    (req) => {
      assertPeriod(req.query);
      return getDrilldown(pool, req.query);
    },
  );

  app.get<{ Querystring: Period }>("/api/purchases", { schema: { querystring: PERIOD_QUERY } }, (req) => {
    assertPeriod(req.query);
    return listPurchases(pool, req.query);
  });

  app.get<{ Querystring: Period }>("/api/sales", { schema: { querystring: PERIOD_QUERY } }, (req) => {
    assertPeriod(req.query);
    return listSales(pool, req.query);
  });

  const positiveInt = { type: "integer", minimum: 1 } as const;
  const money = { type: "integer", minimum: 0 } as const;
  const timestamp = { type: "string", format: "date-time" } as const;

  app.post<{
    Body: { productId: number; warehouseId: number; qty: number; unitCost: number; occurredAt: string };
  }>(
    "/api/purchases",
    {
      schema: {
        body: {
          type: "object",
          required: ["productId", "warehouseId", "qty", "unitCost", "occurredAt"],
          additionalProperties: false,
          properties: { productId: positiveInt, warehouseId: positiveInt, qty: positiveInt, unitCost: money, occurredAt: timestamp },
        },
      },
    },
    async (req, reply) => {
      const id = await ledger.recordPurchase({ ...req.body, occurredAt: new Date(req.body.occurredAt) });
      await drainQueue(pool);
      return reply.status(201).send({ id });
    },
  );

  app.post<{
    Body: {
      marketplaceId: number;
      productId: number;
      warehouseId: number;
      qty: number;
      unitPrice: number;
      occurredAt: string;
    };
  }>(
    "/api/sales",
    {
      schema: {
        body: {
          type: "object",
          required: ["marketplaceId", "productId", "warehouseId", "qty", "unitPrice", "occurredAt"],
          additionalProperties: false,
          properties: {
            marketplaceId: positiveInt,
            productId: positiveInt,
            warehouseId: positiveInt,
            qty: positiveInt,
            unitPrice: money,
            occurredAt: timestamp,
          },
        },
      },
    },
    async (req, reply) => {
      // остаток проверяем по актуальным данным: сначала доразбираем очередь
      await drainQueue(pool);
      const id = await ledger.recordSale(
        { ...req.body, occurredAt: new Date(req.body.occurredAt) },
        { validateStock: true },
      );
      await drainQueue(pool);
      return reply.status(201).send({ id });
    },
  );

  return app;
}
