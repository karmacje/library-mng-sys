import { ApiError } from "@/lib/errors";

/** Checking and resizing a photo, in the browser only. */

const MAX_EDGE = 896;
const MAX_BYTES = 600 * 1024;
const QUALITIES = [0.8, 0.6];
/** For `accept` of a file input. */
export const PHOTO_TYPES = "image/jpeg,image/png,image/webp";

let last: Promise<unknown> = Promise.resolve();

/**
 * A JPEG of at most 896 px and 600 KB. Throws an ApiError whose `message` says in plain words why the photo
 * is refused. One photo at a time, whoever asks: a phone has no memory for more.
 */
export function prepare(file: Blob): Promise<Blob> {
  const result = last.then(() => shrink(file));
  last = result.catch(() => {});
  return result;
}

async function shrink(file: Blob): Promise<Blob> {
  if (!PHOTO_TYPES.split(",").includes(file.type)) throw refused("Use a JPG, PNG or WebP photo.");
  const photo = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(unopened);
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(photo.width, photo.height));
    const [width, height] = [photo.width, photo.height].map((edge) => Math.max(1, Math.round(edge * scale)));
    const canvas = new OffscreenCanvas(width, height);
    const draw = canvas.getContext("2d");
    if (!draw) return unopened();
    draw.imageSmoothingQuality = "high";
    // A JPEG has no transparency: without this it turns black.
    draw.fillStyle = "white";
    draw.fillRect(0, 0, width, height);
    draw.drawImage(photo, 0, 0, width, height);
    for (const quality of QUALITIES) {
      const result = await canvas.convertToBlob({ type: "image/jpeg", quality }).catch(unopened);
      if (result.size <= MAX_BYTES) return result;
    }
    throw refused("This photo is too large, even after making it smaller.");
  } finally {
    photo.close();
  }
}

const refused = (reason: string) => new ApiError("invalid_input", reason);

function unopened(): never {
  throw refused("This photo could not be opened.");
}
