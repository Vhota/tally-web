// Control characters, and the marks that make text display in a different order than it is stored.
const HIDDEN = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u;

/** Trims, joins runs of whitespace and normalises Unicode, so that equal names compare as equal. */
export const tidy = (text: string) => text.normalize("NFC").replace(/\s+/gu, " ").trim();
export const hasHidden = (text: string) => HIDDEN.test(text);
export const lengthOf = (text: string) => [...text].length;
/** For comparing codes and names while ignoring case. */
export const foldCase = (text: string) => text.toLowerCase();

/** Turns digits of any script, such as ٣ or ३, into 0 to 9. Every script has its ten digits in a row. */
export const latinDigits = (text: string) =>
  text.replace(/\p{Nd}/gu, (digit) => {
    let value = 0;
    while (value < 9 && /\p{Nd}/u.test(String.fromCodePoint(digit.codePointAt(0)! - value - 1))) value++;
    return String(value);
  });
