import { toBase64Url } from "../shared/seal";
import { Problem } from "./api";

export interface Photo { url: string; bytes: Uint8Array; source: string; warnings: string[] }

const LONGEST_SIDE = 2560;
const MOST_BYTES = 3 * 1024 * 1024;
const LOOK = 800;

/** Warns about a photo that a checker could not read. It is a rough guess, so the collector decides. */
export function judge({ data, width, height }: ImageData): string[] {
  const grey = new Float32Array(width * height);
  let total = 0;
  for (let i = 0; i < grey.length; i++) total += grey[i] = 0.299 * data[i * 4]! + 0.587 * data[i * 4 + 1]! + 0.114 * data[i * 4 + 2]!;
  // Sharp writing has strong edges. This measures how much each point differs from the points around it.
  let edges = 0;
  let squares = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const edge = 4 * grey[i]! - grey[i - 1]! - grey[i + 1]! - grey[i - width]! - grey[i + width]!;
      edges += edge;
      squares += edge * edge;
      count++;
    }
  }
  const sharpness = squares / count - (edges / count) ** 2;
  const warnings = [];
  if (total / grey.length < 70) warnings.push("The photo looks dark. Use more light or turn on the flash.");
  else if (sharpness < 40) warnings.push("The photo looks blurred. Hold the phone still and tap the form to focus.");
  return warnings;
}

const load = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Problem("invalid", "This file is not a photo that can be opened. Try another."));
    image.src = url;
  });

/** Draws the photo again, upright and smaller. That also leaves out the place, time and phone model a camera adds. */
export async function readPhoto(file: File): Promise<Photo> {
  const original = await file.arrayBuffer();
  const source = toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", original)));
  const from = URL.createObjectURL(file);
  try {
    const image = await load(from);
    const draw = (side: number) => {
      const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const pen = canvas.getContext("2d", { willReadFrequently: side === LOOK })!;
      pen.fillStyle = "#fff";
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      return { canvas, pen };
    };
    const look = draw(LOOK);
    const warnings = judge(look.pen.getImageData(0, 0, look.canvas.width, look.canvas.height));
    if (Math.max(image.naturalWidth, image.naturalHeight) < 1000) warnings.push("The photo is small, so the figures may be hard to read.");

    const { canvas } = draw(LONGEST_SIDE);
    for (const quality of [0.85, 0.7, 0.5]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (!blob) break;
      if (blob.size > MOST_BYTES && quality > 0.5) continue;
      return { source, warnings, bytes: new Uint8Array(await blob.arrayBuffer()), url: URL.createObjectURL(blob) };
    }
    throw new Problem("invalid", "The photo could not be prepared. Close other apps and try again.");
  } finally {
    URL.revokeObjectURL(from);
  }
}
