/** Store-local calendar date (YYYY-MM-DD) and minutes since midnight for an instant. */
export function localParts(at: Date, timeZone: string): { date: string; minutes: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(at).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** "11:30" -> 690 */
export function hm(s: string): number {
  const [h, m] = s.split(":").map(Number);
  return h * 60 + (m || 0);
}

/** Start minute of a slot written as "11:00-13:00". */
export function slotStart(slot: string): number {
  return hm(slot.split("-")[0]);
}
export function slotEnd(slot: string): number {
  return hm(slot.split("-")[1] ?? slot.split("-")[0]);
}

/** The instant at which a store-local wall time ("2026-12-24T20:00") occurs. */
export function zonedToUtc(local: string, timeZone: string): Date {
  const want = Date.parse(local.length === 10 ? local + "T00:00:00Z" : local + ":00Z".slice(local.length === 16 ? 0 : 3));
  let guess = want;
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(guess), timeZone);
    const shown = Date.parse(`${p.date}T00:00:00Z`) + p.minutes * 60_000;
    guess += want - shown;
  }
  return new Date(guess);
}

/** Start and end instants of a store-local calendar day. */
export function localDayRange(date: string, timeZone: string): [Date, Date] {
  const start = zonedToUtc(date + "T00:00", timeZone);
  return [start, new Date(start.getTime() + 24 * 3600_000)];
}

export function addDays(date: string, n: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "2026-12-24T20:00" as shown on the store's clock. */
export function toLocalInput(at: Date, timeZone: string): string {
  const p = localParts(at, timeZone);
  const h = String(Math.floor(p.minutes / 60)).padStart(2, "0");
  const m = String(p.minutes % 60).padStart(2, "0");
  return `${p.date}T${h}:${m}`;
}
