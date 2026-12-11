import { zoomAccessGrant } from "../advisor-links.ts";
import { getSql } from "../db.ts";
import { outboundBlocked } from "../outbound-guard.ts";
import { previewWritesBlocked } from "../preview-readonly.ts";
import { pilotRecipientAllowed } from "../pilot-env.ts";
import { accessTokenForAdvisor, openSecret } from "../microsoft-mail.ts";
import {
  calendarWriteGranted,
  graphCalendarEvent,
  scopesFromMicrosoftAccessToken,
  storedGrantFromToken,
  zoomMeetingWriteGranted,
  zoomLocalStart,
  zoomMeetingEnd,
  type MeetingCapabilities,
  type MeetingPayload,
  type OutlookCreateResult,
  type OutlookEventRead,
  type StoredGrant,
  type StoredCapabilityStatus,
  type ZoomCreateResult,
  type ZoomMeetingRead,
  outlookEventFromGraph,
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
  if (!recipient.ok) {
    return {
      writesBlocked,
      recipientAllowed: false,
      recipientReason: recipient.error,
      calendarWrite: false,
      zoomWrite: false,
      calendarScope: "",
      zoomScope: "",
    };
  }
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
    const startTime = zoomLocalStart(payload.startLocal);
    if (!startTime) return { ok: false, error: "The Zoom start time was not a local clock. Nothing was created." };
    const response = await fetch("https://api.zoom.us/v2/users/me/meetings", {
      method: "POST",
      headers: { Authorization: `Bearer ${zoom.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        topic: payload.title,
        type: 2,
        start_time: startTime,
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

/** Read one Zoom meeting. It does not create, change, or retry. The token is not returned. */
export async function readZoomMeetingById(advisorId: number, meetingId: string): Promise<ZoomMeetingRead> {
  const id = String(meetingId || "").replace(/\D/g, "");
  const empty = (error: string): ZoomMeetingRead => ({ found: false, id, title: "", start: "", end: "", join: "", error });
  if (!/^\d{6,}$/.test(id)) return empty("No Zoom meeting id was given.");
  let token = "";
  try {
    token = (await zoomAccessGrant(advisorId))?.token || "";
  } catch {
    token = "";
  }
  if (!token) return empty("Zoom is not connected. The meeting was not read.");
  try {
    const response = await fetch(`https://api.zoom.us/v2/meetings/${id}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return empty(`Zoom did not return meeting ${id} (${response.status}).`);
    const json = await response.json() as { id?: unknown; topic?: string; start_time?: string; duration?: number; join_url?: string };
    const startRaw = String(json.start_time || "");
    const minutes = Number(json.duration || 0);
    const end = zoomMeetingEnd(startRaw, minutes);
    return { found: true, id: String(json.id || id), title: String(json.topic || ""), start: startRaw, end, join: String(json.join_url || ""), error: "" };
  } catch {
    return empty("Zoom could not be read. The meeting was not changed.");
  }
}

/** Read one Outlook event by its stored id. GET only. It does not create, change, or retry. */
export async function readOutlookEventById(advisorId: number, eventId: string): Promise<OutlookEventRead> {
  const id = String(eventId || "").trim();
  const empty = (error: string): OutlookEventRead => ({ found: false, id, title: "", start: "", end: "", attendees: [], join: "", error });
  if (!id || id.length > 512 || /[\s"'\\]/.test(id)) return empty("No Outlook event id was given.");
  let token = "";
  try {
    token = await accessTokenForAdvisor(advisorId);
  } catch {
    token = "";
  }
  if (!token) return empty("Outlook is not connected. The event was not read.");
  try {
    const response = await fetch(`https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(id)}?$select=id,subject,start,end,location,onlineMeeting,attendees`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
    });
    if (!response.ok) return empty(`Outlook did not return event ${id} (${response.status}).`);
    const json = await response.json() as {
      id?: unknown;
      subject?: string;
      start?: { dateTime?: string };
      end?: { dateTime?: string };
      location?: { displayName?: string };
      onlineMeeting?: { joinUrl?: string };
      attendees?: Array<{ emailAddress?: { address?: string } }>;
    };
    return outlookEventFromGraph(id, json);
  } catch {
    return empty("Outlook could not be read. The event was not changed.");
  }
}

/** Stored grant when the token already shows it. Otherwise one refresh, and the token is dropped. */
export async function currentMeetingGrants(advisorId: number): Promise<StoredCapabilityStatus> {
  const writesBlocked = providerWritesBlocked();
  let microsoft: StoredGrant = "not-visible";
  let zoom: StoredGrant = "not-visible";
  try { microsoft = await storedMicrosoftCalendarWrite(advisorId); } catch { microsoft = "not-visible"; }
  try { zoom = await storedZoomMeetingWrite(advisorId); } catch { zoom = "not-visible"; }
  if (!writesBlocked && microsoft === "not-visible") {
    try {
      microsoft = storedGrantFromToken(await accessTokenForAdvisor(advisorId), "microsoft");
    } catch {
      microsoft = "not-visible";
    }
  }
  if (!writesBlocked && zoom === "not-visible") {
    try {
      const grant = await zoomAccessGrant(advisorId);
      if (grant?.scope) zoom = zoomMeetingWriteGranted(grant.scope) ? "granted" : "not-granted";
    } catch {
      zoom = "not-visible";
    }
  }
  return { microsoft, zoom, writesBlocked };
}

/** Stored Microsoft token only. It does not refresh and it does not return the token. */
export async function storedMicrosoftCalendarWrite(advisorId: number): Promise<StoredGrant> {
  try {
    const sql = await getSql();
    const rows = await sql<{ ms_access: string; ms_expires: number | string }>`
      select ms_access, ms_expires from advisors where id = ${advisorId}
    `;
    const row = rows[0];
    const expires = Number(row?.ms_expires) || 0;
    if (!row?.ms_access || expires <= Date.now() + 60_000) return "not-visible";
    const token = await openSecret(row.ms_access);
    return storedGrantFromToken(token, "microsoft");
  } catch {
    return "not-visible";
  }
}

/** Stored Zoom token only. An opaque or expired token is not refreshed. */
export async function storedZoomMeetingWrite(advisorId: number): Promise<StoredGrant> {
  try {
    const sql = await getSql();
    const rows = await sql<{ access_token: string; expires_at: number | string }>`
      select access_token, expires_at from advisor_links
      where advisor_id = ${advisorId} and provider = 'zoom'
    `;
    const row = rows[0];
    const expires = Number(row?.expires_at) || 0;
    if (!row?.access_token || expires <= Date.now() + 60_000) return "not-visible";
    const token = await openSecret(row.access_token);
    return storedGrantFromToken(token, "zoom");
  } catch {
    return "not-visible";
  }
}
