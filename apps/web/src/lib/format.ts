const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
const when = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

// Prices cross the wire as integer strings; BigInt keeps sums exact. Only draft sections have no price.
export const formatVnd = (priceVnd: string | null) => (priceVnd === null ? 'No price' : vnd.format(BigInt(priceVnd)));

export const formatStart = (iso: string) => when.format(new Date(iso));
