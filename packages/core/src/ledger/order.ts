/**
 * Ключ порядка событий внутри пары (товар, склад): (occurred_at, kind_rank, id).
 * Входящие раньше возвратов, возвраты раньше исходящих — при равном моменте
 * продажа может списать только что поступивший товар.
 */
export const KIND_RANK = {
  purchase: 0,
  transfer_in: 0,
  return: 1,
  sale: 2,
  transfer_out: 2,
} as const;

export type EventKind = keyof typeof KIND_RANK;

/** Начало времён для полного пересчёта. */
export const EPOCH = new Date("1970-01-01T00:00:00Z");

export function minDate(...dates: (Date | null | undefined)[]): Date | null {
  let min: Date | null = null;
  for (const d of dates) {
    if (d && (!min || d < min)) min = d;
  }
  return min;
}

/** SQL-выражение начала бизнес-дня (Europe/Moscow) для параметра типа date. */
export const dayStartSql = (param: string) => `((${param})::date::timestamp AT TIME ZONE 'Europe/Moscow')`;
