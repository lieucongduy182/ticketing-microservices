import { AggregateRoot, validation } from '@ticketing/ddd';
import type { SectionBlueprint, VenueBlueprint } from './venue-blueprint.js';

export interface Seat {
  readonly id: string;
  readonly row: string;
  readonly number: number;
  readonly x: number;
  readonly y: number;
}

export interface Section {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly svgPath: string;
  readonly seats: readonly Seat[];
}

const freezeSections = (sections: readonly Section[]): readonly Section[] =>
  Object.freeze(
    sections.map((s) =>
      Object.freeze({ ...s, seats: Object.freeze(s.seats.map((t) => Object.freeze({ ...t }))) }),
    ),
  );

/** Structural so the application port can satisfy it without the domain importing it. */
export interface IdSource {
  next(): string;
}

const MAX_SEATS_PER_ROW = 100;
const SVG_PADDING = 12;

const isPositiveFinite = (n: number) => Number.isFinite(n) && n > 0;

export class Venue extends AggregateRoot {
  private constructor(
    id: string,
    readonly slug: string,
    readonly name: string,
    readonly width: number,
    readonly height: number,
    readonly sections: readonly Section[],
  ) {
    super(id);
    this.sections = freezeSections(sections);
  }

  static fromBlueprint(bp: VenueBlueprint, ids: IdSource): Venue {
    if (!isPositiveFinite(bp.width) || !isPositiveFinite(bp.height)) {
      throw validation('Venue width and height must be positive finite numbers');
    }
    if (bp.sections.length === 0) throw validation('Venue needs at least one section');
    const codes = new Set<string>();
    const sections = bp.sections.map((s) => {
      if (codes.has(s.code)) throw validation('Duplicate section code', { section: s.code });
      codes.add(s.code);
      return buildSection(s, bp, ids);
    });
    return new Venue(ids.next(), bp.slug, bp.name, bp.width, bp.height, sections);
  }

  /** Rebuild from persistence. Skips invariant checks: rows are only written through the aggregate. */
  static restore(p: {
    id: string;
    slug: string;
    name: string;
    width: number;
    height: number;
    sections: readonly Section[];
  }): Venue {
    return new Venue(p.id, p.slug, p.name, p.width, p.height, p.sections);
  }
}

function buildSection(s: SectionBlueprint, bp: VenueBlueprint, ids: IdSource): Section {
  const fail = (msg: string) => validation(msg, { section: s.code });
  if (s.rows.length === 0) throw fail('Section needs at least one row');
  if (new Set(s.rows).size !== s.rows.length) throw fail('Duplicate rows in section');
  if (!Number.isInteger(s.seatsPerRow) || s.seatsPerRow < 1 || s.seatsPerRow > MAX_SEATS_PER_ROW) {
    throw fail(`seatsPerRow must be 1-${MAX_SEATS_PER_ROW}`);
  }

  if (!Number.isFinite(s.origin.x) || !Number.isFinite(s.origin.y)) throw fail('Origin must be finite');
  if (!isPositiveFinite(s.spacing.x) || !isPositiveFinite(s.spacing.y)) {
    throw fail('Spacing must be positive finite numbers');
  }

  const seats: Seat[] = s.rows.flatMap((row, r) =>
    Array.from({ length: s.seatsPerRow }, (_, i) => ({
      id: ids.next(),
      row,
      number: i + 1,
      x: s.origin.x + i * s.spacing.x,
      y: s.origin.y + r * s.spacing.y,
    })),
  );

  const xs = seats.map((t) => t.x);
  const ys = seats.map((t) => t.y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  if (minX < 0 || minY < 0 || maxX > bp.width || maxY > bp.height) {
    throw fail('Seats must lie within the venue bounds');
  }

  const svgPath =
    s.svgPath ??
    `M${minX - SVG_PADDING} ${minY - SVG_PADDING} H${maxX + SVG_PADDING} V${maxY + SVG_PADDING} H${minX - SVG_PADDING} Z`;
  return { id: ids.next(), code: s.code, name: s.name, svgPath, seats };
}
