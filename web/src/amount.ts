import { parseVnd } from "../../src/life/amount";

/** What someone typed in an amount box: "45k", "1tr5", "150.000", "-500k". NaN when it is not an amount. */
export function parseAmount(raw: string): number {
  const s = raw.trim();
  if (s === "0") return 0;
  const neg = /^[-−]/.test(s);
  const n = parseVnd(neg ? s.slice(1) : s);
  return n === null ? NaN : neg ? -n : n;
}
