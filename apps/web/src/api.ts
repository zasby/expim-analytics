import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type {
  DailyPoint,
  Drilldown,
  PnlReport,
  PurchaseListItem,
  Reference,
  SaleListItem,
  StockReport,
} from "@expim/core";
import type { Period } from "./period";

// JSON превращает Date в строку — отражаем это в типах ответа
type Json<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Json<U>[]
    : T extends object
      ? { [K in keyof T]: Json<T[K]> }
      : T;

export class ApiError extends Error {}

/** Демо-сборка (GitHub Pages): тот же контракт /api/*, но обслуживается ядром на PGlite в браузере. */
export const IS_DEMO = import.meta.env.VITE_DEMO === "1";

async function request<T>(url: string, init?: RequestInit): Promise<Json<T>> {
  if (IS_DEMO) {
    const { handleDemoRequest } = await import("./demo/backend");
    const [status, body] = await handleDemoRequest(url, init);
    // как по сети: даты становятся строками ISO
    const json = JSON.parse(JSON.stringify(body)) as { error?: string };
    if (status >= 400) throw new ApiError(json.error ?? `Ошибка ${status}`);
    return json as Json<T>;
  }
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error ?? `Ошибка ${res.status}`);
  return body;
}

const qs = (params: { [key: string]: string | number | undefined } | Period) =>
  new URLSearchParams(
    Object.entries(params as Record<string, string | number | undefined>).filter((e): e is [string, string | number] => e[1] !== undefined).map(([k, v]) => [k, String(v)]),
  ).toString();

const opts = { placeholderData: keepPreviousData } as const;

export const useReference = () =>
  useQuery({ queryKey: ["reference"], queryFn: () => request<Reference>("/api/reference") });

/** Пока по периоду идёт пересчёт, отчёт переспрашивается каждые 2 секунды. */
export const useReport = (p: Period, enabled = true) =>
  useQuery({
    queryKey: ["report", p],
    queryFn: () => request<PnlReport>(`/api/report?${qs(p)}`),
    enabled,
    refetchInterval: (q) => (q.state.data?.freshness.stale ? 2000 : false),
    ...opts,
  });

export const useDaily = (p: Period, enabled = true) =>
  useQuery({ queryKey: ["daily", p], queryFn: () => request<DailyPoint[]>(`/api/daily?${qs(p)}`), enabled, ...opts });

export const useStock = (asOf: string, enabled = true) =>
  useQuery({
    queryKey: ["stock", asOf],
    queryFn: () => request<StockReport>(`/api/stock?${qs({ asOf })}`),
    enabled,
    ...opts,
  });

export const useSales = (p: Period, enabled = true) =>
  useQuery({ queryKey: ["sales", p], queryFn: () => request<SaleListItem[]>(`/api/sales?${qs(p)}`), enabled, ...opts });

export const usePurchases = (p: Period, enabled = true) =>
  useQuery({ queryKey: ["purchases", p], queryFn: () => request<PurchaseListItem[]>(`/api/purchases?${qs(p)}`), enabled, ...opts });

export interface Slice {
  productId?: number;
  marketplaceId?: number;
}

export const useDrilldown = (p: Period, slice: Slice | null) =>
  useQuery({
    queryKey: ["drilldown", p, slice],
    queryFn: () => request<Drilldown>(`/api/drilldown?${qs({ ...p, ...slice })}`),
    enabled: slice !== null,
  });

export interface PurchaseBody {
  productId: number;
  warehouseId: number;
  qty: number;
  unitCost: number;
  occurredAt: string;
}

export interface SaleBody {
  marketplaceId: number;
  productId: number;
  warehouseId: number;
  qty: number;
  unitPrice: number;
  occurredAt: string;
}

export const createPurchase = (body: PurchaseBody) =>
  request<{ id: number }>("/api/purchases", { method: "POST", body: JSON.stringify(body) });

export const createSale = (body: SaleBody) =>
  request<{ id: number }>("/api/sales", { method: "POST", body: JSON.stringify(body) });

export type { Json };
