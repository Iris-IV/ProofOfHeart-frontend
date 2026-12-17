/**
 * Decides an upload's format from its leading bytes (magic numbers), so the browser-supplied
 * MIME type cannot be used to pass a non-image off as an image.
 */
export type SniffedImageType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";

const HEADER_BYTES = 12;

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

export function sniffImageType(bytes: Uint8Array): SniffedImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "GIF8") return "image/gif";
  return null;
}

/**
 * Reads the first bytes of an upload and checks they match its declared type. SVG has no magic
 * number and is rejected here, because it can carry script.
 */
export async function checkImageContent(
  file: Blob,
  declaredType: string,
): Promise<{ valid: boolean; error?: string }> {
  const bytes = new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer());
  const actual = sniffImageType(bytes);
  if (!actual) return { valid: false, error: "File content is not a supported image" };

  const declared = declaredType.toLowerCase() === "image/jpg" ? "image/jpeg" : declaredType.toLowerCase();
  if (declared !== actual) return { valid: false, error: "File content does not match its image type" };
  return { valid: true };
}
