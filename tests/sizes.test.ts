import { describe, expect, it } from "vitest";
import { hasFromPrice, parseSizes, sizesText, withSizes } from "@/core/sizes";

describe("product sizes", () => {
  it("turns the typed lines into one required group priced above the smallest size", () => {
    const sizes = parseSizes("100g, 40\n300g，120\n\n1kg, 1 kg, RM400\n");
    const r = withSizes(sizes, [{ id: "wasabi", nameZh: "芥末", nameEn: "Wasabi", required: false, multi: false, choices: [] }], 999);
    expect(r.priceCents).toBe(4000);
    expect(r.options.map((g) => g.id)).toEqual(["size", "wasabi"]);
    expect(r.options[0].required).toBe(true);
    expect(r.options[0].choices.map((c) => [c.nameZh, c.nameEn, c.priceCents])).toEqual([["100g", "100g", 0], ["300g", "300g", 8000], ["1kg", "1 kg", 36000]]);
    expect(hasFromPrice(r.options)).toBe(true);
    expect(sizesText(r.priceCents, r.options)).toBe("100g, 40.00\n300g, 120.00\n1kg, 1 kg, 400.00");
  });
  it("keeps cents exact", () => {
    const r = withSizes(parseSizes("小, 30.60\n大, 90"), [], 0);
    expect(r.priceCents).toBe(3060);
    expect(r.options[0].choices[1].priceCents).toBe(5940);
  });
  it("removes the sizes when the box is emptied and keeps the typed price", () => {
    const had = withSizes(parseSizes("a, 1\nb, 2"), [], 0).options;
    expect(withSizes(parseSizes("  \n"), had, 500)).toEqual({ priceCents: 500, options: [] });
    expect(hasFromPrice([])).toBe(false);
  });
  it("refuses lines it cannot read", () => {
    for (const bad of ["100g", "100g, abc\n300g, 1", "只有一行, 5", "a, 1\na, 2", "a, b, c, 1\nd, 2", "a, -1\nb, 2"])
      expect(() => parseSizes(bad), bad).toThrow("bad_sizes");
  });
});
