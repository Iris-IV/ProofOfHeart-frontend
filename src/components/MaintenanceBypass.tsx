"use client";

/**
 * The bypass cookie is no longer written from the browser. It is issued and HMAC-signed by
 * POST /api/maintenance/bypass, so a client cannot forge it from a public allowlist. This component
 * is kept as a mount point for the layout and renders nothing.
 */
export default function MaintenanceBypass() {
  return null;
}
