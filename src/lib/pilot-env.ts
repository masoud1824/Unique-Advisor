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

/** Names only the address being checked. It does not list the rest of the allowlist. */
export function pilotDestinationLine(address: string, env: NodeJS.ProcessEnv = process.env) {
  if (!isPilot(env)) return "";
  const email = String(address || "").trim().toLowerCase();
  if (!email.includes("@")) return "Pilot test destination: no recipient is saved, so approval would not create or send. Nothing was changed.";
  if (pilotRecipientAllowed(email, env).ok) return `Pilot test destination: ${email} is allowed.`;
  return `Pilot test destination: ${email} is not allowed. Approval would not create the meeting or send an invitation. Nothing was changed.`;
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

/** Empty means this send may continue. A sentence means it must not. */
export function pilotMailRefusal(address: string, env: NodeJS.ProcessEnv = process.env) {
  const allowed = pilotRecipientAllowed(address, env);
  if (!allowed.ok) return allowed.error;
  if (!isPilot(env)) return "";
  if (env.UA_OUTBOUND_BLOCK === "1") return "Outbound mail is blocked on this pilot. Nothing was sent.";
  if (env.UA_BUDGET_HALT === "1" || env.UA_BUDGET_HALT_MAIL === "1") return "The mail budget switch is on. Nothing was sent.";
  return "";
}
export function pilotJobsArmed(env: NodeJS.ProcessEnv = process.env) {
  return isPilot(env) && env.UA_PILOT_JOBS === "1" && env.UA_JOBS_EXECUTE === "1" && env.UA_OUTBOUND_BLOCK !== "1";
}
