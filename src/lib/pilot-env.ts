/** Private pilot host. Staging and development stay fail-closed. This module does not open a network call. */

export const PILOT_BANNER =
  "PRIVATE PILOT — invitation only. Sends stay limited to the test destinations you set. Scheduled jobs stay off until you turn them on.";

export function isPilot(env: NodeJS.ProcessEnv = process.env) {
  return env.UA_HOST_ENV === "pilot" && env.UA_RELEASE_ENV === "pilot";
}

export function pilotTestRecipients(env: NodeJS.ProcessEnv = process.env) {
  return [...new Set(String(env.UA_PILOT_TEST_RECIPIENTS || "").split(/[,;\s]+/).map((item) => item.trim().toLowerCase()).filter((item) => item.includes("@")))];
}

export function pilotRecipientAllowed(address: string, env: NodeJS.ProcessEnv = process.env): { ok: true } | { ok: false; error: string } {
  if (!isPilot(env)) return { ok: true };
  const list = pilotTestRecipients(env);
  if (!list.length) return { ok: false, error: "Set the pilot test destinations before anything is sent. Nothing was sent." };
  const email = String(address || "").trim().toLowerCase();
  if (!list.includes(email)) return { ok: false, error: "That address is not a pilot test destination. Nothing was sent." };
  return { ok: true };
}

export function pilotDropboxAllowed(folder: string, env: NodeJS.ProcessEnv = process.env): { ok: true } | { ok: false; error: string } {
  if (!isPilot(env)) return { ok: true };
  const prefix = (String(env.UA_PILOT_DROPBOX_PREFIX || "/Pilot Tests").trim() || "/Pilot Tests").replace(/\/$/, "");
  const path = String(folder || "").trim();
  if (path !== prefix && !path.startsWith(`${prefix}/`)) {
    return { ok: false, error: `Pilot saves stay inside ${prefix}. Nothing was saved.` };
  }
  return { ok: true };
}

/** Scheduled sends stay off on the pilot until both switches are set. An execution flag alone does not arm them. */
export function pilotJobsArmed(env: NodeJS.ProcessEnv = process.env) {
  return isPilot(env) && env.UA_PILOT_JOBS === "1" && env.UA_JOBS_EXECUTE === "1" && env.UA_OUTBOUND_BLOCK !== "1";
}
