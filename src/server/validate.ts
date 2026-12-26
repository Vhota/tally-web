import { foldCase, hasHidden, lengthOf, tidy } from "../shared/text";
import { invalid } from "./http";

export function text(value: unknown, field: string, min = 1, max = 120): string {
  if (typeof value !== "string") throw invalid(field, `Enter the ${field}.`);
  const clean = tidy(value);
  if (hasHidden(clean)) throw invalid(field, `The ${field} contains hidden characters. Type it again.`);
  const length = lengthOf(clean);
  if (length < min || length > max) throw invalid(field, `The ${field} must have ${min} to ${max} characters.`);
  return clean;
}

export function wholeNumber(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(field, `The ${field} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

export function oneOf<T extends string>(value: unknown, field: string, options: readonly T[]): T {
  if (!options.includes(value as T)) throw invalid(field, `The ${field} must be one of: ${options.join(", ")}.`);
  return value as T;
}

export function date(value: unknown, field: string): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)) return value;
  }
  throw invalid(field, `The ${field} must be a real date, written as YYYY-MM-DD.`);
}

export function country(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Z]{2}$/.test(value)) {
    throw invalid("country", "The country must be a two-letter code in capitals, such as ZA.");
  }
  return value;
}

export function levels(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 8) {
    throw invalid("levels", "List 2 to 8 levels, from the largest area down to the polling station.");
  }
  const names = value.map((name) => text(name, "levels", 1, 40));
  if (new Set(names.map(foldCase)).size !== names.length) throw invalid("levels", "Each level needs a different name.");
  return names;
}

export function queryNumber(value: string | undefined, field: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,15}$/.test(value)) throw invalid(field, `The ${field} must be a whole number.`);
  return wholeNumber(Number(value), field, min, max);
}
