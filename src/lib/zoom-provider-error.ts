/** Sentences for a Zoom refusal. Never returns a secret, authorization code, or token. */

export function normalizeZoomCredential(clientId: string, clientSecret: string) {
  const id = String(clientId || "").trim();
  const secret = String(clientSecret || "").replace(/^\uFEFF/, "").trim();
  if (!id || !secret) return { ok: false as const, error: "Add the Zoom app in Superadmin first." };
  if (secret === id || secret.includes("@") || /[•●*]{3,}/.test(secret)) {
    return { ok: false as const, error: "The saved Zoom Client Secret cannot be used. Paste the Development Client Secret again in Superadmin. Nothing was connected." };
  }
  return { ok: true as const, clientId: id, clientSecret: secret };
}

export function zoomProviderFailure(raw: string) {
  const text = String(raw || "").replace(/\s+/g, " ").trim();
  if (!text) return "Zoom sign-in did not finish. Nothing was connected.";
  let error = "";
  let reason = "";
  const jsonStart = text.indexOf("{");
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(text.slice(jsonStart)) as { error?: unknown; reason?: unknown; error_description?: unknown };
      error = String(parsed.error || "");
      reason = String(parsed.reason || parsed.error_description || "");
    } catch {
      error = "";
    }
  }
  const blob = `${error} ${reason} ${text}`.toLowerCase();
  if (blob.includes("invalid_client") || blob.includes("invalid client_id") || blob.includes("invalid client id")) {
    return "Zoom refused the saved app credentials. The Development Client ID and Client Secret do not match. Nothing was connected. Paste both again from the same Zoom Development section, then press Sign in with Zoom.";
  }
  if (blob.includes("access_denied")) return "Zoom sign-in was cancelled. Nothing was connected.";
  if (blob.includes("redirect")) {
    return "Zoom refused the return address. Nothing was connected. The pilot callback is https://unique-advisor-pilot-unique-advisor.vercel.app/api/zoom/callback. Keep the original callback allowed as well.";
  }
  const plain = (reason || text)
    .replace(/bearer\s+\S+/gi, "")
    .replace(/[A-Za-z0-9+/_=-]{24,}/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  if (!plain || plain === "{" || plain === "}") return "Zoom sign-in did not finish. Nothing was connected.";
  return plain.toLowerCase().includes("nothing was connected") ? plain : `${plain} Nothing was connected.`;
}
