/** Commit baked into this browser bundle at build time. It is the loaded page, not the alias. */
export function loadedDeskCommit() {
  const value = import.meta.env?.VITE_UA_COMMIT;
  return typeof value === "string" && value ? value.slice(0, 12) : "local";
}

export function deskBuildLabel(loaded: string, server?: { commit?: string; env?: string } | null) {
  const commit = String(loaded || "local").slice(0, 12) || "local";
  const serverCommit = String(server?.commit || "").slice(0, 12);
  if (!serverCommit) return `Build ${commit}`;
  if (serverCommit !== commit) return `Build ${commit} · server ${serverCommit}`;
  const env = String(server?.env || "").trim();
  return env ? `Build ${commit} · ${env}` : `Build ${commit}`;
}
