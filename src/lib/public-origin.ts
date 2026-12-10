/** Public origin for a new host. Never invents a Grok domain. */
import { isPilot } from "./pilot-env.ts";

export const PILOT_PUBLIC_ORIGIN = "https://unique-advisor-pilot-unique-advisor.vercel.app";

export function configuredPublicOrigin(env: NodeJS.ProcessEnv = process.env) {
  if (isPilot(env)) return PILOT_PUBLIC_ORIGIN;
  const raw = (env.PUBLIC_APP_URL || env.BETTER_AUTH_URL || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !local) return "";
    return url.origin;
  } catch {
    return "";
  }
}

export function absoluteAppUrl(path: string) {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const origin = configuredPublicOrigin();
  return origin ? `${origin}${normalized}` : normalized;
}

/** Zoom's redirect must be the configured https origin. Empty means sign-in does not start. */
export function zoomRedirectUri() {
  const origin = configuredPublicOrigin();
  return origin ? `${origin}/api/zoom/callback` : "";
}

/** A Zoom app Client ID. An email, including one filled by a password manager, is rejected. */
export function zoomClientIdError(value: string) {
  const id = String(value || "").trim();
  if (!id) return "Enter the Zoom Client ID from the Zoom app. An email address is not a Client ID. Nothing was saved.";
  if (id.includes("@") || /\s/.test(id)) return "That is an email or a sentence, not a Zoom Client ID. Nothing was saved.";
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) return "The Zoom Client ID must be the app's Client ID. Nothing was saved.";
  return "";
}
