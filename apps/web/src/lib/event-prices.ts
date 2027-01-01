// Positive integer VND as a string: no sign, no leading zeros (the gateway only checks digits).
export const isValidPrice = (v: string) => /^[1-9]\d*$/.test(v);

export const unpricedCodes = (sections: { id: string; code: string }[], prices: Record<string, string>) =>
  sections.filter((s) => !isValidPrice(prices[s.id] ?? '')).map((s) => s.code);
