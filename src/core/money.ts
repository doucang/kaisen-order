export function formatMoney(cents: number, currency = "RM"): string {
  const neg = cents < 0;
  const v = Math.abs(cents);
  const s = v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2);
  return `${neg ? "-" : ""}${currency}${s}`;
}

/** Malaysian numbers: keep digits, turn a leading 0 into country code 60. */
export function normalizePhone(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0")) d = "60" + d.slice(1);
  return d;
}
