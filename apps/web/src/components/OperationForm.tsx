import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Reference } from "@expim/core";
import { createPurchase, createSale, type Json } from "../api";
import { parseRubles } from "../format";
import { mskLocalToIso, nowMskLocal } from "../period";

export type FormKind = "purchase" | "sale";

interface Props {
  kind: FormKind;
  reference: Json<Reference>;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function OperationForm({ kind, reference, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const own = reference.warehouses.find((w) => w.type === "own") ?? reference.warehouses[0];
  const [productId, setProductId] = useState(reference.products[0]?.id ?? 0);
  const [marketplaceId, setMarketplaceId] = useState(reference.marketplaces[0]?.id ?? 0);
  const [warehouseId, setWarehouseId] = useState(own?.id ?? 0);
  const [qty, setQty] = useState("1");
  const [price, setPrice] = useState("");
  const [occurredAt, setOccurredAt] = useState(nowMskLocal());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const isSale = kind === "sale";
  // продажа возможна со своего склада или с FBO-склада выбранной площадки
  const warehouses = reference.warehouses.filter(
    (w) => !isSale || w.type === "own" || w.marketplaceId === marketplaceId,
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const q = Number(qty);
    const amount = parseRubles(price);
    if (!Number.isInteger(q) || q < 1) return setError("Количество — целое число больше нуля");
    if (amount == null) return setError("Укажите цену в рублях, например 1200 или 1200,50");
    if (!occurredAt) return setError("Укажите дату и время");
    setSaving(true);
    try {
      const base = { productId, warehouseId, qty: q, occurredAt: mskLocalToIso(occurredAt) };
      if (isSale) await createSale({ ...base, marketplaceId, unitPrice: amount });
      else await createPurchase({ ...base, unitCost: amount });
      onSaved(isSale ? "Продажа добавлена, показатели пересчитаны" : "Поступление добавлено, показатели пересчитаны");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog ref={dialog} onClose={onClose} onCancel={onClose} aria-label={isSale ? "Новая продажа" : "Новое поступление"}>
      <form className="form" onSubmit={submit}>
        <h2>{isSale ? "Новая продажа" : "Новое поступление"}</h2>
        <label>
          Товар
          <select value={productId} onChange={(e) => setProductId(Number(e.target.value))}>
            {reference.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {isSale && (
          <label>
            Площадка
            <select
              value={marketplaceId}
              onChange={(e) => {
                setMarketplaceId(Number(e.target.value));
                if (own) setWarehouseId(own.id);
              }}
            >
              {reference.marketplaces.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {isSale ? "Склад отгрузки" : "Склад"}
          <select value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))}>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <div className="row">
          <label>
            Количество, шт
            <input type="number" min={1} step={1} value={qty} onChange={(e) => setQty(e.target.value)} required />
          </label>
          <label>
            {isSale ? "Цена за единицу, ₽" : "Цена закупки, ₽"}
            <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="1 200" required />
          </label>
        </div>
        <label>
          Дата и время (МСК)
          <input type="datetime-local" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} required />
        </label>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Отмена
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? "Сохраняю…" : "Добавить"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
