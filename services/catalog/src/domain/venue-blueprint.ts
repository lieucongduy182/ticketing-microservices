export interface SectionBlueprint {
  code: string;
  name: string;
  rows: string[];
  seatsPerRow: number;
  origin: { x: number; y: number };
  spacing: { x: number; y: number };
  svgPath?: string;
}

export interface VenueBlueprint {
  slug: string;
  name: string;
  width: number;
  height: number;
  sections: SectionBlueprint[];
}
