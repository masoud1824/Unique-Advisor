import { zoomAccessGrant } from "../advisor-links.ts";
import { outboundBlocked } from "../outbound-guard.ts";
import { previewWritesBlocked } from "../preview-readonly.ts";
import { pilotRecipientAllowed } from "../pilot-env.ts";
import { accessTokenForAdvisor } from "../microsoft-mail.ts";
import {
  calendarWriteGranted,
  graphCalendarEvent,
  scopesFromMicrosoftAccessToken,
  zoomMeetingWriteGranted,
  type MeetingCapabilities,
  type MeetingPayload,
  type OutlookCreateResult,
  type ZoomCreateResult,
} from "./meeting-approval.ts";

function providerWritesBlocked() {
  return outboundBlocked() || previewWritesBlocked();
}

async function mailboxScope(advisorId: number) {
  try {
    const token = await accessTokenForAdvisor(advisorId);
    return { token, scope: scopesFromMicrosoftAccessToken(token) };
  } catch {
    return { token: "", scope: "" };
  }
}

/** Scope check only. A calendar or Zoom read is not treated as write permission. */
export async function meetingCapabilities(advisorId: number, payload: MeetingPayload): Promise<MeetingCapabilities> {
  const writesBlocked = providerWritesBlocked();
  const recipient = pilotRecipientAllowed(payload.recipient);
  if (writesBlocked) {
    return {
      writesBlocked: true,
      recipientAllowed: recipient.ok,
      recipientReason: recipient.ok ? "" : recipient.error,
      calendarWrite: false,
      zoomWrite: false,
      calendarScope: "",
      zoomScope: "",
    };
  }
  const mail = await mailboxScope(advisorId);
  const zoom = await zoomAccessGrant(advisorId);
  return {
    writesBlocked: false,
    recipientAllowed: recipient.ok,
    recipientReason: recipient.ok ? "" : recipient.error,
    calendarWrite: calendarWriteGranted(mail.scope),
    zoomWrite: zoomMeetingWriteGranted(zoom?.scope || ""),
    calendarScope: mail.scope,
    zoomScope: zoom?.scope || "",
  };
}

export async function createApprovedZoom(advisorId: number, payload: MeetingPayload): Promise<ZoomCreateResult> {
  if (providerWritesBlocked()) return { ok: false, error: "Outbound provider calls are blocked." };
  const zoom = await zoomAccessGrant(advisorId);
  if (!zoom || !zoomMeetingWriteGranted(zoom.scope)) {
    return { ok: false, error: "Zoom meeting write permission is not granted." };
  }
  try {
    const response = await fetch("https://api.zoom.us/v2/users/me/meetings", {
      method: "POST",
      headers: { Authorization: `Bearer ${zoom.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        topic: payload.title,
        type: 2,
        start_time: payload.startLocal,
        duration: payload.minutes,
        timezone: payload.timeZone,
      }),
    });
    const text = await response.text();
    if (response.status >= 500 || response.status === 408 || response.status === 429) {
      return { ok: "uncertain", error: `Zoom did not confirm the meeting (${response.status}). It was not retried.` };
    }
    if (!response.ok) return { ok: false, error: `Zoom refused the meeting (${response.status}).` };
    let json: { id?: number | string; join_url?: string } = {};
    try {
      json = JSON.parse(text) as { id?: number | string; join_url?: string };
    } catch {
      return { ok: "uncertain", error: "Zoom's reply could not be read. It was not retried." };
    }
    const zoomId = String(json.id || "");
    const join = String(json.join_url || "");
    if (!zoomId || !join) return { ok: "uncertain", zoomId, join, error: "Zoom did not return an id and a join link. It was not retried." };
    return { ok: true, zoomId, join };
  } catch {
    return { ok: "uncertain", error: "Zoom did not confirm the meeting. It was not retried." };
  }
}

export async function createApprovedOutlook(advisorId: number, payload: MeetingPayload, zoom: { zoomId: string; join: string }): Promise<OutlookCreateResult> {
  if (providerWritesBlocked()) return { ok: false, error: "Outbound provider calls are blocked." };
  const allowed = pilotRecipientAllowed(payload.recipient);
  if (!allowed.ok) return { ok: false, error: allowed.error };
  const mail = await mailboxScope(advisorId);
  if (!mail.token || !calendarWriteGranted(mail.scope)) {
    return { ok: false, error: "Calendar write permission is not on the Microsoft token. A calendar read is not enough." };
  }
  try {
    const response = await fetch("https://graph.microsoft.com/v1.0/me/events", {
      method: "POST",
      headers: { Authorization: `Bearer ${mail.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(graphCalendarEvent(payload, zoom.join)),
    });
    const text = await response.text();
    if (response.status >= 500 || response.status === 408 || response.status === 429) {
      return { ok: "uncertain", error: `Outlook did not confirm the event (${response.status}). It was not retried. No separate email was sent.` };
    }
    if (!response.ok) return { ok: false, error: `Outlook did not add the event (${response.status}). No separate email was sent.` };
    let json: { id?: string } = {};
    try {
      json = JSON.parse(text) as { id?: string };
    } catch {
      return { ok: "uncertain", error: "Outlook's reply could not be read. It was not retried. No separate email was sent." };
    }
    const outlookId = String(json.id || "");
    if (!outlookId) return { ok: "uncertain", error: "Outlook did not return an event id. It was not retried. No separate email was sent." };
    return { ok: true, outlookId, invitation: "graph-invite" };
  } catch {
    return { ok: "uncertain", error: "Outlook did not confirm the event. It was not retried. No separate email was sent." };
  }
}
