import type { Context } from "hono";
import type { Reader } from "./reading";

export interface Env {
  DB: D1Database;
  PHOTOS: R2Bucket;
  /** Workers AI, which reads the photos. Without it, checkers compare every figure by eye. */
  AI?: Reader;
  APP_SECRET: string;
  /** The account ids of the people who run the site, separated by commas. */
  OPERATORS?: string;
}
export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
}
export type App = { Bindings: Env; Variables: { user: SessionUser; sessionHash: string; /** The team whose log has a new entry. */ logged?: string } };
export type Ctx = Context<App>;

const STATUS = {
  invalid: 400,
  unauthenticated: 401,
  bad_credentials: 401,
  forbidden: 403,
  csrf: 403,
  not_found: 404,
  conflict: 409,
  too_large: 413,
  too_many_attempts: 429,
  busy: 503,
} as const;

/** An error whose message is safe and useful to show to the person. */
export class ApiError extends Error {
  readonly status: number;
  constructor(readonly code: keyof typeof STATUS, message: string, readonly field?: string) {
    super(message);
    this.status = STATUS[code];
  }
}

export const notFound = () => new ApiError("not_found", "This does not exist, or you do not have access to it.");
export const forbidden = () => new ApiError("forbidden", "Your role in this team does not allow this.");
export const invalid = (field: string, message: string) => new ApiError("invalid", message, field);

export const SMALL_BODY = 100 * 1024;
export const IMPORT_BODY = 30 * 1024 * 1024;

/** Reads the body, stopping as soon as it passes the limit. */
export async function readBytes(c: Ctx, limit: number): Promise<Uint8Array> {
  const tooLarge = () => new ApiError("too_large", "This is too large to send in one go.");
  if (Number(c.req.header("Content-Length") ?? 0) > limit) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (c.req.raw.body) {
    for await (const chunk of c.req.raw.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > limit) throw tooLarge();
      chunks.push(chunk);
    }
  }
  return new Uint8Array(await new Blob(chunks as BlobPart[]).arrayBuffer());
}

/** Reads a JSON object. */
export async function readBody(c: Ctx, limit = SMALL_BODY): Promise<Record<string, unknown>> {
  const bytes = await readBytes(c, limit);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ApiError("invalid", "The request is not valid JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ApiError("invalid", "The request must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

export const isUniqueViolation = (error: unknown) => /UNIQUE constraint failed/.test(String((error as Error)?.message));
export const isNotNullViolation = (error: unknown) => /NOT NULL constraint failed/.test(String((error as Error)?.message));
