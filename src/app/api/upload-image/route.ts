import { NextRequest, NextResponse } from "next/server";
import { pinImageToIpfs } from "@/lib/ipfsUpload";
import { validateAltText, validateImageFile } from "@/lib/imageValidation";
import { checkImageContent } from "@/lib/imageSniff";
import { createRateLimiter, getClientIp } from "@/lib/rateLimit";

const uploadRateLimiter = createRateLimiter("image_uploads", 60_000, 5);

export async function POST(req: NextRequest) {
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ message: "Invalid form data" }, { status: 400 });
  }

  const file = formData.get("file");
  if (!file || !(file instanceof File)) {
    return NextResponse.json({ message: "file is required" }, { status: 400 });
  }

  const altTextValue = formData.get("altText");
  const altText = typeof altTextValue === "string" ? altTextValue : undefined;

  // Alt text is required for accessibility: a missing form field yields
  // `undefined`, which `validateAltText` rejects the same way as a blank value.
  const altValidation = validateAltText(altText);
  if (!altValidation.valid) {
    return NextResponse.json(
      { message: altValidation.error ?? "Alt text is required for accessibility" },
      { status: 400 },
    );
  }

  const validation = validateImageFile(file);
  if (!validation.valid) {
    return NextResponse.json(
      { message: validation.error ?? "Invalid image file" },
      { status: 400 },
    );
  }

  // The MIME type is client-supplied, so check the actual bytes too.
  const content = await checkImageContent(file, file.type);
  if (!content.valid) {
    return NextResponse.json({ message: content.error ?? "Invalid image file" }, { status: 400 });
  }

  if (!(await uploadRateLimiter.check(getClientIp(req)))) {
    return NextResponse.json(
      { message: "Too many uploads. Please wait before trying again." },
      { status: 429 },
    );
  }

  try {
    const url = await pinImageToIpfs(file, file.name || "cover-image");
    return NextResponse.json({ url });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed";
    const status = message.includes("not configured") ? 503 : 502;
    return NextResponse.json({ message }, { status });
  }
}
