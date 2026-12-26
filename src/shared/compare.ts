import { type Figures } from "./checks";

/** The figures of a form beside the ones read from its photo. */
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
  /** What the last correction made of it, or else the same as typed. */
  standing: number | null;
  read: number | null;
  state: "same" | "different" | "unclear";
}
const isTotal = (field: string): field is Total => (TOTALS as readonly string[]).includes(field);
export const figureOf = (figures: FormFigures, field: string): number | null => (isTotal(field) ? figures[field] : (figures.votes[field] ?? null));

export function compare(candidateIds: string[], typed: FormFigures, standing: FormFigures, read: Record<string, number | null> | null): Compared[] {
  return [...candidateIds, ...TOTALS].map((field) => {
    const mine = figureOf(standing, field);
    const theirs = read?.[field] ?? null;
    return { field, typed: figureOf(typed, field), standing: mine, read: theirs, state: theirs === null ? "unclear" : theirs === mine ? "same" : "different" };
  });
}

/** The same figures always give the same text. */
export const figuresText = ({ votes, valid, rejected, cast }: FormFigures) =>
  JSON.stringify({ votes: Object.fromEntries(Object.entries(votes).sort(([a], [b]) => (a < b ? -1 : 1))), valid, rejected, cast });
export const asFigures = (figures: FormFigures): Figures => ({ ...figures, votes: Object.values(figures.votes) });
