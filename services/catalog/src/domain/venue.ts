import { AggregateRoot, validation } from '@ticketing/ddd';
import type { SectionBlueprint, VenueBlueprint } from './venue-blueprint.js';

export interface Seat {
  id: string;
  row: string;
  number: number;
  x: number;
  y: number;
}

export interface Section {
  id: string;
  code: string;
  name: string;
  svgPath: string;
  seats: Seat[];
}

/** Structural so the application port can satisfy it without the domain importing it. */
export interface IdSource {
  next(): string;
}

const MAX_SEATS_PER_ROW = 100;
const SVG_PADDING = 12;

export class Venue extends AggregateRoot {
  private constructor(
    id: string,
    readonly slug: string,
    readonly name: string,
    readonly width: number,
    readonly height: number,
    readonly sections: Section[],
  ) {
    super(id);
  }

  static fromBlueprint(bp: VenueBlueprint, ids: IdSource): Venue {
    const codes = new Set<string>();
    const sections = bp.sections.map((s) => {
      if (codes.has(s.code)) throw validation('Duplicate section code', { section: s.code });
      codes.add(s.code);
      return buildSection(s, bp, ids);
    });
    return new Venue(ids.next(), bp.slug, bp.name, bp.width, bp.height, sections);
  }

  /** Rebuild from persistence. */
  static restore(p: {
    id: string;
    slug: string;
    name: string;
    width: number;
    height: number;
    sections: Section[];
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
