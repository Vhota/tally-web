/** The checks on one result. The phone shows them before saving, and the server works them out again. */
export interface Figures {
  votes: number[];
  /** Null when the form does not show it. */
  valid: number | null;
  rejected: number | null;
  cast: number | null;
}
export type Flag =
  | "votes_do_not_add_up" | "totals_do_not_add_up" | "more_votes_than_voters" | "total_missing"
  | "far_from_station" | "photo_reused" | "reported_again" | "reports_differ" | "station_more_votes_than_voters";

export const MAX_VOTES = 100_000_000;
export const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** How many people voted, or the nearest to it that the form shows. */
export const turnoutOf = ({ votes, valid, rejected, cast }: Figures) => cast ?? (valid ?? sum(votes)) + (rejected ?? 0);

export function checkFigures(figures: Figures, registeredVoters: number | null): Flag[] {
  const { votes, valid, rejected, cast } = figures;
  const flags: Flag[] = [];
  if (valid !== null && sum(votes) !== valid) flags.push("votes_do_not_add_up");
  if (valid !== null && rejected !== null && cast !== null && valid + rejected !== cast) flags.push("totals_do_not_add_up");
  if (registeredVoters !== null && turnoutOf(figures) > registeredVoters) flags.push("more_votes_than_voters");
  if (valid === null || rejected === null || cast === null) flags.push("total_missing");
  return flags;
}
