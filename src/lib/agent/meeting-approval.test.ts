import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { draftOnlyTurn } from "../advisor-intent.ts";
import { dispatchTypedAdvisor, executeWrittenTool, sendNotAuthorized, type WrittenPorts } from "./written-desk.ts";
import {
  calendarWriteGranted,
  graphCalendarEvent,
  memoryMeetingDesk,
  scopesFromMicrosoftAccessToken,
  zoomMeetingWriteGranted,
  type MeetingDesk,
  type OutlookCreateResult,
  type ZoomCreateResult,
} from "./meeting-approval.ts";

const APPROVAL = "Approve this exact proposal. Create one Zoom meeting on December 11, 2026, from 10:00–10:15 a.m. Toronto time, add it to my Outlook calendar, and send one invitation only to info@zangenehlaw.ca. Include the Zoom join link. If calendar write permission is missing, stop and explain. Report each action’s actual result, and do not retry an uncertain send or create a duplicate.";
const PARAPHRASE = "I approve the pending meeting Unique Advisor Pilot Test on December 11, 2026 at 10:00 a.m. Toronto time. Add it to Outlook and send one invitation to info@zangenehlaw.ca.";
const PROPOSE = "Propose a Zoom meeting titled Unique Advisor Pilot Test on December 11, 2026 from 10:00 a.m. to 10:15 a.m. America/Toronto for info@zangenehlaw.ca and wait for approval.";

const PROPOSAL_ARGS = {
  person: "Unique Advisor Pilot Test",
  title: "Unique Advisor Pilot Test",
  recipient: "info@zangenehlaw.ca",
  when: "December 11, 2026",
  time: "10:00 a.m.",
  minutes: 15,
  timeZone: "America/Toronto",
  kind: "Zoom",
};

function token(scope: string) {
  return `aaa.${Buffer.from(JSON.stringify({ scp: scope }), "utf8").toString("base64url")}.sig`;
}

function ports(desk?: MeetingDesk, extra: Partial<WrittenPorts> = {}): WrittenPorts {
  return {
    designs: [],
    async getDraft() { return null; },
    async saveDraft() { throw new Error("draft save is not part of this test"); },
    async listCards() { return []; },
    async listContacts() { return []; },
    async previewCard() { return { ok: false, error: "no card" }; },
    async searchForms() { return "not used"; },
    async listAppointments() { return []; },
    async readService(kind) { return `${kind} read succeeded. This read does not grant write permission.`; },
    meetingDesk: desk,
    ...extra,
  };
}

