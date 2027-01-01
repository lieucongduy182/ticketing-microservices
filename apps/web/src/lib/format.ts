const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
const when = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

// Prices cross the wire as integer strings; real ticket prices are far below 2^53, so Number() is exact.
export const formatVnd = (priceVnd: string) => vnd.format(Number(priceVnd));

export const formatStart = (iso: string) => when.format(new Date(iso));
