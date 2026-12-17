import { NextRequest, NextResponse } from "next/server";
import { getKeyValueStore } from "@/lib/persistentStore";
import { pinImageToIpfs } from "@/lib/ipfsUpload";
import { MAX_BANNER_BYTES, PROFILE_LINKS, BANNER_TYPES } from "@/lib/creatorProfile";

export const dynamic = "force-dynamic";

function creatorProfileStorageKey(address: string): string {
  return `poh:creator-profile-server:${address}`;
}

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const address = formData.get("address");
    const displayName = formData.get("displayName");
    const bannerFile = formData.get("banner");

    if (!address || typeof address !== "string") {
      return NextResponse.json({ error: "address is required" }, { status: 400 });
    }

    let banner = "";
    if (bannerFile && bannerFile instanceof File && bannerFile.size > 0) {
      if (!BANNER_TYPES.includes(bannerFile.type) || bannerFile.size > MAX_BANNER_BYTES) {
        return NextResponse.json({ error: "Invalid banner file" }, { status: 400 });
      }
      try {
        banner = await pinImageToIpfs(bannerFile, `creator-banner-${address}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Banner upload failed";
        const status = message.includes("not configured") ? 503 : 502;
        return NextResponse.json({ error: message }, { status });
      }
    }

    const links: Record<string, string> = {};
    for (const linkName of PROFILE_LINKS) {
      const linkValue = formData.get(`links.${linkName}`);
      links[linkName] = typeof linkValue === "string" ? linkValue : "";
    }

    const profile = {
      displayName: typeof displayName === "string" ? displayName : "",
      banner,
      links,
    };

    const store = getKeyValueStore();
    await store.set(creatorProfileStorageKey(address), profile);

    return NextResponse.json({ success: true, profile });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  try {
    const searchParams = req.nextUrl.searchParams;
    const address = searchParams.get("address");

    if (!address) {
      return NextResponse.json({ error: "address is required" }, { status: 400 });
    }

    const store = getKeyValueStore();
    const profile = await store.get(creatorProfileStorageKey(address));

    return NextResponse.json(profile || null);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
