import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export type DeskTrace = { id: string; commit: string; env: string; host: string };

const traces = new AsyncLocalStorage<DeskTrace>();

export function deskCommit() {
  return String(process.env.VERCEL_GIT_COMMIT_SHA || "local").slice(0, 12);
}

export function currentDeskTrace() {
  return traces.getStore() || null;
}

export function deskTraceLine(trace: DeskTrace | null = currentDeskTrace()) {
  const row = trace || {
    id: "none",
    commit: deskCommit(),
    env: process.env.VERCEL_ENV || "local",
    host: process.env.VERCEL_URL || "local",
  };
  return `Ref ${row.commit} ${row.id} env=${row.env} host=${row.host} handler=dispatchTypedAdvisor`;
}

export function runWithDeskTrace<T>(fn: () => Promise<T>) {
  const trace: DeskTrace = {
    id: randomBytes(4).toString("hex"),
    commit: deskCommit(),
    env: process.env.VERCEL_ENV || "local",
    host: process.env.VERCEL_URL || "local",
  };
  return traces.run(trace, fn);
}
