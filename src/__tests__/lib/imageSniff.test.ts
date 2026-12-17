/**
 * @jest-environment node
 */
import { checkImageContent, sniffImageType } from "@/lib/imageSniff";

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0];
const WEBP = [...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")];
const GIF = [...ascii("GIF89a"), 0, 0, 0, 0, 0, 0];
const TEXT = ascii("hello world, this is a note, not an image");

const fileOf = (bytes: number[], type: string) => new File([new Uint8Array(bytes)], "cover", { type });

describe("sniffImageType", () => {
  it("identifies real image headers", () => {
    expect(sniffImageType(new Uint8Array(PNG))).toBe("image/png");
    expect(sniffImageType(new Uint8Array(JPEG))).toBe("image/jpeg");
    expect(sniffImageType(new Uint8Array(WEBP))).toBe("image/webp");
    expect(sniffImageType(new Uint8Array(GIF))).toBe("image/gif");
  });

  it("returns null for text and for truncated headers", () => {
    expect(sniffImageType(new Uint8Array(TEXT))).toBeNull();
    expect(sniffImageType(new Uint8Array([0x89, 0x50]))).toBeNull();
  });
});

describe("checkImageContent", () => {
  it("accepts a real PNG declared as image/png", async () => {
    expect(await checkImageContent(fileOf(PNG, "image/png"), "image/png")).toEqual({ valid: true });
  });

  it("treats image/jpg as JPEG", async () => {
    expect(await checkImageContent(fileOf(JPEG, "image/jpg"), "image/jpg")).toEqual({ valid: true });
  });

  it("rejects a text file renamed and sent as image/png", async () => {
    const result = await checkImageContent(fileOf(TEXT, "image/png"), "image/png");
    expect(result.valid).toBe(false);
  });

  it("rejects a real PNG declared as JPEG", async () => {
    const result = await checkImageContent(fileOf(PNG, "image/jpeg"), "image/jpeg");
    expect(result.valid).toBe(false);
    expect(result.error).toBe("File content does not match its image type");
  });

  it("rejects SVG, which has no magic number and can carry script", async () => {
    const svg = fileOf(ascii("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), "image/svg+xml");
    expect((await checkImageContent(svg, "image/svg+xml")).valid).toBe(false);
  });
});
