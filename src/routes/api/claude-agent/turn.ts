import { createFileRoute } from "@tanstack/react-router";
import { gateAdvisor } from "@/lib/advisor-db";
import { readApprovedPdfBytes, readApprovedUsefulLink, searchOpenWeb } from "@/lib/form-lookup";
import { outboundBlocked } from "@/lib/outbound-guard";
import type { Lane } from "@/lib/claude-managed/catalog";
import { claudePrototypeEnabled } from "@/lib/claude-managed/client";
import { runPrototypeTurn } from "@/lib/claude-managed/run";
import { draftHash, type PrototypeState } from "@/lib/claude-managed/state";
import { loadPrototype, savePrototype } from "@/lib/claude-managed/store";

function laneOf(value: unknown): Lane {
  return value === "B" ? "B" : "A";
}

const tails = new Map<string, Promise<unknown>>();

function oneAtATime<T>(key: string, job: () => Promise<T>): Promise<T> {
  const previous = tails.get(key) || Promise.resolve();
  const run = previous.then(job, job);
  tails.set(key, run.then(() => undefined, () => undefined));
  return run;
}

function view(state: PrototypeState, lane: Lane, reply: string, sessionId: string, ok: boolean, blocked = "") {
  return {
    ok,
    reply,
    sessionId,
    blocked,
    lane,
    messages: state.messages.slice(-24),
    activity: state.activity.slice(-12),
    usage: state.usage,
    newsletter: state.newsletter,
    letter: state.letter,
    email: state.email
      ? {
          to: state.email.to,
          subject: state.email.subject,
          body: state.email.body,
          version: state.email.version,
          threadId: state.email.threadId,
          hash: draftHash(state.email.body),
          approved: Boolean(state.email.approvedHash),
          delivery: state.email.delivery,
        }
      : null,
    speechCost: "Speech recognition and playback do not report a dollar cost. That cost is not shown as zero.",
    allowanceNote: "Turns for one lane are queued on this server instance. Separate instances can both pass the allowance before either records usage. That overshoot is not shown as zero.",
  };
}

export const Route = createFileRoute("/api/claude-agent/turn")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!claudePrototypeEnabled()) {
          return Response.json({ ok: false, reply: "The Claude prototype is off. No request was made." }, { status: 404 });
        }
        const body = await request.json().catch(() => null) as { slug?: string; code?: string; lane?: string; text?: string; interrupt?: boolean; load?: boolean } | null;
        const gate = await gateAdvisor(body?.slug || "", body?.code || "").catch(() => null);
        if (!gate || !("ok" in gate) || !gate.ok) {
          return Response.json({ ok: false, reply: "The access code was not accepted. Nothing was opened." }, { status: 401 });
        }
        const lane = laneOf(body?.lane);
        return oneAtATime(`${gate.row.id}:${lane}`, async () => {
          const state = await loadPrototype(gate.row.id, lane);
          if (body?.load) {
            const reply = "Saved work for this lane is open. Nothing new was requested.";
            return Response.json({ ...view(state, lane, reply, state.anthropicSessionId, true), loaded: true });
          }
          const text = String(body?.text || "").trim();
          if (!body?.interrupt && !text) return Response.json({ ok: false, reply: "Say what you want done. Nothing was opened." }, { status: 400 });
          const result = await runPrototypeTurn({
            lane,
            text: text || "stop",
            state,
            interrupt: Boolean(body?.interrupt),
            ports: {
              async readPage(url) {
                const read = await readApprovedUsefulLink(url);
                if (!read.ok) return { ok: false, access: "access" in read ? read.access : "The page did not open." };
                return { ok: true, text: read.text, finalUrl: read.finalUrl };
              },
              async searchWeb(query) {
                return searchOpenWeb(query);
              },
              async verifyFile(url) {
                const file = await readApprovedPdfBytes(url);
                if (!file.ok) return { ok: false, access: file.access };
                return { ok: true, finalUrl: file.finalUrl };
              },
              async sendMail() {
                if (outboundBlocked()) return { ok: false, error: "Outbound mail is blocked in this environment. Nothing was sent." };
                return { ok: false, error: "No dedicated test mailbox is configured. Nothing was sent." };
              },
              async readCalendar() {
                return { ok: false, error: "No dedicated test calendar is connected. Availability was not guessed." };
              },
              async bookCalendar() {
                return { ok: false, error: "No dedicated test calendar is connected. Nothing was booked." };
              },
            },
          });
          let stored = true;
          try {
            await savePrototype(gate.row.id, result.state);
          } catch {
            stored = false;
          }
          const reply = stored ? result.reply : `${result.reply}\nThe draft was not stored. A refresh will not restore it.`;
          return Response.json(view(result.state, lane, reply, result.sessionId, result.ok, result.blocked || ""));
        });
      },
    },
  },
});
