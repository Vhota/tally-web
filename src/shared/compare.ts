/** The typed figures beside the ones read from the photo. */
export const TOTALS = ["valid", "rejected", "cast"] as const;
export type Total = (typeof TOTALS)[number];

/** A figure for every candidate, by id, and the three totals. */
export interface FormFigures extends Record<Total, number | null> {
  votes: Record<string, number>;
}
export interface Compared {
  /** A candidate's id, or the name of a total. */
  field: string;
  typed: number | null;
  read: number | null;
  state: "same" | "different" | "unclear";
}
const isTotal = (field: string): field is Total => (TOTALS as readonly string[]).includes(field);
export const figureOf = (figures: FormFigures, field: string): number | null => (isTotal(field) ? figures[field] : (figures.votes[field] ?? null));

export function compare(candidateIds: string[], typed: FormFigures, read: Record<string, number | null> | null): Compared[] {
  return [...candidateIds, ...TOTALS].map((field) => {
    const mine = figureOf(typed, field);
    const theirs = read?.[field] ?? null;
    return { field, typed: mine, read: theirs, state: theirs === null ? "unclear" : theirs === mine ? "same" : "different" };
  });
}
