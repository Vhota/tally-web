import { randomBytes, scrypt, timingSafeEqual, createHash, createHmac } from "node:crypto";

// OWASP's scrypt setting for 32 MB of memory. It costs a fraction of a second of CPU per sign-in.
const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const newId = () => randomToken(16);

/** For secrets that are already random, where a slow hash would add nothing. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("base64url");
export const keyedHash = (secret: string, value: string) => createHmac("sha256", secret).update(value).digest("base64url");

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, COST, (error, key) => (error ? reject(error) : resolve(key as Buffer))),
  );

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64url")}$${(await derive(password, salt)).toString("base64url")}`;
}

const NOBODY = `scrypt$${"A".repeat(22)}$${"A".repeat(43)}`;

/** Takes as long for an unknown user as for a wrong password, so timing does not reveal who has an account. */
export async function checkPassword(password: string, stored: string | undefined): Promise<boolean> {
  const [, salt, key] = (stored ?? NOBODY).split("$");
  const matches = timingSafeEqual(await derive(password, Buffer.from(salt!, "base64url")), Buffer.from(key!, "base64url"));
  return matches && stored !== undefined;
}

// No 0/O or 1/I/L, because people copy this by hand.
const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/** 24 characters, about 118 bits. */
export function newRecoveryCode(): string {
  let code = "";
  while (code.length < 24) for (const byte of randomBytes(32)) if (byte < 248 && code.length < 24) code += LETTERS[byte % 31];
  return code.match(/.{4}/g)!.join("-");
}
export const hashRecoveryCode = (code: string) => hashToken(code.toUpperCase().replace(/[^0-9A-Z]/g, ""));
