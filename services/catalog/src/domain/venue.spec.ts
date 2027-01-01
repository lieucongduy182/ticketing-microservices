import type { VenueBlueprint } from './venue-blueprint.js';
import { Venue } from './venue.js';

const ids = () => {
  let n = 0;
  return { next: () => `id-${++n}` };
};

const blueprint = (over: Partial<VenueBlueprint['sections'][number]> = {}): VenueBlueprint => ({
  slug: 'hall',
  name: 'Hall',
  width: 400,
  height: 300,
  sections: [
    {
      code: '101',
      name: 'Floor',
      rows: ['A', 'B'],
      seatsPerRow: 3,
      origin: { x: 100, y: 50 },
      spacing: { x: 20, y: 25 },
      ...over,
    },
  ],
});

const thrown = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as { code: string; details?: Record<string, unknown> };
  }
  throw new Error('expected to throw');
};

describe('Venue.fromBlueprint', () => {
  it('lays out seats by row and column', () => {
    const v = Venue.fromBlueprint(blueprint(), ids());
    expect(v.sections).toHaveLength(1);
    expect(v.sections[0]!.seats).toHaveLength(6);
    const b3 = v.sections[0]!.seats.find((s) => s.row === 'B' && s.number === 3)!;
    expect(b3).toMatchObject({ row: 'B', number: 3, x: 140, y: 75 });
    expect(v.slug).toBe('hall');
  });

  it('defaults svgPath to the seat bounds plus 12 units of padding', () => {
    const v = Venue.fromBlueprint(blueprint(), ids());
    expect(v.sections[0]!.svgPath).toBe('M88 38 H152 V87 H88 Z');
  });

  it('keeps a given svgPath', () => {
    const v = Venue.fromBlueprint(blueprint({ svgPath: 'M0 0' }), ids());
    expect(v.sections[0]!.svgPath).toBe('M0 0');
  });

  it('rejects duplicate section codes', () => {
    const bp = blueprint();
    bp.sections.push({ ...bp.sections[0]! });
    const e = thrown(() => Venue.fromBlueprint(bp, ids()));
    expect(e.code).toBe('VALIDATION');
    expect(e.details?.section).toBe('101');
  });

  it.each([
    ['empty rows', { rows: [] }],
    ['duplicate rows', { rows: ['A', 'A'] }],
    ['zero seatsPerRow', { seatsPerRow: 0 }],
    ['101 seatsPerRow', { seatsPerRow: 101 }],
    ['seat beyond width', { origin: { x: 390, y: 50 } }],
    ['seat beyond height', { origin: { x: 100, y: 290 } }],
    ['negative origin', { origin: { x: -1, y: 50 } }],
  ])('rejects %s', (_n, over) => {
    const e = thrown(() => Venue.fromBlueprint(blueprint(over), ids()));
    expect(e.code).toBe('VALIDATION');
    expect(e.details?.section).toBe('101');
  });
});
