export type DripStep = { title: string; body: string; waitDays?: number };

export const DRIP_INTERVALS = [
  [1, "Daily"],
  [2, "Every 2 days"],
  [3, "Every 3 days"],
  [7, "Every week"],
  [30, "Every month"],
] as const;

export function dripLabel(days: number) {
  return DRIP_INTERVALS.find((item) => item[0] === days)?.[1] ?? `Every ${days} days`;
}

/** Compare campaign titles when a dash or extra space is only punctuation. */
export function campaignNameKey(value: string) {
  return String(value || "").toLowerCase().replace(/[—–-]+/g, " ").replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
}

export function cleanSteps(value: unknown): DripStep[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 12)
    .map((item) => {
      const step = item && typeof item === "object" ? (item as { title?: unknown; body?: unknown; waitDays?: unknown }) : {};
      const wait = Number(step.waitDays);
      const next: DripStep = {
        title: String(step.title ?? "").trim().slice(0, 140),
        body: String(step.body ?? "").trim().slice(0, 4000),
      };
      if (Number.isFinite(wait) && wait > 0) next.waitDays = Math.min(365, Math.round(wait));
      return next;
    })
    .filter((step) => true);
}

export function packDrip(steps: DripStep[], everyDays: number, design = "plum") {
  return JSON.stringify({ steps: cleanSteps(steps), everyDays, design });
}

export function readDripPack(raw: string): { steps: DripStep[]; everyDays: number; design: string } | null {
  try {
    const parsed = JSON.parse(raw) as { steps?: unknown; everyDays?: unknown; design?: unknown };
    const steps = cleanSteps(parsed.steps);
    const everyDays = DRIP_INTERVALS.some((item) => item[0] === Number(parsed.everyDays)) ? Number(parsed.everyDays) : 7;
    const design = typeof parsed.design === "string" ? parsed.design : "plum";
    if (steps.length === 0) return null;
    return { steps, everyDays, design };
  } catch {
    return null;
  }
}
