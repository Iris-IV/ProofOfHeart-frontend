import { NextRequest, NextResponse } from "next/server";
import { verifySignedActor } from "@/lib/adminAuth";
import {
  allowlistFromEnv,
  BYPASS_COOKIE_MAX_AGE,
  MAINTENANCE_COOKIE,
  signBypassCookie,
} from "@/lib/maintenanceBypass";

/**
 * Issues the maintenance bypass cookie. The caller must prove control of an allowlisted key with a
 * signed request (see adminAuth); the cookie is HttpOnly and HMAC-signed by the server.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.MAINTENANCE_BYPASS_SECRET ?? "";
  if (!secret) {
    return NextResponse.json({ error: "Maintenance bypass is not configured" }, { status: 503 });
  }

  const address = await verifySignedActor(req);
  if (!address) {
    return NextResponse.json({ error: "Signed request required" }, { status: 401 });
  }

  const allowlist = allowlistFromEnv(process.env.MAINTENANCE_ALLOWLIST);
  if (!allowlist.includes(address.toUpperCase())) {
    return NextResponse.json({ error: "Not on the maintenance allowlist" }, { status: 403 });
  }

  const value = await signBypassCookie(address, Date.now(), secret);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(MAINTENANCE_COOKIE, value, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: BYPASS_COOKIE_MAX_AGE,
  });
  return response;
}
