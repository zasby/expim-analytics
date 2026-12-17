const rub = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const rubPrecise = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const pct = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Копейки → «1 610 ₽». */
export const money = (kopecks: number) => `${rub.format(kopecks / 100)} ₽`;

/** Копейки → «1 610,5 ₽» (с копейками, если они есть). */
export const moneyPrecise = (kopecks: number) => `${rubPrecise.format(kopecks / 100)} ₽`;

/** Подпись оси без потери точности: до 100 тыс — полное число, дальше «250 тыс», «1,5 млн». */
export const moneyAxis = (kopecks: number) => {
  const v = kopecks / 100;
  if (Math.abs(v) >= 1_000_000) return `${rubPrecise.format(v / 1_000_000)} млн`;
  if (Math.abs(v) >= 100_000) return `${rubPrecise.format(v / 1_000)} тыс`;
  return rub.format(v);
};

export const percent = (value: number | null) => (value == null ? "—" : `${pct.format(value)}%`);

const dateFmt = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", timeZone: "Europe/Moscow" });
const dateTimeFmt = new Intl.DateTimeFormat("ru-RU", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Moscow",
});
const longDateFmt = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });

/** ISO-момент → «05.12». */
export const shortDate = (iso: string) => dateFmt.format(new Date(iso));
/** ISO-момент → «05.12, 12:00». */
export const dateTime = (iso: string) => dateTimeFmt.format(new Date(iso));
/** Бизнес-дата YYYY-MM-DD → «5 декабря». */
export const businessDate = (day: string) => longDateFmt.format(new Date(`${day}T00:00:00Z`));
/** Бизнес-дата YYYY-MM-DD → «05.12». */
export const businessDateShort = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;

/** Рубли из поля ввода («1 200,50») → копейки. */
export function parseRubles(input: string): number | null {
  const normalized = input.replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}
