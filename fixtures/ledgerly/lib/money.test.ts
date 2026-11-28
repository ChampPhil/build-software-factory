import { describe, expect, it } from "vitest";
import { formatMoney, sumCents } from "./money";

describe("money", () => {
  it("formats integer cents as dollars", () => {
    expect(formatMoney(125000)).toBe("$1,250.00");
    expect(formatMoney(9900, "USD")).toBe("$99.00");
  });

  it("refuses fractional cents", () => {
    expect(() => formatMoney(10.5)).toThrow(/integer cents/);
  });

  it("sums without floating point drift", () => {
    expect(sumCents([10, 20, 30])).toBe(60);
    expect(sumCents([])).toBe(0);
  });
});
