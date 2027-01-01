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
    ['NaN origin', { origin: { x: NaN, y: 50 } }],
    ['Infinity origin', { origin: { x: 100, y: Infinity } }],
    ['NaN spacing', { spacing: { x: NaN, y: 25 } }],
    ['Infinity spacing', { spacing: { x: 20, y: Infinity } }],
    ['zero spacing', { spacing: { x: 0, y: 25 } }],
    ['negative spacing', { spacing: { x: 20, y: -5 } }],
  ])('rejects %s', (_n, over) => {
    const e = thrown(() => Venue.fromBlueprint(blueprint(over), ids()));
    expect(e.code).toBe('VALIDATION');
    expect(e.details?.section).toBe('101');
  });
});

describe('Venue validation', () => {
  it('rejects a venue without sections', () => {
    const bp = { ...blueprint(), sections: [] };
    expect(thrown(() => Venue.fromBlueprint(bp, ids())).code).toBe('VALIDATION');
  });

  it.each([NaN, Infinity, 0, -1])('rejects width/height %s', (n) => {
    expect(thrown(() => Venue.fromBlueprint({ ...blueprint(), width: n }, ids())).code).toBe('VALIDATION');
    expect(thrown(() => Venue.fromBlueprint({ ...blueprint(), height: n }, ids())).code).toBe('VALIDATION');
  });
});

describe('Venue.restore', () => {
  it('is isolated from the input it was built from', () => {
    const src = Venue.fromBlueprint(blueprint(), ids());
    const input = {
      id: src.id,
      slug: src.slug,
      name: src.name,
      width: src.width,
      height: src.height,
      sections: src.sections.map((s) => ({ ...s, seats: s.seats.map((t) => ({ ...t })) })),
    };
    const v = Venue.restore(input);
    input.sections[0]!.seats.push({ id: 'x', row: 'Z', number: 1, x: 0, y: 0 });
    input.sections[0]!.seats[0]!.x = 999;
    input.sections.pop();
    expect(v.sections).toHaveLength(1);
    expect(v.sections[0]!.seats).toHaveLength(6);
    expect(v.sections[0]!.seats[0]!.x).not.toBe(999);
  });

  it('cannot be mutated through its getters', () => {
    const v = Venue.fromBlueprint(blueprint(), ids());
    expect(() => (v.sections as unknown as unknown[]).push({})).toThrow();
    expect(() => ((v.sections[0]!.seats as unknown as { x: number }[])[0]!.x = 1)).toThrow();
  });
});
