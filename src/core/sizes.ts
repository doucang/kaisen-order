import type { OptionGroup } from "./types";
import { OrderError } from "./types";

/** The option group that holds a product's sizes (100g, 300g, …). Its choices carry the price above the smallest size. */
export const SIZE_GROUP = "size";

export interface Size { nameZh: string; nameEn: string; priceCents: number }

/**
 * What the owner types, one size a line: "300g, 120" or "小, Small, 30.60".
 * The price is what the customer pays for that size, not an amount on top.
 */
export function parseSizes(text: string): Size[] {
  const out: Size[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/[,，]/).map((x) => x.trim());
    const price = Number((parts.pop() ?? "").replace(/^RM\s*/i, ""));
    const cents = Math.round(price * 100);
    const [nameZh, nameEn] = parts;
    if (!nameZh || parts.length > 2 || !Number.isFinite(price) || cents < 0 || out.some((s) => s.nameZh === nameZh)) throw new OrderError("bad_sizes");
    out.push({ nameZh, nameEn: nameEn || nameZh, priceCents: cents });
  }
  if (out.length === 1 || out.length > 12) throw new OrderError("bad_sizes");
  return out;
}

/** The product's base price (its cheapest size) and the group to store. Other option groups are kept. */
export function withSizes(sizes: Size[], options: OptionGroup[], priceCents: number): { priceCents: number; options: OptionGroup[] } {
  const rest = options.filter((g) => g.id !== SIZE_GROUP);
  if (!sizes.length) return { priceCents, options: rest };
  const base = Math.min(...sizes.map((s) => s.priceCents));
  const group: OptionGroup = {
    id: SIZE_GROUP, nameZh: "规格", nameEn: "Size", required: true, multi: false,
    choices: sizes.map((s, i) => ({ id: "s" + (i + 1), nameZh: s.nameZh, nameEn: s.nameEn, priceCents: s.priceCents - base })),
  };
  return { priceCents: base, options: [group, ...rest] };
}

/** The sizes as the owner typed them, for the edit form. */
export function sizesText(priceCents: number, options: OptionGroup[]): string {
  const g = options.find((x) => x.id === SIZE_GROUP);
  if (!g) return "";
  return g.choices.map((c) => [c.nameZh, ...(c.nameEn && c.nameEn !== c.nameZh ? [c.nameEn] : []), ((priceCents + c.priceCents) / 100).toFixed(2)].join(", ")).join("\n");
}

/** True when the sizes do not all cost the same, so the menu shows "from". */
export const hasFromPrice = (options: OptionGroup[]) =>
  options.some((g) => g.required && !g.multi && g.choices.length > 0 && g.choices.every((c) => c.priceCents >= 0) && g.choices.some((c) => c.priceCents > 0));
