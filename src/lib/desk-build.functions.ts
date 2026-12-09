import { createServerFn } from "@tanstack/react-start";

/** Same deployment the typed desk calls through askAssistant. No advisor data. */
export const readDeskBuild = createServerFn({ method: "GET" }).handler(async () => ({
  ok: true as const,
  commit: String(process.env.VERCEL_GIT_COMMIT_SHA || "local").slice(0, 12),
  env: String(process.env.VERCEL_ENV || "local"),
  host: String(process.env.VERCEL_URL || "local"),
  handler: "askAssistant",
}));
