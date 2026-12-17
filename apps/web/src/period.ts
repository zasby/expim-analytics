/** Бизнес-период: даты YYYY-MM-DD включительно, часовой пояс бизнеса — Europe/Moscow (UTC+3). */
export interface Period {
  from: string;
  to: string;
}

export type PresetId = "month" | "prevMonth" | "7d" | "30d" | "all" | "custom";

export const PRESETS: { id: Exclude<PresetId, "custom">; label: string }[] = [
  { id: "month", label: "Текущий месяц" },
  { id: "prevMonth", label: "Прошлый месяц" },
  { id: "7d", label: "7 дней" },
  { id: "30d", label: "30 дней" },
  { id: "all", label: "Всё время" },
];

const MSK_OFFSET_MS = 3 * 3_600_000;

/** Сегодняшняя дата в Москве. */
export function todayMsk(): string {
  return new Date(Date.now() + MSK_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function monthOf(date: string, shift = 0): Period {
  const [y, m] = date.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1 + shift, 1));
  const last = new Date(Date.UTC(y, m + shift, 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}

/**
 * Период пресета. «Текущий месяц» и «Прошлый месяц» считаются от месяца последних операций
 * (anchor), а не от сегодняшнего дня: на исторических данных экран не должен открываться пустым.
 */
export function presetPeriod(id: Exclude<PresetId, "custom">, anchor: string, dataFrom: string): Period {
  switch (id) {
    case "month":
      return monthOf(anchor);
    case "prevMonth":
      return monthOf(anchor, -1);
    case "7d":
      return { from: addDays(anchor, -6), to: anchor };
    case "30d":
      return { from: addDays(anchor, -29), to: anchor };
    case "all":
      return { from: dataFrom, to: anchor };
  }
}

/** Значение для input[type=datetime-local] «сейчас» по Москве. */
export function nowMskLocal(): string {
  return new Date(Date.now() + MSK_OFFSET_MS).toISOString().slice(0, 16);
}

/** datetime-local (время Москвы) → ISO с явным смещением. */
export function mskLocalToIso(local: string): string {
  return `${local}:00+03:00`;
}
