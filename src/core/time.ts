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
