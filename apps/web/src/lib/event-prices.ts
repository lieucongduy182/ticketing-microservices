// Mirrors the gateway: positive integer VND, no leading zeros, within int64 (larger values wrap in gRPC).
export const isValidPrice = (v: string) => /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n;

export const unpricedCodes = (sections: { id: string; code: string }[], prices: Record<string, string>) =>
  sections.filter((s) => !isValidPrice(prices[s.id] ?? '')).map((s) => s.code);
