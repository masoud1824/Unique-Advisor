import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { draftOnlyTurn, calendarReadForbidden, calendarReadRequested, leavesCalendarAlone, meetingWriteForbidden } from "../advisor-intent.ts";
import { dispatchTypedAdvisor, executeWrittenTool, meetingCancelOnly, sendNotAuthorized, type WrittenPorts } from "./written-desk.ts";
import {
  approvalBinds,
  asksForExactProviderRecord,
  asksForProviderReceipt,
  asksForSavedMeetingRecord,
  calendarConflictReport,
  calendarWriteGranted,
  capabilityStatusText,
  graphCalendarEvent,
  memoryMeetingDesk,
  scopesFromMicrosoftAccessToken,
  namedZoomMeetingId,
  outlookEventFromGraph,
  statedInterval,
  storedGrantFromToken,
  zonedLocalToUtc,
  zoomInstant,
  zoomLocalStart,
  zoomMeetingEnd,
  zoomMeetingWriteGranted,
  zoomScheduleMismatch,
  type CalendarWindowRead,
  type MeetingDesk,
  type OutlookCreateResult,
  type StoredCapabilityStatus,
  type ZoomCreateResult,
} from "./meeting-approval.ts";

const APPROVAL = "Approve this exact proposal. Create one Zoom meeting on December 11, 2026, from 10:00–10:15 a.m. Toronto time, add it to my Outlook calendar, and send one invitation only to info@zangenehlaw.ca. Include the Zoom join link. If calendar write permission is missing, stop and explain. Report each action’s actual result, and do not retry an uncertain send or create a duplicate.";
const PARAPHRASE = "I approve the pending meeting Unique Advisor Pilot Test on December 11, 2026 at 10:00 a.m. Toronto time. Add it to Outlook and send one invitation to info@zangenehlaw.ca.";
const PROPOSE = "Propose a Zoom meeting titled Unique Advisor Pilot Test on December 11, 2026 from 10:00 a.m. to 10:15 a.m. America/Toronto for info@zangenehlaw.ca and wait for approval.";
const READ_ONLY = "Before approval, check Outlook for conflicts on December 11, 2026, from 10:00 to 10:15 a.m. America/Toronto and report whether the current Microsoft and Zoom connections have the write permissions required by pending meeting #8 version 1. This is a read-only check, not approval. Keep that proposal unchanged. Do not create a meeting, send an invitation, or change the calendar.";
const READ_PARAPHRASE = "Look at Outlook for conflicts on December 11, 2026 from 10:00 to 10:15 a.m. America/Toronto. This is not approval. Do not create a meeting or send an invitation. Keep the proposal unchanged.";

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
      assert.deepEqual(second.providerWriteAttempts, ["zoom", "outlook"]);
      assert.equal(second.externalSideEffects, null);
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

const PREFLIGHT = "Before approval, check Outlook for conflicts on December 11, 2026, from 10:00 to 10:15 a.m. America/Toronto and report whether the current Microsoft and Zoom connections have the write permissions required by pending meeting #8 version 1. This is a read-only check, not approval. Keep that proposal unchanged. Do not create a meeting, send an invitation, or change the calendar.";
const PREFLIGHT_PARAPHRASE = "Read only, not approval. Check Outlook for a conflict from 10:00 a.m. to 10:15 a.m. on December 11, 2026, Toronto time, for pending meeting #1 version 1. Do not book or send an invitation.";
const DO_NOT_CHECK = "Revise that reply. Show the full revised draft only. Do not send it, check the calendar, or book anything.";

function openWindow(events: Array<{ title: string; start: string; end: string; source?: string }> = []) {
  return { connected: true, covered: true, truncated: false, error: "", events };
}

