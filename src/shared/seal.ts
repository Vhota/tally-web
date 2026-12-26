/**
 * Seals data so that only the server can open it. A phone keeps results in this form until they are sent,
 * so that whoever takes the phone cannot read them. The person who sealed them cannot either.
 */
const INFO = new TextEncoder().encode("vhota-seal-1");
const CURVE = { name: "ECDH", namedCurve: "P-256" };
export const PUBLIC_KEY_BYTES = 65;
const IV_BYTES = 12;
/** How much longer a sealed message is than what is inside it. */
export const SEAL_BYTES = PUBLIC_KEY_BYTES + IV_BYTES + 16;

type Bytes = Uint8Array<ArrayBuffer>;
export const toBase64Url = (bytes: Uint8Array) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const fromBase64Url = (text: string): Bytes => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));

async function sharedKey(privateKey: CryptoKey, publicKey: Bytes, salt: Bytes, use: "encrypt" | "decrypt") {
  const other = await crypto.subtle.importKey("raw", publicKey, CURVE, false, []);
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: other } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0], privateKey, 256);
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: INFO }, base, { name: "AES-GCM", length: 256 }, false, [use]);
}

const join = (...parts: Uint8Array[]): Bytes => {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};

export async function seal(publicKey: string, context: string, bytes: Uint8Array): Promise<Bytes> {
  const recipient = fromBase64Url(publicKey);
  const pair = (await crypto.subtle.generateKey(CURVE, false, ["deriveBits"])) as CryptoKeyPair;
  const mine = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const key = await sharedKey(pair.privateKey, recipient, join(mine, recipient), "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const additionalData = new TextEncoder().encode(context);
  const hidden = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, bytes as Bytes);
  return join(mine, iv, new Uint8Array(hidden));
}

/** Throws when the message was changed, or sealed for another key or context. */
export async function unseal(privateKey: CryptoKey, publicKey: Bytes, context: string, sealed: Bytes): Promise<Bytes> {
  const theirs = sealed.slice(0, PUBLIC_KEY_BYTES);
  const key = await sharedKey(privateKey, theirs, join(theirs, publicKey), "decrypt");
  const iv = sealed.slice(PUBLIC_KEY_BYTES, PUBLIC_KEY_BYTES + IV_BYTES);
  const additionalData = new TextEncoder().encode(context);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, sealed.slice(PUBLIC_KEY_BYTES + IV_BYTES)));
}
