import { z } from "zod";

export const MAX_BANNER_BYTES = 2 * 1024 * 1024;
export const BANNER_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const PROFILE_LINKS = ["website", "twitter", "linkedin"] as const;

export function isSafeProfileLink(value: string): boolean {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

const link = z.string().trim().max(2048).refine(isSafeProfileLink);
const profileSchema = z.object({
  displayName: z.string().trim().max(80),
  banner: z
    .string()
    .max(2_800_000)
    .refine(
      (value) => value === "" || /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value),
    ),
  links: z.object({ website: link, twitter: link, linkedin: link }),
});

export type CreatorProfile = z.infer<typeof profileSchema>;

export const EMPTY_CREATOR_PROFILE: CreatorProfile = {
  displayName: "",
  banner: "",
  links: { website: "", twitter: "", linkedin: "" },
};

export function creatorProfileKey(address: string): string {
  return `poh:creator-profile:v1:${address}`;
}

export function parseCreatorProfile(raw: string | null): CreatorProfile {
  try {
    const result = profileSchema.safeParse(JSON.parse(raw ?? "null"));
    return result.success ? result.data : EMPTY_CREATOR_PROFILE;
  } catch {
    return EMPTY_CREATOR_PROFILE;
  }
}

export async function saveCreatorProfile(address: string, profile: CreatorProfile): Promise<void> {
  const validated = profileSchema.parse(profile);
  window.localStorage.setItem(creatorProfileKey(address), JSON.stringify(validated));
  window.dispatchEvent(new Event("poh:creator-profile-changed"));

  try {
    const formData = new FormData();
    formData.append("address", address);
    formData.append("displayName", validated.displayName);

    for (const [key, url] of Object.entries(validated.links)) {
      formData.append(`links.${key}`, url);
    }

    if (validated.banner && validated.banner.startsWith("data:")) {
      const response = await fetch(validated.banner);
      const blob = await response.blob();
      formData.append("banner", blob, "banner.jpg");
    } else if (validated.banner) {
      formData.append("banner", validated.banner);
    }

    await fetch("/api/creator-profile", {
      method: "POST",
      body: formData,
    });
  } catch (err) {
    console.error("Failed to sync profile to server:", err);
  }
}

export async function loadCreatorProfile(address: string): Promise<CreatorProfile> {
  try {
    const response = await fetch(`/api/creator-profile?address=${encodeURIComponent(address)}`);
    if (response.ok) {
      const data = await response.json();
      if (data) return profileSchema.parse(data);
    }
  } catch (err) {
    console.error("Failed to load profile from server:", err);
  }

  const raw = typeof window !== "undefined" ? window.localStorage.getItem(creatorProfileKey(address)) : null;
  return parseCreatorProfile(raw);
}