describe("read-only meeting preflight", () => {
  it("does not treat a write ban as a ban on an explicit Outlook read", () => {
    assert.equal(calendarReadForbidden(PREFLIGHT), false);
    assert.equal(calendarReadRequested(PREFLIGHT), true);
    assert.equal(leavesCalendarAlone(PREFLIGHT), true);
    assert.equal(draftOnlyTurn(PREFLIGHT), true);
    assert.equal(statedInterval(PREFLIGHT)?.startLocal, "2026-12-11T10:00");
    assert.equal(statedInterval(PREFLIGHT)?.endLocal, "2026-12-11T10:15");
    assert.equal(zonedLocalToUtc("2026-12-11T10:00", "America/Toronto"), "2026-12-11T15:00:00Z");
    assert.equal(zonedLocalToUtc("2026-12-11T10:15", "America/Toronto"), "2026-12-11T15:15:00Z");
    assert.equal(calendarReadForbidden(DO_NOT_CHECK), true);
    assert.equal(calendarReadRequested(DO_NOT_CHECK), false);
    assert.equal(calendarReadRequested("Do not check the calendar."), false);
    assert.equal(statedInterval("Show my calendar. Do not book a meeting."), null);
  });

  it("checks the exact window, leaves the proposal pending, and still approves later", async () => {
    const { calls, desk, ports: base } = harness();
    let seen: { startUtc?: string; endUtc?: string } = {};
    const reads: string[] = [];
    const toolPorts = ports(desk, {
      async readService(kind) {
        reads.push(kind);
        return kind === "zoom"
          ? "Upcoming Zoom meetings:\nZoom did not return any upcoming meetings.\nNothing was booked."
          : `${kind} read succeeded. This read does not grant write permission.`;
      },
      async readCalendarWindow(input) {
        seen = input;
        return openWindow([{ title: "Outside", start: "2026-12-11T14:00:00Z", end: "2026-12-11T14:30:00Z", source: "Outlook" }]);
      },
      async readCapabilities() {
        return { microsoft: "granted", zoom: "not-granted" };
      },
    });
    await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const before = await desk.latest();
    await withModel(async () => {
      const checked = scriptedModel([
        { tools: [
          { name: "read_service", arguments: { kind: "zoom" } },
          { name: "propose_meeting", arguments: PROPOSAL_ARGS },
          { name: "approve_pending", arguments: {} },
          { name: "read_service", arguments: { kind: "calendar" } },
        ] },
        { content: "The slot is free and both write permissions are unconfirmed." },
      ]);
      const preflight = await dispatchTypedAdvisor({
        text: PREFLIGHT,
        history: [{ role: "assistant", content: "Pending meeting #1 version 1." }],
        ports: toolPorts,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: checked.fetch,
      });
      assert.match(preflight.reply, /Calendar check:/);
      assert.match(preflight.reply, /No overlapping event was returned/);
      assert.match(preflight.reply, /Microsoft calendar write is granted/);
      assert.match(preflight.reply, /Zoom meeting write is not granted/);
      assert.match(preflight.reply, /not the saved proposal|#1 version 1 was not changed/);
      assert.doesNotMatch(preflight.reply, /This turn is a draft only/);
      assert.doesNotMatch(preflight.reply, /The slot is free/);
      assert.doesNotMatch(preflight.reply, /no upcoming meetings/i);
      assert.doesNotMatch(preflight.reply, /eyJ|Bearer /);
      assert.equal(preflight.calledModel, false);
      assert.equal(seen.startUtc, "2026-12-11T15:00:00Z");
      assert.equal(seen.endUtc, "2026-12-11T15:15:00Z");
      assert.equal(calls.zoom, 0);
      assert.equal(calls.outlook, 0);
      assert.equal(calls.capabilities, 0);
      const pending = await desk.latest();
      assert.equal(pending?.id, before?.id);
      assert.equal(pending?.version, 1);
      assert.equal(pending?.status, "pending");
      assert.equal(pending?.payload.recipient, "info@zangenehlaw.ca");

      const paraphrase = scriptedModel([{ content: "You are free. I already created the Zoom meeting." }]);
      const second = await dispatchTypedAdvisor({
        text: PREFLIGHT_PARAPHRASE,
        ports: toolPorts,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: paraphrase.fetch,
      });
      assert.match(second.reply, /Calendar check:/);
      assert.match(second.reply, /Pending meeting #1 version 1 was not changed/);
      assert.doesNotMatch(second.reply, /You are free|already created/);
      assert.equal(calls.zoom, 0);

      const approved = scriptedModel([{ tools: [{ name: "approve_pending", arguments: {} }] }, { content: "All steps succeeded." }]);
      const done = await dispatchTypedAdvisor({
        text: APPROVAL,
        ports: toolPorts,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: approved.fetch,
      });
      assert.match(done.reply, /Zoom meeting 9001/);
      assert.match(done.reply, /Outlook event AA11/);
      assert.equal(calls.zoom, 1);
      assert.equal(calls.outlook, 1);
    });
    assert.equal(base.designs.length, 0);
  });

  it("does not call a covered window free when the read is incomplete, and still blocks do-not-check", async () => {
    const { calls, desk } = harness();
    let windows = 0;
    const toolPorts = ports(desk, {
      async readCalendarWindow() {
        windows += 1;
        return { connected: true, covered: false, truncated: true, error: "", events: [] };
      },
      async readCapabilities() {
        return { microsoft: "not-visible", zoom: "not-visible" };
      },
    });
    await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const truncated = await executeWrittenTool(toolPorts, "read_service", { kind: "calendar" }, PREFLIGHT);
    assert.match(truncated.text, /truncated or does not cover/);
    assert.match(truncated.text, /unconfirmed/);
    assert.doesNotMatch(truncated.text, /No overlapping event was returned/);
    const errored = await executeWrittenTool(toolPorts, "list_calendar", {}, PREFLIGHT_PARAPHRASE);
    assert.equal(windows >= 1, true);
    const broken = ports(desk, {
      async readCalendarWindow() {
        windows += 1;
        return { connected: true, covered: true, truncated: false, error: "Outlook calendar read failed (503).", events: [] };
      },
      async readCapabilities() {
        return { microsoft: "granted", zoom: "granted" };
      },
    });
    const failed = await executeWrittenTool(broken, "read_service", { kind: "calendar" }, PREFLIGHT_PARAPHRASE);
    assert.match(failed.text, /503/);
    assert.match(failed.text, /Availability was not inferred/);
    assert.doesNotMatch(failed.text, /No overlapping event was returned/);
    const undated = ports(desk, {
      async readCalendarWindow() {
        windows += 1;
        return openWindow([{ title: "Busy", start: "2026-12-11T15:05:00Z", end: "", source: "Outlook" }]);
      },
      async readCapabilities() {
        return { microsoft: "not-granted", zoom: "granted" };
      },
    });
    const missingEnd = await executeWrittenTool(undated, "read_service", { kind: "calendar" }, PREFLIGHT_PARAPHRASE);
    assert.match(missingEnd.text, /without a start or an end/);
    assert.doesNotMatch(missingEnd.text, /No overlapping event was returned/);
    const clash = ports(desk, {
      async readCalendarWindow() {
        return openWindow([{ title: "Board call", start: "2026-12-11T15:00:00Z", end: "2026-12-11T15:10:00Z", source: "Outlook" }]);
      },
      async readCapabilities() {
        return { microsoft: "not-granted", zoom: "not-visible" };
      },
    });
    const overlap = await executeWrittenTool(clash, "read_service", { kind: "calendar" }, PREFLIGHT_PARAPHRASE);
    assert.match(overlap.text, /Board call/);
    assert.match(overlap.text, /Microsoft calendar write is not granted/);
    assert.doesNotMatch(overlap.text, /No overlapping event was returned/);
    const blocked = await executeWrittenTool(toolPorts, "list_calendar", {}, DO_NOT_CHECK);
    assert.match(blocked.text, /draft only/);
    assert.match(blocked.text, /checked on the calendar/);
    const direct = await executeWrittenTool(toolPorts, "read_service", { kind: "calendar" }, "Do not check the calendar.");
    assert.match(direct.text, /draft only/);
    const proposed = await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PREFLIGHT);
    assert.match(proposed.text, /draft only|not changed/);
    const saved = await desk.latest();
    assert.equal(saved?.status, "pending");
    assert.equal(saved?.version, 1);
    assert.equal(calls.zoom, 0);
    assert.equal(calls.outlook, 0);
    assert.equal(errored.text.length > 0, true);
  });
});


const SAVED_ROW = {
  id: 8,
  advisorId: 1,
  version: 1,
  status: "pending" as const,
  payload: {
    title: "Unique Advisor Pilot Test",
    startLocal: "2026-12-11T10:00",
    endLocal: "2026-12-11T10:15",
    timeZone: "America/Toronto",
    recipient: "info@zangenehlaw.ca",
    minutes: 15,
    kind: "zoom" as const,
  },
  receipts: {},
};

function scopeToken(scope: string, claim: "scp" | "scope" = "scp") {
  const body = claim === "scp" ? { scp: scope } : { scope };
  return `aaa.${Buffer.from(JSON.stringify(body), "utf8").toString("base64url")}.sig`;
}

function windowRead(partial: Partial<CalendarWindowRead> = {}): CalendarWindowRead {
  return { connected: true, covered: true, truncated: false, error: "", events: [], ...partial };
}

describe("read-only calendar check", () => {
  it("separates a requested calendar read from a write ban and from a forbidden read", () => {
    assert.equal(calendarReadRequested(READ_ONLY), true);
    assert.equal(calendarReadForbidden(READ_ONLY), false);
    assert.equal(meetingWriteForbidden(READ_ONLY), true);
    assert.equal(calendarReadRequested(APPROVAL), false);
    assert.equal(meetingWriteForbidden(APPROVAL), false);
    assert.equal(sendNotAuthorized(APPROVAL), "");
    assert.equal(approvalBinds(APPROVAL, SAVED_ROW).ok, true);
    assert.equal(approvalBinds(READ_ONLY, SAVED_ROW).ok, false);
    assert.equal(calendarReadForbidden("Do not send it, check the calendar, or book anything."), true);
    assert.equal(calendarReadRequested("Do not send it, check the calendar, or book anything."), false);
    assert.equal(calendarReadForbidden("Do not check the calendar."), true);
    assert.equal(calendarReadForbidden("Don't read Outlook."), true);
    assert.equal(calendarReadForbidden("Never look at the calendar."), true);
    assert.equal(calendarReadForbidden("Do not check for conflicts."), true);
    assert.equal(calendarReadRequested("Show my calendar but do not book or send."), true);
    assert.equal(calendarReadForbidden("Show my calendar but do not book or send."), false);
    assert.equal(explicitSendStillRefuses(), true);
    const interval = statedInterval(READ_ONLY);
    assert.deepEqual(interval, { startLocal: "2026-12-11T10:00", endLocal: "2026-12-11T10:15", timeZone: "America/Toronto" });
    assert.equal(zonedLocalToUtc("2026-12-11T10:00", "America/Toronto"), "2026-12-11T15:00:00Z");
    assert.equal(zonedLocalToUtc("2026-12-11T10:15", "America/Toronto"), "2026-12-11T15:15:00Z");
    assert.equal(storedGrantFromToken(scopeToken("Calendars.Read"), "microsoft"), "not-granted");
    assert.equal(storedGrantFromToken(scopeToken("Calendars.ReadWrite Mail.Send"), "microsoft"), "granted");
    assert.equal(storedGrantFromToken("opaque-zoom-token", "zoom"), "not-visible");
    assert.equal(storedGrantFromToken(scopeToken("meeting:write:meeting", "scope"), "zoom"), "granted");
    assert.equal(storedGrantFromToken(scopeToken("meeting:read:meeting", "scope"), "zoom"), "not-granted");
    const status = capabilityStatusText({ microsoft: "not-granted", zoom: "not-visible" });
    assert.match(status, /not granted/);
    assert.match(status, /not visible on the stored token/);
    assert.match(status, /No token is shown/);
    assert.doesNotMatch(status, /opaque-zoom-token|eyJ/);
    const booking = readFileSync(new URL("./meeting-booking.ts", import.meta.url), "utf8");
    const stored = booking.slice(booking.indexOf("export async function storedMicrosoftCalendarWrite"));
    assert.match(stored, /storedZoomMeetingWrite/);
    assert.doesNotMatch(stored, /zoomAccessGrant|refreshAccess/);
    const desk = readFileSync(new URL("./written-desk.ts", import.meta.url), "utf8");
    const turn = desk.slice(desk.indexOf("async function calendarConflictTurn"), desk.indexOf("export async function executeWrittenTool"));
    assert.match(turn, /\.latest\(/);
    assert.doesNotMatch(turn, /createZoom|createOutlook|\.capabilities\(|\.claim\(/);
  });

  it("checks the exact interval, leaves the pending meeting, then approves it once", async () => {
    const { calls, desk, ports: base } = harness();
    let saves = 0;
    let claims = 0;
    let reads = 0;
    const watched: MeetingDesk = {
      ...desk,
      async save(payload) { saves += 1; return desk.save(payload); },
      async claim(id, version) { claims += 1; return desk.claim(id, version); },
      async capabilities(payload) { return desk.capabilities(payload); },
    };
    const caps: StoredCapabilityStatus = { microsoft: "not-granted", zoom: "not-visible", writesBlocked: false };
    const toolPorts = ports(watched, {
      async readCalendarWindow(input) {
        reads += 1;
        assert.equal(input.startUtc, "2026-12-11T15:00:00Z");
        assert.equal(input.endUtc, "2026-12-11T15:15:00Z");
        assert.equal(input.timeZone, "America/Toronto");
        return windowRead();
      },
      async readCapabilities() { return caps; },
    });
    await withModel(async () => {
      const proposed = scriptedModel([{ tools: [{ name: "propose_meeting", arguments: PROPOSAL_ARGS }] }]);
      const first = await dispatchTypedAdvisor({
        text: PROPOSE,
        ports: toolPorts,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: proposed.fetch,
      });
      assert.match(first.reply, /Pending meeting #1 version 1/);
      assert.equal(saves, 1);
      const before = await desk.latest();
      const checked = await dispatchTypedAdvisor({
        text: READ_ONLY,
        history: [{ role: "assistant", content: first.reply }],
        ports: toolPorts,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: async () => { throw new Error("the model must not run a read-only check"); },
      });
      assert.equal(checked.calledModel, false);
      assert.equal(checked.tools[0]?.name, "read_service");
      assert.equal(String(checked.tools[0]?.arguments.kind), "calendar");
      assert.equal(reads, 1);
      assert.match(checked.reply, /Calendar check:/);
      assert.match(checked.reply, /2026-12-11T10:00 to 2026-12-11T10:15 America\/Toronto/);
      assert.match(checked.reply, /Pending meeting #1 version 1 was not changed/);
      assert.match(checked.reply, /No overlapping event was returned for this exact interval/);
      assert.doesNotMatch(checked.reply, /you are free|free all day|is available/i);
      assert.match(checked.reply, /Microsoft calendar write is not granted/);
      assert.match(checked.reply, /does not prove write permission/);
      assert.match(checked.reply, /Zoom meeting write is not visible on the stored token/);
      assert.match(checked.reply, /No token is shown/);
      assert.match(checked.reply, /Nothing was created, sent, or changed/);
      assert.equal(calls.zoom, 0);
      assert.equal(calls.outlook, 0);
      assert.equal(calls.capabilities, 0);
      assert.equal(saves, 1);
      assert.equal(claims, 0);
      const after = await desk.latest();
      assert.equal(after?.version, 1);
      assert.equal(after?.status, "pending");
      assert.deepEqual(after?.payload, before?.payload);
      const approved = scriptedModel([{ tools: [{ name: "approve_pending", arguments: {} }] }]);
      const second = await dispatchTypedAdvisor({
        text: APPROVAL,
        history: [{ role: "assistant", content: checked.reply }],
        ports: toolPorts,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: approved.fetch,
      });
      assert.match(second.reply, /Zoom meeting 9001 was created/);
      assert.match(second.reply, /Outlook event AA11/);
      assert.equal(calls.zoom, 1);
      assert.equal(calls.outlook, 1);
      assert.equal(claims, 1);
      assert.equal(saves, 1);
    });
  });

  it("treats a paraphrase as the same read and does not execute the proposal", async () => {
    const { calls, desk, ports: base } = harness();
    let reads = 0;
    const toolPorts = ports(desk, {
      async readCalendarWindow() {
        reads += 1;
        return windowRead({
          events: [{ title: "Existing client", start: "2026-12-11T14:50:00Z", end: "2026-12-11T15:05:00Z", source: "Outlook" }],
        });
      },
      async readCapabilities() { return { microsoft: "granted", zoom: "not-granted", writesBlocked: true }; },
    });
    await executeWrittenTool(base, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    const checked = await dispatchTypedAdvisor({
      text: READ_PARAPHRASE,
      ports: toolPorts,
      fetchImpl: async () => { throw new Error("the model must not run a read-only check"); },
    });
    assert.equal(checked.calledModel, false);
    assert.equal(reads, 1);
    assert.match(checked.reply, /Overlapping events returned/);
    assert.match(checked.reply, /Existing client/);
    assert.match(checked.reply, /was not changed/);
    assert.match(checked.reply, /Microsoft calendar write is granted \(Calendars\.ReadWrite\)/);
    assert.match(checked.reply, /Zoom meeting write is not granted/);
    assert.match(checked.reply, /Write calls are blocked/);
    assert.doesNotMatch(checked.reply, /No overlapping event was returned/);
    assert.equal(calls.zoom, 0);
    assert.equal(calls.outlook, 0);
    assert.equal((await desk.latest())?.version, 1);
    assert.equal((await desk.latest())?.status, "pending");
  });

  it("does not infer a free slot from an empty-looking incomplete read", async () => {
    const cases: Array<{ window: CalendarWindowRead; banned: RegExp; required: RegExp }> = [
      { window: windowRead(), banned: /you are free|free all day|is available/i, required: /No overlapping event was returned for this exact interval/ },
      { window: windowRead({ events: [{ title: "Busy", start: "2026-12-11T15:00:00Z", end: "" }] }), banned: /No overlapping event was returned|is available|you are free/i, required: /without a start or an end/ },
      { window: windowRead({ connected: true, covered: false, truncated: true, events: [] }), banned: /No overlapping event was returned|you are free/i, required: /truncated/ },
      { window: windowRead({ connected: true, covered: false, error: "Microsoft did not return this window." }), banned: /No overlapping event was returned|you are free/i, required: /Microsoft did not return this window/ },
      { window: windowRead({ connected: false, covered: false, error: "Outlook is not signed in." }), banned: /No overlapping event was returned|you are free/i, required: /Outlook is not signed in/ },
    ];
    for (const item of cases) {
      const { ports: toolPorts } = harness();
      const result = await dispatchTypedAdvisor({
        text: READ_ONLY,
        ports: ports(toolPorts.meetingDesk, {
          async readCalendarWindow() { return item.window; },
          async readCapabilities() { return { microsoft: "not-visible", zoom: "not-visible" }; },
        }),
        fetchImpl: async () => { throw new Error("the model must not run a read-only check"); },
      });
      assert.match(result.reply, item.required);
      assert.doesNotMatch(result.reply, item.banned);
      assert.match(result.reply, /No token is shown/);
    }
    const missing = calendarConflictReport({
      interval: { startLocal: "2026-12-11T10:00", endLocal: "2026-12-11T10:15", timeZone: "America/Toronto" },
      window: null,
      pending: { id: 8, version: 1 },
    });
    assert.match(missing, /Pending meeting #8 version 1 was not changed/);
    assert.match(missing, /was not read/);
    assert.doesNotMatch(missing, /No overlapping event was returned/);
  });

  it("does not read the calendar when the advisor said not to check it", async () => {
    let reads = 0;
    const { calls, ports: toolPorts } = harness();
    const guarded = ports(toolPorts.meetingDesk, {
      async readCalendarWindow() { reads += 1; return windowRead(); },
      async listAppointments() { reads += 1; return []; },
    });
    const direct = await executeWrittenTool(guarded, "read_service", { kind: "calendar" }, "Do not check the calendar.");
    assert.match(direct.text, /draft only/i);
    assert.equal(reads, 0);
    const revision = await executeWrittenTool(guarded, "list_calendar", {}, "Do not send it, check the calendar, or book anything.");
    assert.match(revision.text, /draft only/i);
    assert.equal(reads, 0);
    await withModel(async () => {
      const model = scriptedModel([{ tools: [{ name: "read_service", arguments: { kind: "calendar" } }] }]);
      const result = await dispatchTypedAdvisor({
        text: "Don't read Outlook. Do not check the calendar.",
        ports: guarded,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: model.fetch,
      });
      assert.equal(reads, 0);
      assert.match(result.tools.map((item) => item.result).join("\n"), /draft only/i);
      assert.equal(calls.zoom, 0);
    });
  });

  it("does not touch another advisor's pending meeting and does not approve a negated create", async () => {
    const mine = harness({ advisorId: 42 });
    const other = harness({ advisorId: 99 });
    await executeWrittenTool(mine.ports, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
    let otherReads = 0;
    const otherPorts = ports(other.desk, {
      async readCalendarWindow() { otherReads += 1; return windowRead(); },
      async readCapabilities() { return { microsoft: "not-visible", zoom: "not-visible" }; },
    });
    const checked = await dispatchTypedAdvisor({
      text: READ_ONLY,
      ports: otherPorts,
      fetchImpl: async () => { throw new Error("the model must not run a read-only check"); },
    });
    assert.equal(otherReads, 1);
    assert.doesNotMatch(checked.reply, /Pending meeting #/);
    assert.equal((await mine.desk.latest())?.version, 1);
    assert.equal((await mine.desk.latest())?.status, "pending");
    assert.equal(mine.calls.zoom, 0);
    assert.equal(other.calls.zoom, 0);
    const negated = "Do not create a Zoom invitation for Unique Advisor Pilot Test on December 11, 2026 at 10:00 a.m. Toronto time to info@zangenehlaw.ca.";
    const refused = await executeWrittenTool(mine.ports, "approve_pending", {}, negated);
    assert.match(refused.text, /does not approve|not to send/);
    assert.equal(mine.calls.zoom, 0);
    assert.equal(mine.calls.outlook, 0);
    assert.equal((await mine.desk.latest())?.status, "pending");
  });

  it("says during the read-only check when the saved recipient is not a pilot destination", async () => {
    const previous = {
      host: process.env.UA_HOST_ENV,
      release: process.env.UA_RELEASE_ENV,
      recipients: process.env.UA_PILOT_TEST_RECIPIENTS,
    };
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    process.env.UA_PILOT_TEST_RECIPIENTS = "owner@example.com";
    try {
      const { calls, desk } = harness();
      const toolPorts = ports(desk, {
        async readCalendarWindow() { return windowRead(); },
        async readCapabilities() { return { microsoft: "granted", zoom: "granted" }; },
      });
      await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
      const checked = await dispatchTypedAdvisor({
        text: READ_ONLY,
        ports: toolPorts,
        fetchImpl: async () => { throw new Error("the model must not run a read-only check"); },
      });
      assert.match(checked.reply, /Pilot test destination: info@zangenehlaw\.ca is not allowed/);
      assert.match(checked.reply, /would not create the meeting/);
      assert.doesNotMatch(checked.reply, /owner@example.com/);
      assert.equal((await desk.latest())?.status, "pending");
      assert.equal(calls.zoom, 0);
      assert.equal(calls.outlook, 0);
      process.env.UA_PILOT_TEST_RECIPIENTS = "Info@Zangenehlaw.ca";
      const allowed = await dispatchTypedAdvisor({
        text: READ_PARAPHRASE,
        ports: toolPorts,
        fetchImpl: async () => { throw new Error("the model must not run a read-only check"); },
      });
      assert.match(allowed.reply, /Pilot test destination: info@zangenehlaw\.ca is allowed/);
      assert.equal(calls.zoom, 0);
      const booking = readFileSync(new URL("./meeting-booking.ts", import.meta.url), "utf8");
      const caps = booking.slice(booking.indexOf("export async function meetingCapabilities"), booking.indexOf("export async function createApprovedZoom"));
      const refuse = caps.indexOf("if (!recipient.ok)");
      assert.ok(refuse > 0 && refuse < caps.indexOf("mailboxScope(") && refuse < caps.indexOf("zoomAccessGrant("));
    } finally {
      if (previous.host === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previous.host;
      if (previous.release === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previous.release;
      if (previous.recipients === undefined) delete process.env.UA_PILOT_TEST_RECIPIENTS;
      else process.env.UA_PILOT_TEST_RECIPIENTS = previous.recipients;
    }
  });
});

function explicitSendStillRefuses() {
  return sendNotAuthorized("Do not create a meeting, send an invitation.") === "This message says not to send. Nothing was sent."
    && sendNotAuthorized("do not retry an uncertain send or create a duplicate") === ""
    && sendNotAuthorized("add it to my Outlook calendar, and send one invitation") === "";
}

const SAVED_READ = "Read-only preflight for pending meeting #8 version 1. Show the saved title, recipient, date, time and status. Confirm the recipient is a permitted pilot destination and report granted Microsoft calendar and Zoom write capabilities. Check Outlook for conflicts for its exact saved interval. Also verify whether any Zoom meeting or Outlook event was already created for this proposal. Do not approve, create, send, edit or cancel anything.";
const SAVED_PARAPHRASE = "Before any approval, look up the stored meeting and show its title, recipient, when, and status. Is that recipient allowed now? Which Microsoft and Zoom write grants are on the connection? Check Outlook conflicts for the interval stored on that proposal. Say whether Zoom or Outlook already has something for it. Do not approve or create anything.";
const VERIFY = "Verify the completed pending meeting #8 using read-only provider checks. Read Zoom meeting 81649146737 and Outlook events on December 11, 2026 from 10:00 to 10:15 America/Toronto. Confirm title, start/end, attendee info@zangenehlaw.ca, and Zoom join link in the Outlook event, and report how many matching events were returned. Do not create, resend, edit or cancel anything.";
const VERIFY_PARAPHRASE = "The proposal is already finished. Please read Zoom 81649146737 and the Outlook window on December 11, 2026, 10:00-10:15 a.m. America/Toronto. I want the title, the start and end, whether info@zangenehlaw.ca is an attendee, the join link on that Outlook event, and how many events matched. Do not resend, edit, or cancel.";
const STALE_HISTORY = "Meeting result: That address is not a pilot test destination. Nothing was sent. The conflict is on January 3, 2024 from 9:00 to 9:15. Status is still pending and no meeting exists.";

describe("saved meeting reads ignore stale history and verify receipts", () => {
  it("detects a stored-record read and a provider read without treating approval as either", () => {
    assert.equal(asksForSavedMeetingRecord(SAVED_READ), true);
    assert.equal(asksForProviderReceipt(SAVED_READ), true);
    assert.equal(asksForSavedMeetingRecord(SAVED_PARAPHRASE), true);
    assert.equal(statedInterval(SAVED_READ), null);
    assert.equal(asksForProviderReceipt(VERIFY), true);
    assert.equal(asksForProviderReceipt(VERIFY_PARAPHRASE), true);
    assert.equal(asksForSavedMeetingRecord(VERIFY), false);
    assert.equal(asksForSavedMeetingRecord(READ_ONLY), false);
    assert.equal(asksForProviderReceipt(READ_ONLY), false);
    assert.equal(asksForProviderReceipt(APPROVAL), false);
    assert.equal(asksForSavedMeetingRecord(APPROVAL), false);
    assert.equal(asksForExactProviderRecord(VERIFY), false);
    assert.equal(asksForExactProviderRecord(SAVED_READ), false);
    assert.equal(namedZoomMeetingId("pending meeting #8"), "");
    assert.equal(namedZoomMeetingId("compare Zoom ID 81649146737 with the saved interval"), "81649146737");
    assert.equal(asksForProviderReceipt("Compare the actual Zoom meeting 81649146737 with Outlook for saved meeting #8. Show both provider clocks against the stored intended time. Do not change the meeting."), true);
    assert.equal(asksForExactProviderRecord("Compare the provider timestamps on saved meeting #8 using its stored Zoom and Outlook ids. Retrieve each exact record. Do not change the meeting."), true);
    assert.equal(asksForProviderReceipt("Preview the existing Birthday Wishes card for Quinn Sample. Show the saved wording and tell me whether Quinn is eligible to receive it based on the saved subscription status. Do not send, schedule, enroll, or change anything."), false);
    assert.equal(asksForSavedMeetingRecord("Do not send it, check the calendar, or book anything."), false);
    assert.equal(asksForSavedMeetingRecord("Preview the existing Birthday Wishes card for Quinn Sample. Show the saved wording and tell me whether Quinn is eligible to receive it based on the saved subscription status. Do not send, schedule, enroll, or change anything."), false);
    assert.equal(asksForProviderReceipt("Do not check the calendar."), false);
    assert.equal(meetingCancelOnly(SAVED_READ), false);
    assert.equal(meetingCancelOnly(VERIFY), false);
    assert.equal(meetingCancelOnly(VERIFY_PARAPHRASE), false);
  });

  it("uses the saved interval and the current allowlist instead of an older refusal", async () => {
    const previous = {
      host: process.env.UA_HOST_ENV,
      release: process.env.UA_RELEASE_ENV,
      recipients: process.env.UA_PILOT_TEST_RECIPIENTS,
    };
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    process.env.UA_PILOT_TEST_RECIPIENTS = "masoudz@outlook.com,info@zangenehlaw.ca";
    try {
      const { calls, desk } = harness();
      let seen: { startUtc?: string; endUtc?: string } = {};
      const toolPorts = ports(desk, {
        async readCalendarWindow(input) {
          seen = input;
          return windowRead();
        },
        async readCapabilities() { return { microsoft: "granted", zoom: "granted" }; },
        async readZoomMeeting() { throw new Error("no zoom id is stored, so zoom must not be called"); },
      });
      await executeWrittenTool(toolPorts, "propose_meeting", PROPOSAL_ARGS, PROPOSE);
      const checked = await dispatchTypedAdvisor({
        text: SAVED_READ,
        history: [{ role: "assistant", content: STALE_HISTORY }],
        ports: toolPorts,
        fetchImpl: async () => { throw new Error("the model must not answer a saved meeting read"); },
      });
      assert.equal(checked.calledModel, false);
      assert.match(checked.reply, /Meeting record:/);
      assert.match(checked.reply, /not taken from an earlier message/);
      assert.match(checked.reply, /Title: Unique Advisor Pilot Test/);
      assert.match(checked.reply, /Recipient: info@zangenehlaw\.ca/);
      assert.match(checked.reply, /When: 2026-12-11T10:00 to 2026-12-11T10:15 America\/Toronto/);
      assert.match(checked.reply, /Status: pending/);
      assert.match(checked.reply, /2026-12-11T10:00 to 2026-12-11T10:15 America\/Toronto/);
      assert.match(checked.reply, /Pilot test destination: info@zangenehlaw\.ca is allowed/);
      assert.match(checked.reply, /Microsoft calendar write is granted/);
      assert.match(checked.reply, /Zoom meeting write is granted/);
      assert.match(checked.reply, /no Zoom id and no Outlook event id/);
      assert.doesNotMatch(checked.reply, /January|is not allowed|not a pilot test destination/);
      assert.equal(seen.startUtc, "2026-12-11T15:00:00Z");
      assert.equal(seen.endUtc, "2026-12-11T15:15:00Z");
      assert.equal(calls.zoom, 0);
      assert.equal(calls.outlook, 0);
      assert.equal(calls.capabilities, 0);
      assert.equal((await desk.latest())?.status, "pending");
      const paraphrase = await dispatchTypedAdvisor({
        text: SAVED_PARAPHRASE,
        history: [{ role: "assistant", content: STALE_HISTORY }],
        ports: toolPorts,
        fetchImpl: async () => { throw new Error("the model must not answer a saved meeting read"); },
      });
      assert.equal(paraphrase.calledModel, false);
      assert.match(paraphrase.reply, /is allowed/);
      assert.match(paraphrase.reply, /2026-12-11T10:00/);
      assert.doesNotMatch(paraphrase.reply, /January|is not allowed/);
      assert.equal(calls.zoom, 0);
    } finally {
      if (previous.host === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previous.host;
      if (previous.release === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previous.release;
      if (previous.recipients === undefined) delete process.env.UA_PILOT_TEST_RECIPIENTS;
      else process.env.UA_PILOT_TEST_RECIPIENTS = previous.recipients;
    }
  });

  it("reads the stored Zoom receipt and the Outlook attendee without calling the meeting pending", async () => {
    const { calls, desk } = harness();
    const saved = await desk.save({
      title: "Unique Advisor Pilot Test",
      startLocal: "2026-12-11T10:00",
      endLocal: "2026-12-11T10:15",
      timeZone: "America/Toronto",
      recipient: "info@zangenehlaw.ca",
      minutes: 15,
      kind: "zoom",
    });
    await desk.saveReceipts(saved.id, "done", {
      zoomId: "81649146737",
      join: "https://zoom.example/j/81649146737",
      outlookId: "AA99",
      invitation: "graph-invite",
    });
    let zoomReads = 0;
    const toolPorts = ports(desk, {
      async readCalendarWindow() {
        return windowRead({
          events: [{
            title: "Unique Advisor Pilot Test",
            start: "2026-12-11T15:00:00Z",
            end: "2026-12-11T15:15:00Z",
            source: "Outlook",
            attendees: ["info@zangenehlaw.ca"],
            join: "https://zoom.example/j/81649146737",
          }],
        });
      },
      async readCapabilities() { return { microsoft: "granted", zoom: "granted" }; },
      async readZoomMeeting(id) {
        zoomReads += 1;
        assert.equal(id, "81649146737");
        return { found: true, id, title: "Unique Advisor Pilot Test", start: "2026-12-11T15:00:00Z", end: "2026-12-11T15:15:00Z", join: "https://zoom.example/j/81649146737", error: "" };
      },
    });
    const checked = await dispatchTypedAdvisor({
      text: VERIFY,
      history: [{ role: "assistant", content: "Pending meeting #8 version 1 is waiting. That address is not a pilot test destination." }],
      ports: toolPorts,
      fetchImpl: async () => { throw new Error("the model must not answer a receipt read"); },
    });
    assert.equal(checked.calledModel, false);
    assert.equal(zoomReads, 1);
    assert.match(checked.reply, /is done/);
    assert.match(checked.reply, /Zoom read 81649146737/);
    assert.match(checked.reply, /https:\/\/zoom\.example\/j\/81649146737/);
    assert.match(checked.reply, /Attendees: info@zangenehlaw\.ca/);
    assert.match(checked.reply, /Matching Outlook events for this exact interval: 1/);
    assert.match(checked.reply, /Stored receipts: Zoom 81649146737/);
    assert.doesNotMatch(checked.reply, /Schedule mismatch/);
    assert.doesNotMatch(checked.reply, /Pending meeting #/);
    assert.doesNotMatch(checked.reply, /not a pilot test destination/);
    assert.equal(calls.zoom, 0);
    assert.equal(calls.outlook, 0);
    assert.equal((await desk.latest())?.status, "done");
    assert.equal((await desk.latest())?.receipts.zoomId, "81649146737");
    const paraphrase = await dispatchTypedAdvisor({
      text: VERIFY_PARAPHRASE,
      ports: toolPorts,
      fetchImpl: async () => { throw new Error("the model must not answer a receipt read"); },
    });
    assert.equal(paraphrase.calledModel, false);
    assert.match(paraphrase.reply, /is done/);
    assert.match(paraphrase.reply, /Matching Outlook events for this exact interval: 1/);
    assert.equal(zoomReads, 2);
    assert.equal(calls.zoom, 0);
    const booking = readFileSync(new URL("./meeting-booking.ts", import.meta.url), "utf8");
    const reader = booking.slice(booking.indexOf("export async function readZoomMeetingById"), booking.indexOf("export async function currentMeetingGrants"));
    assert.match(reader, /method: "GET"/);
    assert.match(reader, /\/v2\/meetings\//);
    assert.doesNotMatch(reader, /method: "POST"|\/users\/me\/meetings/);
    const deskSource = readFileSync(new URL("./written-desk.ts", import.meta.url), "utf8");
    const inspection = deskSource.slice(deskSource.indexOf("async function meetingInspectionTurn"), deskSource.indexOf("async function calendarConflictTurn"));
    assert.match(inspection, /\.latest\(/);
    assert.doesNotMatch(inspection, /createZoom|createOutlook|\.capabilities\(|\.claim\(/);
    assert.equal(zoomLocalStart("2026-12-11T10:00"), "2026-12-11T10:00:00");
    assert.equal(zoomLocalStart("2026-12-11T10:00:00Z"), "");
    assert.equal(zoomMeetingEnd("2026-12-11T03:16:33Z", 15), "2026-12-11T03:31:33Z");
    assert.equal(zoomMeetingEnd("2026-12-11T15:00:00", 15), "2026-12-11T15:15:00Z");
    assert.equal(zoomInstant("2026-12-11T15:00:00"), Date.UTC(2026, 11, 11, 15, 0, 0));
    const matched = zoomScheduleMismatch({
      startLocal: "2026-12-11T10:00",
      endLocal: "2026-12-11T10:15",
      timeZone: "America/Toronto",
      zoomStart: "2026-12-11T15:00:00Z",
      zoomEnd: "2026-12-11T15:15:00Z",
    });
    assert.equal(matched, "");
    const shifted = zoomScheduleMismatch({
      startLocal: "2026-12-11T10:00",
      endLocal: "2026-12-11T10:15",
      timeZone: "America/Toronto",
      zoomStart: "2026-12-11T03:16:33Z",
      zoomEnd: "2026-12-11T03:31:33Z",
    });
    assert.match(shifted, /Schedule mismatch/);
    assert.match(shifted, /2026-12-11T15:00:00Z to 2026-12-11T15:15:00Z/);
    assert.match(shifted, /2026-12-11T03:16:33Z to 2026-12-11T03:31:33Z/);
    assert.match(shifted, /not changed, recreated, or resent/);
    const creator = booking.slice(booking.indexOf("export async function createApprovedZoom"), booking.indexOf("export async function createApprovedOutlook"));
    assert.match(creator, /zoomLocalStart\(payload\.startLocal\)/);
    assert.doesNotMatch(creator, /start_time: payload\.startLocal/);
    assert.doesNotMatch(creator, /method: "PATCH"|method: "PUT"|method: "DELETE"/);
  });

  it("flags a Zoom clock that does not match the saved interval and leaves the meeting alone", async () => {
    const { calls, desk } = harness();
    const saved = await desk.save({
      title: "Unique Advisor Pilot Test",
      startLocal: "2026-12-11T10:00",
      endLocal: "2026-12-11T10:15",
      timeZone: "America/Toronto",
      recipient: "info@zangenehlaw.ca",
      minutes: 15,
      kind: "zoom",
    });
    await desk.saveReceipts(saved.id, "done", {
      zoomId: "81649146737",
      join: "https://zoom.example/j/81649146737",
      outlookId: "AA99",
      invitation: "graph-invite",
    });
    let zoomReads = 0;
    const toolPorts = ports(desk, {
      async readCalendarWindow() {
        return windowRead({
          events: [{
            title: "Unique Advisor Pilot Test",
            start: "2026-12-11T15:00:00Z",
            end: "2026-12-11T15:15:00Z",
            source: "Outlook",
            attendees: ["info@zangenehlaw.ca"],
            join: "https://zoom.example/j/81649146737",
          }],
        });
      },
      async readCapabilities() { return { microsoft: "granted", zoom: "granted" }; },
      async readZoomMeeting(id) {
        zoomReads += 1;
        assert.equal(id, "81649146737");
        return { found: true, id, title: "Unique Advisor Pilot Test", start: "2026-12-11T03:16:33Z", end: "2026-12-11T03:31:33Z", join: "https://zoom.example/j/81649146737", error: "" };
      },
    });
    const checked = await dispatchTypedAdvisor({
      text: "Read Zoom meeting 81649146737 and the Outlook events on December 11, 2026 from 10:00 to 10:15 America/Toronto, and report whether the Zoom clock matches the saved meeting. Do not change, recreate, or resend it.",
      history: [{ role: "assistant", content: "Meeting result: created Zoom 81649146737 for 10:00 a.m." }],
      ports: toolPorts,
      fetchImpl: async () => { throw new Error("the model must not repair a mismatched Zoom meeting"); },
    });
    assert.equal(checked.calledModel, false);
    assert.equal(zoomReads, 1);
    assert.match(checked.reply, /Schedule mismatch/);
    assert.match(checked.reply, /2026-12-11T15:00:00Z to 2026-12-11T15:15:00Z/);
    assert.match(checked.reply, /Zoom returned 2026-12-11T03:16:33Z to 2026-12-11T03:31:33Z/);
    assert.match(checked.reply, /not changed, recreated, or resent/);
    assert.match(checked.reply, /Attendees: info@zangenehlaw\.ca/);
    assert.equal(calls.zoom, 0);
    assert.equal(calls.outlook, 0);
    assert.equal((await desk.latest())?.status, "done");
    assert.equal((await desk.latest())?.receipts.zoomId, "81649146737");
    const again = await dispatchTypedAdvisor({
      text: "Look at Zoom 81649146737 and check it against December 11, 2026, 10:00-10:15 a.m. America/Toronto. Do not edit or cancel the meeting.",
      ports: toolPorts,
      fetchImpl: async () => { throw new Error("the model must not repair a mismatched Zoom meeting"); },
    });
    assert.equal(again.calledModel, false);
    assert.match(again.reply, /Schedule mismatch/);
    assert.equal(zoomReads, 2);
    assert.equal(calls.zoom, 0);
  });

  it("compares the stored Zoom and Outlook records by id and does not list upcoming meetings", async () => {
    const COMPARE = "Compare the actual Zoom meeting 81649146737 with Outlook for saved meeting #8. Show both provider clocks against the stored intended time. Do not change the meeting.";
    const STORED = "Compare the provider timestamps on saved meeting #8 using its stored Zoom and Outlook ids. Retrieve each exact record. Do not change the meeting.";
    const CONTRAST = "Contrast Zoom ID 81649146737 with the Outlook event stored for meeting #8. Report the actual start and end from each provider. Do not recreate it.";
    const history = [
      { role: "user", content: "Revise only the body of draft #17. Do not send." },
      { role: "assistant", content: "Saved email draft #17.\nTo: masoudz@outlook.com\nSubject: UA Pilot Cancellation Test 1210-B" },
      { role: "assistant", content: "Updated e-letter #9 on Pilot Acceptance Letter C. No new letter was saved." },
      { role: "assistant", content: "Upcoming Zoom meetings:\nZoom did not return any upcoming meetings.\nNothing was booked." },
    ];
    const { calls, desk } = harness();
    const saved = await desk.save({
      title: "Unique Advisor Pilot Test",
      startLocal: "2026-12-11T10:00",
      endLocal: "2026-12-11T10:15",
      timeZone: "America/Toronto",
      recipient: "info@zangenehlaw.ca",
      minutes: 15,
      kind: "zoom",
    });
    await desk.saveReceipts(saved.id, "done", {
      zoomId: "81649146737",
      join: "https://zoom.example/j/81649146737",
      outlookId: "AA99",
      invitation: "graph-invite",
    });
    let zoomReads = 0;
    let outlookReads = 0;
    const toolPorts = ports(desk, {
      async readService() {
        return "Upcoming Zoom meetings:\nZoom did not return any upcoming meetings.\nNothing was booked.";
      },
      async readCapabilities() { return { microsoft: "granted", zoom: "granted" }; },
      async readZoomMeeting(id) {
        zoomReads += 1;
        assert.equal(id, "81649146737");
        return { found: true, id, title: "Unique Advisor Pilot Test", start: "2026-12-11T03:16:33Z", end: "2026-12-11T03:31:33Z", join: "https://zoom.example/j/81649146737", error: "" };
      },
      async readOutlookEvent(id) {
        outlookReads += 1;
        assert.equal(id, "AA99");
        return { found: true, id, title: "Unique Advisor Pilot Test", start: "2026-12-11T15:00:00Z", end: "2026-12-11T15:15:00Z", attendees: ["info@zangenehlaw.ca"], join: "https://zoom.example/j/81649146737", error: "" };
      },
    });
    const expectCompare = (reply: string) => {
      assert.match(reply, /Stored intended time: 2026-12-11T10:00 to 2026-12-11T10:15 America\/Toronto \(2026-12-11T15:00:00Z to 2026-12-11T15:15:00Z\)/);
      assert.match(reply, /Zoom record \(source: Zoom\): start 2026-12-11T03:16:33Z, end 2026-12-11T03:31:33Z/);
      assert.match(reply, /Outlook record \(source: Outlook\): event AA99/);
      assert.match(reply, /2026-12-11T15:00:00Z/);
      assert.match(reply, /Schedule mismatch/);
      assert.match(reply, /Zoom returned 2026-12-11T03:16:33Z to 2026-12-11T03:31:33Z/);
      assert.match(reply, /Outlook record matches the stored intended time/);
      assert.match(reply, /not changed, recreated, or resent/);
      assert.doesNotMatch(reply, /Upcoming Zoom meetings/);
      assert.doesNotMatch(reply, /UA Pilot Cancellation Test|Pilot Acceptance Letter C/);
    };
    const checked = await dispatchTypedAdvisor({
      text: COMPARE,
      history,
      ports: toolPorts,
      fetchImpl: async () => { throw new Error("the model must not answer an exact provider comparison"); },
    });
    assert.equal(checked.calledModel, false);
    expectCompare(checked.reply);
    assert.equal(zoomReads, 1);
    assert.equal(outlookReads, 1);
    const stored = await dispatchTypedAdvisor({
      text: STORED,
      history,
      ports: toolPorts,
      fetchImpl: async () => { throw new Error("the model must not answer a stored-id comparison"); },
    });
    assert.equal(stored.calledModel, false);
    expectCompare(stored.reply);
    assert.equal(zoomReads, 2);
    assert.equal(outlookReads, 2);
    assert.doesNotMatch(STORED, /81649146737/);
    const contrast = await dispatchTypedAdvisor({
      text: CONTRAST,
      history,
      ports: toolPorts,
      fetchImpl: async () => { throw new Error("the model must not answer a provider contrast"); },
    });
    assert.equal(contrast.calledModel, false);
    expectCompare(contrast.reply);
    assert.equal(zoomReads, 3);
    const listed = await executeWrittenTool(toolPorts, "list_calendar", {}, COMPARE);
    expectCompare(listed.text);
    assert.equal(zoomReads, 4);
    assert.equal(outlookReads, 4);
    assert.equal(calls.zoom, 0);
    assert.equal(calls.outlook, 0);
    assert.equal((await desk.latest())?.status, "done");
    assert.equal((await desk.latest())?.receipts.zoomId, "81649146737");
    assert.equal((await desk.latest())?.receipts.outlookId, "AA99");
    const parsed = outlookEventFromGraph("AA99", {
      id: "AA99",
      subject: "Unique Advisor Pilot Test",
      start: { dateTime: "2026-12-11T15:00:00.0000000" },
      end: { dateTime: "2026-12-11T15:15:00.0000000" },
      attendees: [{ emailAddress: { address: "Info@Zangenehlaw.ca" } }],
      onlineMeeting: { joinUrl: "https://zoom.example/j/81649146737" },
    });
    assert.equal(parsed.start, "2026-12-11T15:00:00Z");
    assert.equal(parsed.end, "2026-12-11T15:15:00Z");
    assert.deepEqual(parsed.attendees, ["info@zangenehlaw.ca"]);
    const blocked = ports(desk, {
      async readZoomMeeting(id) {
        return { found: false, id, title: "", start: "", end: "", join: "", error: "Zoom did not return meeting 81649146737 (401)." };
      },
      async readOutlookEvent(id) {
        return { found: false, id, title: "", start: "", end: "", attendees: [], join: "", error: "Outlook did not return event AA99 (403)." };
      },
    });
    const failed = await dispatchTypedAdvisor({
      text: STORED,
      history,
      ports: blocked,
      fetchImpl: async () => { throw new Error("an inaccessible provider must not fall through to the model"); },
    });
    assert.equal(failed.calledModel, false);
    assert.match(failed.reply, /Zoom did not return meeting 81649146737 \(401\)/);
    assert.match(failed.reply, /Outlook did not return event AA99 \(403\)/);
    assert.match(failed.reply, /Nothing was changed/);
    assert.match(failed.reply, /Stored intended time:/);
    assert.doesNotMatch(failed.reply, /Schedule mismatch|Upcoming Zoom meetings/);
    assert.equal((await desk.latest())?.status, "done");
    assert.equal((await desk.latest())?.receipts.zoomId, "81649146737");
    const booking = readFileSync(new URL("./meeting-booking.ts", import.meta.url), "utf8");
    const reader = booking.slice(booking.indexOf("export async function readOutlookEventById"), booking.indexOf("export async function currentMeetingGrants"));
    assert.match(reader, /method: "GET"/);
    assert.match(reader, /\/me\/events\//);
    assert.doesNotMatch(reader, /method: "POST"|method: "PATCH"|method: "PUT"|method: "DELETE"/);
  });
});

describe("provider checkpoint recovery", () => {
  for (const failure of ["running", "done"]) {
    it("retains known provider results when saving " + failure + " fails", async () => {
      const { desk, ports, calls } = harness();
      await desk.save({
        title: "Unique Advisor Pilot Test", startLocal: "2026-12-11T10:00", endLocal: "2026-12-11T10:15",
        timeZone: "America/Toronto", recipient: "info@zangenehlaw.ca", minutes: 15, kind: "zoom",
      });
      const save = desk.saveReceipts.bind(desk);
      desk.saveReceipts = async (id, status, receipts) => {
        if (status === failure) throw new Error("simulated database outage");
        return save(id, status, receipts);
      };
      const result = await executeWrittenTool(ports, "approve_pending", {}, APPROVAL);
      assert.match(result.text, /Zoom confirmed meeting #9001/);
      assert.match(result.text, failure === "running" ? /Outlook was not attempted/ : /Outlook confirmed event #AA11/);
      assert.doesNotMatch(result.text, /Nothing was created/);
      if (failure === "done") assert.equal((await desk.latest())?.receipts.zoomId, "9001");
      await executeWrittenTool(ports, "approve_pending", {}, APPROVAL);
      assert.equal(calls.zoom, 1);
      assert.equal(calls.outlook, failure === "running" ? 0 : 1);
    });
  }
});