function scriptedModel(steps: Array<{ tools?: Array<{ name: string; arguments?: Record<string, unknown> }>; content?: string }>) {
  let calls = 0;
  return {
    calls: () => calls,
    fetch: async () => {
      calls += 1;
      const step = steps[calls - 1];
      if (!step) throw new Error("the model was asked to invent a result");
      return new Response(JSON.stringify({
        id: `req-${calls}`,
        model: "grok-4.7",
        choices: [{
          message: {
            content: step.content || "",
            tool_calls: (step.tools || []).map((tool, index) => ({
              id: `call-${calls}-${index}`,
              type: "function",
              function: { name: tool.name, arguments: JSON.stringify(tool.arguments || {}) },
            })),
          },
        }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  };
}

async function withModel<T>(run: () => Promise<T>) {
  const previous = process.env.UA_AI_ENABLED;
  const halt = process.env.UA_BUDGET_HALT;
  process.env.UA_AI_ENABLED = "1";
  delete process.env.UA_BUDGET_HALT;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.UA_AI_ENABLED;
    else process.env.UA_AI_ENABLED = previous;
    if (halt === undefined) delete process.env.UA_BUDGET_HALT;
    else process.env.UA_BUDGET_HALT = halt;
  }
}

function harness(options: {
  advisorId?: number;
  calendarWrite?: boolean;
  zoomWrite?: boolean;
  recipientAllowed?: boolean;
  zoom?: () => ZoomCreateResult;
  outlook?: () => OutlookCreateResult;
} = {}) {
  const calls = { zoom: 0, outlook: 0, capabilities: 0 };
  const events: Array<ReturnType<typeof graphCalendarEvent>> = [];
  const desk = memoryMeetingDesk(options.advisorId || 42, {
    async capabilities() {
      calls.capabilities += 1;
      return {
        writesBlocked: false,
        recipientAllowed: options.recipientAllowed !== false,
        recipientReason: options.recipientAllowed === false ? "That address is not a pilot test destination." : "",
        calendarWrite: options.calendarWrite !== false,
        zoomWrite: options.zoomWrite !== false,
        calendarScope: options.calendarWrite === false ? "Calendars.Read" : "Calendars.ReadWrite Mail.Send",
        zoomScope: options.zoomWrite === false ? "meeting:read:meeting" : "meeting:write:meeting meeting:read:meeting",
      };
    },
    async createZoom(payload) {
      calls.zoom += 1;
      if (options.zoom) return options.zoom();
      assert.equal(payload.recipient, "info@zangenehlaw.ca");
      return { ok: true, zoomId: "9001", join: "https://zoom.example/j/9001" };
    },
    async createOutlook(payload, zoom) {
      calls.outlook += 1;
      events.push(graphCalendarEvent(payload, zoom.join));
      if (options.outlook) return options.outlook();
      return { ok: true, outlookId: "AA11", invitation: "graph-invite" };
    },
  });
  return { calls, events, desk, ports: ports(desk) };
}

describe("meeting approval refusal", () => {
  it("does not treat a retry limit as a ban on the one approved send", () => {
    assert.equal(sendNotAuthorized(APPROVAL), "");
    assert.equal(draftOnlyTurn(APPROVAL), false);
    assert.equal(sendNotAuthorized("do not retry an uncertain send or create a duplicate"), "");
    assert.equal(sendNotAuthorized("Do not send."), "This message says not to send. Nothing was sent.");
    assert.equal(sendNotAuthorized("Never send it."), "This message says not to send. Nothing was sent.");
    assert.match(sendNotAuthorized("Please make this email shorter. Do not send it."), /not to send/);
    assert.match(sendNotAuthorized('The note says "yes".'), /quoted yes/);
    assert.match(sendNotAuthorized("Please check my calendar."), /does not approve/);
    assert.equal(sendNotAuthorized("please send it"), "");
    assert.equal(calendarWriteGranted(scopesFromMicrosoftAccessToken(token("Calendars.Read Mail.Read"))), false);
    assert.equal(calendarWriteGranted(scopesFromMicrosoftAccessToken(token("Calendars.ReadWrite Mail.Send"))), true);
    assert.equal(zoomMeetingWriteGranted("meeting:read:meeting"), false);
    assert.equal(zoomMeetingWriteGranted("meeting:write:meeting"), true);
  });
});

describe("typed meeting approval", () => {
  it("saves the proposal for this advisor and approves that exact payload once", async () => {
    const { calls, events, desk, ports: toolPorts } = harness();
    await withModel(async () => {
      const proposed = scriptedModel([
        { tools: [
          { name: "read_service", arguments: { kind: "zoom" } },
          { name: "read_service", arguments: { kind: "calendar" } },
          { name: "propose_meeting", arguments: PROPOSAL_ARGS },
        ] },
        { content: "I already created everything." },
      ]);
      const first = await dispatchTypedAdvisor({
        text: PROPOSE,
        ports: toolPorts,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: proposed.fetch,
      });
      assert.equal(proposed.calls(), 1);
      assert.match(first.reply, /Pending meeting #1 version 1 for advisor 42/);
      assert.match(first.reply, /Unique Advisor Pilot Test/);
      assert.match(first.reply, /2026-12-11T10:00 to 2026-12-11T10:15 America\/Toronto/);
      assert.match(first.reply, /info@zangenehlaw\.ca/);
      assert.match(first.reply, /Nothing was booked or sent/);
      assert.equal(calls.zoom, 0);
      assert.equal(calls.outlook, 0);
      const saved = await desk.latest();
      assert.equal(saved?.advisorId, 42);
      assert.equal(saved?.version, 1);
      assert.equal(saved?.payload.recipient, "info@zangenehlaw.ca");

      const approved = scriptedModel([
        { tools: [{ name: "approve_pending", arguments: {} }] },
        { content: "All steps succeeded." },
      ]);
      const second = await dispatchTypedAdvisor({
        text: APPROVAL,
        history: [{ role: "assistant", content: first.reply }],
        ports: toolPorts,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: approved.fetch,
      });
      assert.equal(approved.calls(), 1);
      assert.match(second.reply, /Zoom meeting 9001 was created/);
      assert.match(second.reply, /https:\/\/zoom\.example\/j\/9001/);
      assert.match(second.reply, /Outlook event AA11/);
      assert.match(second.reply, /No separate email was sent/);
      assert.match(second.reply, /Both steps have receipts/);
      assert.doesNotMatch(second.reply, /All steps succeeded/);
      assert.equal(calls.zoom, 1);
      assert.equal(calls.outlook, 1);
      assert.equal(events.length, 1);
      assert.equal(events[0].attendees.length, 1);
      assert.equal(events[0].attendees[0].emailAddress.address, "info@zangenehlaw.ca");
      assert.equal("toRecipients" in events[0], false);
      assert.match(String(events[0].body.content), /Join Zoom/);
    });
  });

  it("accepts a paraphrase and still refuses a different advisor's row", async () => {
    const mine = harness({ advisorId: 42 });
    const other = harness({ advisorId: 99 });
    await executeWrittenTool(mine.ports, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const foreign = await executeWrittenTool(other.ports, "approve_pending", {}, PARAPHRASE);
    assert.match(foreign.text, /not saved for this advisor/);
    assert.equal(mine.calls.zoom, 0);
    assert.equal(other.calls.zoom, 0);
    await withModel(async () => {
      const model = scriptedModel([{ tools: [{ name: "approve_pending", arguments: {} }] }]);
      const result = await dispatchTypedAdvisor({
        text: PARAPHRASE,
        ports: mine.ports,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: model.fetch,
      });
      assert.match(result.reply, /Zoom meeting 9001/);
      assert.equal(mine.calls.zoom, 1);
      assert.equal(mine.calls.outlook, 1);
    });
  });

  it("keeps an explicit ban, a quoted approval, an unrelated yes, and an ambiguous request from creating anything", async () => {
    const { calls, ports: toolPorts } = harness();
    await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const banned = await executeWrittenTool(toolPorts, "approve_pending", {}, "Do not send.");
    assert.match(banned.text, /not to send/);
    const quoted = await executeWrittenTool(toolPorts, "approve_pending", {}, `He wrote "${APPROVAL}"`);
    assert.match(quoted.text, /does not approve pending meeting/);
    const yes = await executeWrittenTool(toolPorts, "approve_pending", {}, "Yes.");
    assert.match(yes.text, /does not approve pending meeting/);
    const other = await executeWrittenTool(toolPorts, "approve_pending", {}, "Yes, send the newsletter to Avery Sample.");
    assert.match(other.text, /does not approve|not to send/);
    const ambiguous = await executeWrittenTool(toolPorts, "approve_pending", {}, "Maybe approve Unique Advisor Pilot Test on December 11, 2026 at 10:00 a.m. for info@zangenehlaw.ca, or not.");
    assert.match(ambiguous.text, /ambiguous/);
    assert.equal(calls.zoom, 0);
    assert.equal(calls.outlook, 0);
    assert.equal(calls.capabilities, 0);
  });

  it("does not run a cancelled meeting when the advisor later says yes", async () => {
    const { calls, ports: toolPorts } = harness();
    await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const cancelled = await executeWrittenTool(toolPorts, "cancel_pending", {}, "Cancel that.");
    assert.match(cancelled.text, /will not run/);
    const yes = await executeWrittenTool(toolPorts, "approve_pending", {}, "Yes.");
    assert.match(yes.text, /Nothing is waiting|not saved/);
    const again = await executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL);
    assert.match(again.text, /not saved/);
    assert.equal(calls.zoom, 0);
    assert.equal(calls.outlook, 0);
  });

  it("rejects the old approval after an edit and runs the new version once", async () => {
    const { calls, ports: toolPorts } = harness();
    await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const edited = await executeWrittenTool(toolPorts, "propose_meeting", { ...PROPOSAL_ARGS, time: "11:00 a.m." }, "Change it to 11:00 a.m.");
    assert.match(edited.text, /version 2/);
    assert.match(edited.text, /T11:00/);
    const stale = await executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL);
    assert.match(stale.text, /Nothing was created/);
    const named = await executeWrittenTool(toolPorts, "approve_pending", {}, "Approve version 1 of this exact proposal Unique Advisor Pilot Test on December 11, 2026 at 11:00 a.m. Toronto time for info@zangenehlaw.ca.");
    assert.match(named.text, /version 1/);
    assert.equal(calls.zoom, 0);
    const current = await executeWrittenTool(toolPorts, "approve_pending", {}, "Approve this exact proposal. Create the Zoom meeting Unique Advisor Pilot Test on December 11, 2026 at 11:00 a.m. Toronto time and invite only info@zangenehlaw.ca.");
    assert.match(current.text, /Zoom meeting 9001/);
    assert.equal(calls.zoom, 1);
    assert.equal(calls.outlook, 1);
  });

  it("returns the stored receipts for a second approval and for a concurrent approval", async () => {
    const { calls, ports: toolPorts } = harness();
    await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const [first, second] = await Promise.all([
      executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL),
      executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL),
    ]);
    const combined = `${first.text}\n${second.text}`;
    assert.match(combined, /Zoom meeting 9001/);
    assert.equal(calls.zoom, 1);
    assert.equal(calls.outlook, 1);
    const third = await executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL);
    assert.match(third.text, /not run again/);
    assert.match(third.text, /Zoom meeting 9001/);
    assert.equal(calls.zoom, 1);
    assert.equal(calls.outlook, 1);
  });

  it("keeps an uncertain Zoom id and does not create Outlook or retry", async () => {
    const { calls, ports: toolPorts } = harness({
      zoom: () => ({ ok: "uncertain", zoomId: "9001", join: "https://zoom.example/j/9001", error: "Zoom did not confirm the meeting. It was not retried." }),
    });
    await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const first = await executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL);
    assert.match(first.text, /uncertain/);
    assert.match(first.text, /not retried/i);
    assert.match(first.text, /Zoom meeting 9001/);
    assert.match(first.text, /Not every step succeeded/);
    assert.doesNotMatch(first.text, /Both steps have receipts/);
    assert.equal(calls.zoom, 1);
    assert.equal(calls.outlook, 0);
    const second = await executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL);
    assert.match(second.text, /not run again/);
    assert.equal(calls.zoom, 1);
    assert.equal(calls.outlook, 0);
  });

  it("reports a Zoom receipt when Outlook fails and does not send a second email or recreate Zoom", async () => {
    const { calls, ports: toolPorts } = harness({
      outlook: () => ({ ok: false, error: "Outlook did not add the event (403). No separate email was sent." }),
    });
    await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const first = await executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL);
    assert.match(first.text, /Zoom meeting 9001/);
    assert.match(first.text, /https:\/\/zoom\.example\/j\/9001/);
    assert.match(first.text, /No separate email was sent/);
    assert.match(first.text, /Not every step succeeded/);
    assert.equal(calls.zoom, 1);
    assert.equal(calls.outlook, 1);
    const again = await executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL);
    assert.match(again.text, /not run again/);
    assert.equal(calls.zoom, 1);
    assert.equal(calls.outlook, 1);
  });

  it("stops before any create when calendar write is missing", async () => {
    const { calls, ports: toolPorts } = harness({ calendarWrite: false });
    const read = await executeWrittenTool(toolPorts, "read_service", { kind: "calendar" }, "What is on my Outlook calendar?");
    assert.match(read.text, /read succeeded/);
    await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const result = await executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL);
    assert.match(result.text, /Calendar write permission is not granted/);
    assert.match(result.text, /does not prove write/);
    assert.match(result.text, /Nothing was created/);
    assert.equal(calls.zoom, 0);
    assert.equal(calls.outlook, 0);
    const zoomOnly = harness({ zoomWrite: false });
    await executeWrittenTool(zoomOnly.ports, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const missingZoom = await executeWrittenTool(zoomOnly.ports, "approve_pending", {}, APPROVAL);
    assert.match(missingZoom.text, /Zoom meeting write permission is not granted/);
    assert.equal(zoomOnly.calls.zoom, 0);
    assert.equal(zoomOnly.calls.outlook, 0);
  });

  it("does not book from generated prose when no pending row was saved", async () => {
    const { calls, ports: toolPorts } = harness();
    const result = await executeWrittenTool(toolPorts, "approve_pending", {}, APPROVAL);
    assert.match(result.text, /not saved/);
    assert.equal(calls.zoom, 0);
    assert.equal(calls.outlook, 0);
    const booking = readFileSync(new URL("./meeting-booking.ts", import.meta.url), "utf8");
    assert.doesNotMatch(booking, /graphSendMail|sendMail|\/me\/sendMail/);
    assert.match(booking, /graphCalendarEvent/);
    assert.match(booking, /advisorId/);
    const store = readFileSync(new URL("./meeting-store.ts", import.meta.url), "utf8");
    assert.ok((store.match(/advisor_id = \$\{advisorId\}/g) || []).length >= 8);
  });
});
