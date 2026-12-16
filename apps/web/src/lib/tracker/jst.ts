/**
 * JST calendar helpers for the tracker. Japan has no DST, so JST is a fixed
 * UTC+9 offset and every delivery day has exactly 48 half-hour slots.
 */

const JST_OFFSET_MS = 9 * 3600 * 1000;

/** JST calendar date ("YYYY-MM-DD") of an instant. */
export function jstDate(at: Date): string {
  return new Date(at.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 00:00 JST of a JST date, as a UTC Date. */
export function jstDayStart(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00+09:00`));
}

/** Calendar arithmetic on "YYYY-MM-DD". */
export function addDays(date: string, days: number): string {
  const d = new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/** "HH:MM" JST of an instant. */
export function jstHHMM(iso: string): string {
  return new Date(Date.parse(iso) + JST_OFFSET_MS).toISOString().slice(11, 16);
}

/** "YYYY-MM-DD HH:MM" JST of an instant. */
export function jstDateTime(iso: string): string {
  return new Date(Date.parse(iso) + JST_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ");
}

/** JEPX slot index (1..48) → "HH:MM" start time in JST. */
export function slotLabel(slotIndex: number): string {
  const mins = (slotIndex - 1) * 30;
  return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
}
