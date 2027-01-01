export interface EventSummary {
  id: string;
  venueName: string;
  name: string;
  startsAt: string;
  prices: { sectionId: string; priceVnd: string }[];
}

export interface CurrentUser {
  id: string;
  email: string;
  role: 'BUYER' | 'ADMIN';
}

export const lowestPrice = (e: EventSummary): string | null =>
  e.prices.reduce<string | null>(
    (min, p) => (min === null || BigInt(p.priceVnd) < BigInt(min) ? p.priceVnd : min),
    null,
  );
