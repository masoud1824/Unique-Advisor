import { createHash } from "node:crypto";
import type { Lane } from "./catalog.ts";

export type NewsletterDraft = {
  design: string;
  title: string;
  signature: string;
  invitation: string;
  sections: Array<{ title: string; body: string }>;
  version: number;
};

export type LetterDraft = {
  design: string;
  title: string;
  to: string;
  body: string;
  version: number;
};

export type EmailDraft = {
  threadId: string;
  to: string;
  subject: string;
  body: string;
  version: number;
  approvedHash: string;
  sendClaim: string;
  delivery: "" | "accepted" | "uncertain" | "failed";
};

export type PrototypeState = {
  lane: Lane;
  newsletter: NewsletterDraft | null;
  letter: LetterDraft | null;
  email: EmailDraft | null;
  pendingAsk: "" | "web-search";
  webSearchDone: boolean;
  calendarEventId: string;
  proposedTimes: string[];
  messages: Array<{ role: "user" | "assistant"; text: string }>;
  activity: Array<{ tool: string; outcome: string }>;
  usage: { inputTokens: number | null; outputTokens: number | null; cost: string };
  reservedTokens: number;
  anthropicSessionId: string;
  anthropicAgentId: string;
};

export function emptyState(lane: Lane): PrototypeState {
  return {
    lane,
    newsletter: null,
    letter: null,
    email: null,
    pendingAsk: "",
    webSearchDone: false,
    calendarEventId: "",
    proposedTimes: [],
    messages: [],
    activity: [],
    usage: { inputTokens: null, outputTokens: null, cost: "The provider has not reported a cost. This is not zero." },
    reservedTokens: 0,
    anthropicSessionId: "",
    anthropicAgentId: "",
  };
}

export function draftHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

export const TOKEN_ALLOWANCE = Number(process.env.UA_CLAUDE_PROTOTYPE_TOKEN_ALLOWANCE || 200_000);

export function recordedTokens(state: PrototypeState) {
  return (state.usage.inputTokens || 0) + (state.usage.outputTokens || 0) + state.reservedTokens;
}

export function claimReservation(used: number, alreadyReserved: number, allowance = TOKEN_ALLOWANCE) {
  if (used + alreadyReserved + 8_000 > allowance) return { ok: false as const, reserved: alreadyReserved };
  return { ok: true as const, reserved: alreadyReserved + 8_000 };
}
