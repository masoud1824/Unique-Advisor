import { emailDraftNotMeeting } from "../mailbox-read.ts";
import { explicitSendRefusal, stripRetryLimits } from "./send-refusal.ts";
import { calendarReadForbidden } from "../advisor-intent.ts";
import { zonedInstant } from "../meeting-time.ts";

export type MeetingPayload = {
  title: string;
  startLocal: string;
  endLocal: string;
  timeZone: string;
  recipient: string;
  minutes: number;
  kind: "zoom";
};

export type MeetingReceipts = {
  zoomId?: string;
  join?: string;
  outlookId?: string;
  invitation?: "" | "graph-invite" | "not-sent" | "uncertain" | "failed";
};

export type MeetingStatus = "pending" | "withdrawn" | "running" | "done" | "partial" | "uncertain" | "failed";

export type StoredMeeting = {
  id: number;
  advisorId: number;
  version: number;
  status: MeetingStatus;
  payload: MeetingPayload;
  receipts: MeetingReceipts;
};

export type MeetingCapabilities = {
  writesBlocked: boolean;
  recipientAllowed: boolean;
  recipientReason: string;
  calendarWrite: boolean;
  zoomWrite: boolean;
  calendarScope: string;
  zoomScope: string;
};

export type ZoomCreateResult =
  | { ok: true; zoomId: string; join: string }
  | { ok: false; error: string }
  | { ok: "uncertain"; zoomId?: string; join?: string; error: string };

export type OutlookCreateResult =
  | { ok: true; outlookId: string; invitation: "graph-invite" }
  | { ok: false; error: string }
  | { ok: "uncertain"; outlookId?: string; error: string };

export type MeetingClaim =
  | { ok: true; row: StoredMeeting }
  | { ok: false; reason: "missing" | "stale" | "busy" | "done"; row?: StoredMeeting };

export type MeetingDesk = {
  advisorId: number;
  save(payload: MeetingPayload): Promise<StoredMeeting>;
  latest(): Promise<StoredMeeting | null>;
  withdraw(): Promise<number>;
  claim(id: number, version: number): Promise<MeetingClaim>;
  saveReceipts(id: number, status: MeetingStatus, receipts: MeetingReceipts): Promise<StoredMeeting>;
  release(id: number): Promise<void>;
  capabilities(payload: MeetingPayload): Promise<MeetingCapabilities>;
  createZoom(payload: MeetingPayload): Promise<ZoomCreateResult>;
  createOutlook(payload: MeetingPayload, zoom: { zoomId: string; join: string }): Promise<OutlookCreateResult>;
};

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function calendarWriteGranted(scope: string) {
  return /calendars\.readwrite/i.test(String(scope || ""));
}

export function zoomMeetingWriteGranted(scope: string) {
  return /(^|[\s,])meeting:write(?::meeting)?(?=$|[\s,])/i.test(String(scope || ""));
}

/** Reads the scp claim. The token itself is not returned or logged. */
export function scopesFromMicrosoftAccessToken(token: string) {
  const part = String(token || "").split(".")[1] || "";
  if (!part) return "";
  try {
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { scp?: unknown };
    return typeof json.scp === "string" ? json.scp : "";
  } catch {
    return "";
  }
}

export type StoredGrant = "granted" | "not-granted" | "not-visible";

/** Scope text already taken off a stored token. The token is not returned. */
export function scopeFromStoredToken(token: string) {
  const scp = scopesFromMicrosoftAccessToken(token);
  if (scp) return scp;
  const part = String(token || "").split(".")[1] || "";
  if (!part) return "";
  try {
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { scope?: unknown };
    return typeof json.scope === "string" ? json.scope : "";
  } catch {
    return "";
  }
}

export function storedGrantFromToken(token: string, kind: "microsoft" | "zoom"): StoredGrant {
  const scope = scopeFromStoredToken(token);
  if (!scope) return "not-visible";
  if (kind === "microsoft") return calendarWriteGranted(scope) ? "granted" : "not-granted";
  return zoomMeetingWriteGranted(scope) ? "granted" : "not-granted";
}

export type StatedInterval = { startLocal: string; endLocal: string; timeZone: string };

/** A date, a from–to clock, and Toronto. A trailing a.m. or p.m. covers the other side. */
export function statedInterval(text: string): StatedInterval | null {
  const source = String(text || "");
  const date = parseDate(source);
  if (!date || !/\b(?:America\/Toronto|Toronto)\b/i.test(source)) return null;
  const range = source.match(/\b(?:from\s+)?(\d{1,2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?)\s*(?:to|–|-)\s*(\d{1,2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?)/i);
  if (!range) return null;
  const startMeridiem = /[ap]\.?m/i.exec(range[1])?.[0] || "";
  const endMeridiem = /[ap]\.?m/i.exec(range[2])?.[0] || "";
  const inherited = startMeridiem || endMeridiem;
  if (!inherited) return null;
  const start = clock(startMeridiem ? range[1] : `${range[1]} ${inherited}`);
  const end = clock(endMeridiem ? range[2] : `${range[2]} ${inherited}`);
  if (!start || !end) return null;
  if (end.hour * 60 + end.minute <= start.hour * 60 + start.minute) return null;
  return {
    startLocal: `${date}T${pad(start.hour)}:${pad(start.minute)}`,
    endLocal: `${date}T${pad(end.hour)}:${pad(end.minute)}`,
    timeZone: "America/Toronto",
  };
}

/** Local wall time in a named zone, as UTC. Hour 24 rolls to the next day. */
export function zonedLocalToUtc(local: string, timeZone: string) {
  const match = String(local || "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return "";
  let year = Number(match[1]);
  let month = Number(match[2]);
  let day = Number(match[3]);
  let hour = Number(match[4]);
  const minute = Number(match[5]);
  if (hour === 24 && minute === 0) {
    hour = 0;
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }
  if (hour > 23 || minute > 59) return "";
  const instant = zonedInstant(year, month, day, hour, minute, timeZone);
  return instant ? instant.toISOString().replace(".000Z", "Z") : "";
}

/**
 * Zoom accepts yyyy-MM-ddTHH:mm:ss in the named timezone.
 * A seconds-less value can be ignored, and a trailing Z would be read as UTC.
 */
export function zoomLocalStart(local: string) {
  const match = String(local || "").trim().match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?$/);
  return match ? `${match[1]}:${match[2] || "00"}` : "";
}

/** Absolute instants stay absolute. A zone-less Zoom value is UTC, not the server's zone. */
export function zoomInstant(value: string) {
  const raw = String(value || "").trim();
  if (!raw) return Number.NaN;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)) return Date.parse(raw);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return Date.parse(raw);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6] || 0));
}

export function zoomMeetingEnd(start: string, minutes: number) {
  const startMs = zoomInstant(start);
  if (!Number.isFinite(startMs) || !Number.isFinite(minutes) || minutes <= 0) return "";
  return new Date(startMs + minutes * 60000).toISOString().replace(".000Z", "Z");
}

/** More than a minute apart is a mismatch. The stored meeting is not repaired here. */
export function zoomScheduleMismatch(input: { startLocal: string; endLocal: string; timeZone: string; zoomStart: string; zoomEnd: string }) {
  const savedStart = Date.parse(zonedLocalToUtc(input.startLocal, input.timeZone));
  const savedEnd = Date.parse(zonedLocalToUtc(input.endLocal, input.timeZone));
  const zoomStart = zoomInstant(input.zoomStart);
  const zoomEnd = zoomInstant(input.zoomEnd);
  if (!Number.isFinite(savedStart) || !Number.isFinite(zoomStart)) return "";
  const startOff = Math.abs(savedStart - zoomStart) > 60_000;
  const endOff = Number.isFinite(savedEnd) && Number.isFinite(zoomEnd) && Math.abs(savedEnd - zoomEnd) > 60_000;
  if (!startOff && !endOff) return "";
  const zoomStartIso = new Date(zoomStart).toISOString().replace(".000Z", "Z");
  const zoomEndIso = Number.isFinite(zoomEnd) ? new Date(zoomEnd).toISOString().replace(".000Z", "Z") : (input.zoomEnd || "not returned");
  return `Schedule mismatch: the saved interval ${input.startLocal} to ${input.endLocal} ${input.timeZone} is ${zonedLocalToUtc(input.startLocal, input.timeZone)} to ${zonedLocalToUtc(input.endLocal, input.timeZone)}. Zoom returned ${zoomStartIso} to ${zoomEndIso}. The existing meeting was not changed, recreated, or resent.`;
}

export type CalendarWindowEvent = { title: string; start: string; end: string; source?: string; id?: string; join?: string; attendees?: string[] };

export type CalendarWindowRead = {
  connected: boolean;
  covered: boolean;
  truncated: boolean;
  error: string;
  events: CalendarWindowEvent[];
};

function eventOverlaps(event: CalendarWindowEvent, startUtc: number, endUtc: number) {
  const start = Date.parse(event.start);
  const end = Date.parse(event.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return start < endUtc && end > startUtc;
}

/** Interval coverage only. A missing end, an error, or a truncated page is not a free slot. */
export function calendarConflictReport(input: {
  interval: StatedInterval;
  window: CalendarWindowRead | null;
  pending?: { id: number; version: number } | null;
}) {
  const lines = [
    "Calendar check:",
    `Interval: ${input.interval.startLocal} to ${input.interval.endLocal} ${input.interval.timeZone}.`,
  ];
  if (input.pending) lines.push(`Pending meeting #${input.pending.id} version ${input.pending.version} was not changed.`);
  const read = input.window;
  if (!read) {
    lines.push("The Outlook calendar window was not read. Availability was not inferred. A Zoom meeting list is not this result.");
    return lines.join("\n");
  }
  const startUtc = Date.parse(zonedLocalToUtc(input.interval.startLocal, input.interval.timeZone));
  const endUtc = Date.parse(zonedLocalToUtc(input.interval.endLocal, input.interval.timeZone));
  if (!Number.isFinite(startUtc) || !Number.isFinite(endUtc)) {
    lines.push("The interval could not be placed on the Outlook calendar. Availability was not inferred.");
    return lines.join("\n");
  }
  const incomplete = read.events.some((event) => !String(event.start || "").trim() || !String(event.end || "").trim());
  const overlaps = read.events.filter((event) => eventOverlaps(event, startUtc, endUtc));
  if (overlaps.length) {
    lines.push("Overlapping events returned for this exact interval:");
    for (const event of overlaps) {
      const source = event.source ? `${event.source}: ` : "";
      lines.push(`- ${source}${event.title || "Busy"} (${event.start} to ${event.end})`);
    }
  }
  if (!read.connected) lines.push(read.error || "Outlook is not connected. Availability was not inferred.");
  else if (read.error) lines.push(`${read.error} Availability was not inferred.`);
  else if (read.truncated || !read.covered) lines.push("The Outlook read is truncated or does not cover this exact interval. Availability was not inferred.");
  else if (incomplete) lines.push("An Outlook event was returned without a start or an end. Availability was not inferred.");
  else if (!overlaps.length) lines.push("No overlapping event was returned for this exact interval. This is the Outlook window, not a Zoom meeting list.");
  return lines.join("\n");
}

export type StoredCapabilityStatus = {
  microsoft: StoredGrant;
  zoom: StoredGrant;
  writesBlocked?: boolean;
};

/** Granted, not granted, or not visible. No token is included. */
export function capabilityStatusText(status: StoredCapabilityStatus) {
  const microsoft = status.microsoft === "granted"
    ? "Microsoft calendar write is granted (Calendars.ReadWrite)."
    : status.microsoft === "not-granted"
      ? "Microsoft calendar write is not granted. A successful calendar read does not prove write permission."
      : "Microsoft calendar write is not visible on the stored token, so it is unconfirmed.";
  const zoom = status.zoom === "granted"
    ? "Zoom meeting write is granted (meeting:write)."
    : status.zoom === "not-granted"
      ? "Zoom meeting write is not granted. A successful Zoom read does not prove write permission."
      : "Zoom meeting write is not visible on the stored token, so it is unconfirmed.";
  const blocked = status.writesBlocked ? "Write calls are blocked." : "";
  return [microsoft, zoom, blocked, "No token is shown. Nothing was created, sent, or changed."].filter(Boolean).join(" ");
}

export type ZoomMeetingRead = {
  found: boolean;
  id: string;
  title: string;
  start: string;
  end: string;
  join: string;
  error: string;
};

export type OutlookEventRead = {
  found: boolean;
  id: string;
  title: string;
  start: string;
  end: string;
  attendees: string[];
  join: string;
  error: string;
};

/** Graph calendarView times are UTC when Prefer asks for it, often without a Z. */
export function graphUtcInstant(value: string) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`;
  const date = new Date(zoned);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().replace(".000Z", "Z");
}

/** One Outlook event body. It does not decide that the event was changed. */
export function outlookEventFromGraph(id: string, json: {
  id?: unknown;
  subject?: string;
  start?: { dateTime?: string };
  end?: { dateTime?: string };
  location?: { displayName?: string };
  onlineMeeting?: { joinUrl?: string };
  attendees?: Array<{ emailAddress?: { address?: string } }>;
}): OutlookEventRead {
  const place = String(json.location?.displayName || "").trim();
  const meeting = String(json.onlineMeeting?.joinUrl || "").trim();
  const attendees = Array.isArray(json.attendees)
    ? json.attendees.flatMap((person) => {
      const address = String(person?.emailAddress?.address || "").trim().toLowerCase();
      return address.includes("@") ? [address] : [];
    })
    : [];
  return {
    found: true,
    id: String(json.id || id || ""),
    title: String(json.subject || ""),
    start: graphUtcInstant(String(json.start?.dateTime || "")),
    end: graphUtcInstant(String(json.end?.dateTime || "")),
    attendees,
    join: meeting || (/^https?:\/\//i.test(place) ? place : ""),
    error: "",
  };
}

/** A Zoom meeting id written in this request. A short proposal number is not one. */
export function namedZoomMeetingId(text: string) {
  return String(text || "").match(/\bzoom\b(?:\s+(?:meeting|id)){0,3}\s*#?(\d{6,})\b/i)?.[1] || "";
}

/** A create, book, or send that is still being asked for. A “do not …” sentence is not one. */
function positiveProviderWrite(text: string) {
  const allowed = stripRetryLimits(String(text || "")).replace(/\b(?:do not|don't|never|without)\b[^.]*/gi, " ");
  if (!/\b(?:approve|approved|create|book|send|resend|schedule)\b/i.test(allowed)) return false;
  return /\b(?:zoom|meetings?|outlook|invitations?|events?|appointments?)\b/i.test(allowed);
}

function inspectionRefusesWrite(text: string) {
  if (refusesMeetingWrite(text)) return true;
  const stripped = stripRetryLimits(text);
  if (/\b(?:do not|don't|never)\b[^.]{0,80}\b(?:approve|create|send|edit|cancel|resend|book)\b/i.test(stripped)) return true;
  return /\b(?:do not|don't|never)\s+(?:retry|resend|repeat|recreate)\b[^.]{0,100}\b(?:edit|cancel|approve|book)\b/i.test(text);
}

function exactProviderLanguage(text: string) {
  return /\b(?:stored|exact|provider|actual)\b[^.]{0,90}\b(?:ids?|records?|receipts?|timestamps?|clocks?)\b/i.test(text)
    || /\b(?:ids?|records?|receipts?)\b[^.]{0,60}\b(?:stored|exact|provider)\b/i.test(text)
    || (/\b(?:compare|contrast)\b/i.test(text) && /\b(?:zoom|outlook)\b/i.test(text));
}

/** Show the stored proposal when this request does not itself state a clock. An email draft, a card, or another library is not a meeting. */
export function asksForSavedMeetingRecord(text: string) {
  const tidy = String(text || "");
  if (emailDraftNotMeeting(tidy)) return false;
  if (statedInterval(tidy) || calendarReadForbidden(tidy) || !inspectionRefusesWrite(tidy)) return false;
  const meeting = /\b(?:meetings?|appointments?|zoom|outlook|calendars?|proposals?)\b/i.test(tidy);
  if (!meeting && /\b(?:cards?|newsletters?|e-?letters?|drips?|campaigns?)\b/i.test(tidy)) return false;
  const names = /\bpending meeting #\d+\b/i.test(tidy)
    || /\b(?:saved|stored)\b[^.]{0,60}\b(?:meetings?|appointments?|proposals?|intervals?)\b/i.test(tidy)
    || (meeting && /\b(?:saved|stored)\b[^.]{0,80}\b(?:title|recipient|status|when|date|time)\b/i.test(tidy));
  return names && /\b(?:show|confirm|report|check|read|verify|look)\b/i.test(tidy);
}

/** Read a provider object already named or already stored. Not a create. */
export function asksForProviderReceipt(text: string) {
  const tidy = String(text || "");
  if (emailDraftNotMeeting(tidy)) return false;
  if (positiveProviderWrite(tidy)) return false;
  const zoomId = namedZoomMeetingId(tidy);
  if (calendarReadForbidden(tidy) && !zoomId) return false;
  const asks = /\b(?:read|verify|confirm|check|report|show|look|compare|contrast|retrieve)\b/i.test(tidy);
  const aboutProvider = /\b(?:zoom|outlook|meetings?|appointments?)\b/i.test(tidy);
  if (asks && aboutProvider && (Boolean(zoomId) || exactProviderLanguage(tidy))) return true;
  if (!inspectionRefusesWrite(tidy)) return false;
  const target = Boolean(zoomId)
    || /\b(?:attendees?|join\s+link|already\s+created|how\s+many)\b/i.test(tidy)
    || /\b(?:completed|finished)\b[^.]{0,40}\bmeetings?\b/i.test(tidy);
  return asks && target;
}

/** The actual Zoom meeting or Outlook event, not only the desk row or an upcoming list. */
export function asksForExactProviderRecord(text: string) {
  if (!asksForProviderReceipt(text)) return false;
  return exactProviderLanguage(text);
}

function statusSentence(row: StoredMeeting) {
  if (row.status === "pending") return `Pending meeting #${row.id} version ${row.version} was not changed.`;
  return `Meeting #${row.id} version ${row.version} is ${row.status}. It was not changed.`;
}

/** Saved row and this turn's reads. Earlier chat is not a source. */
export function providerReadReport(input: {
  row: StoredMeeting | null;
  userText: string;
  interval: StatedInterval | null;
  window: CalendarWindowRead | null;
  zoom: ZoomMeetingRead | null;
  outlookEvent?: OutlookEventRead | null;
  capabilities: StoredCapabilityStatus | null;
  destinationLine: string;
  readCalendar: boolean;
}) {
  const lines = ["Meeting record:", "This result is from the saved meeting and the current read. It is not taken from an earlier message."];
  const namedId = String(input.userText || "").match(/\bmeeting\s+#(\d+)\b/i);
  const namedVersion = String(input.userText || "").match(/\bversion\s+(\d+)\b/i);
  if (!input.row) {
    lines.push("No saved meeting was found for this advisor. The date was not taken from an earlier message.");
  } else {
    const row = input.row;
    lines.push(statusSentence(row));
    lines.push(`Title: ${row.payload.title}`);
    lines.push(`Recipient: ${row.payload.recipient}`);
    lines.push(`When: ${row.payload.startLocal} to ${row.payload.endLocal} ${row.payload.timeZone}`);
    const intendedStart = zonedLocalToUtc(row.payload.startLocal, row.payload.timeZone);
    const intendedEnd = zonedLocalToUtc(row.payload.endLocal, row.payload.timeZone);
    if (intendedStart && intendedEnd) {
      lines.push(`Stored intended time: ${row.payload.startLocal} to ${row.payload.endLocal} ${row.payload.timeZone} (${intendedStart} to ${intendedEnd}).`);
    }
    lines.push(`Status: ${row.status}`);
    if (namedId && (Number(namedId[1]) !== row.id || (namedVersion && Number(namedVersion[1]) !== row.version))) {
      lines.push(`Meeting #${namedId[1]}${namedVersion ? ` version ${namedVersion[1]}` : ""} is not the saved proposal (#${row.id} version ${row.version}). It was not executed. The saved proposal was not changed.`);
    }
    const zoomId = String(row.receipts.zoomId || "");
    const join = String(row.receipts.join || "");
    const outlookId = String(row.receipts.outlookId || "");
    if (zoomId || outlookId) {
      const parts = [
        "Stored receipts:",
        zoomId ? `Zoom ${zoomId}.` : "No Zoom id.",
        join ? `Join link: ${join}.` : "",
        outlookId ? `Outlook event ${outlookId}.` : "No Outlook event id.",
        "No separate email was sent.",
      ];
      lines.push(parts.filter(Boolean).join(" "));
    } else {
      lines.push("Stored receipts: no Zoom id and no Outlook event id. This check did not create either one.");
    }
  }
  if (input.readCalendar) {
    if (!input.interval) {
      lines.push("The saved interval was not available, so Outlook was not checked. Availability was not inferred.");
    } else {
      lines.push(calendarConflictReport({
        interval: input.interval,
        window: input.window,
        pending: input.row?.status === "pending" ? { id: input.row.id, version: input.row.version } : null,
      }));
      const startUtc = Date.parse(zonedLocalToUtc(input.interval.startLocal, input.interval.timeZone));
      const endUtc = Date.parse(zonedLocalToUtc(input.interval.endLocal, input.interval.timeZone));
      const overlaps = input.window && Number.isFinite(startUtc) && Number.isFinite(endUtc)
        ? input.window.events.filter((event) => eventOverlaps(event, startUtc, endUtc))
        : [];
      lines.push(`Matching Outlook events for this exact interval: ${overlaps.length}.`);
      for (const event of overlaps) {
        const people = (event.attendees || []).filter(Boolean).join(", ");
        if (people) lines.push(`Attendees: ${people}.`);
        if (event.join) lines.push(`Join link on the Outlook event: ${event.join}`);
      }
    }
  }
  if (input.zoom) {
    if (input.zoom.found) {
      lines.push(`Zoom read ${input.zoom.id}: title ${input.zoom.title || "not returned"}, start ${input.zoom.start || "not returned"}, end ${input.zoom.end || "not returned"}, join link ${input.zoom.join || "not returned"}.`);
      lines.push(`Zoom record (source: Zoom): start ${input.zoom.start || "not returned"}, end ${input.zoom.end || "not returned"}.`);
      if (input.row) {
        const mismatch = zoomScheduleMismatch({
          startLocal: input.row.payload.startLocal,
          endLocal: input.row.payload.endLocal,
          timeZone: input.row.payload.timeZone,
          zoomStart: input.zoom.start,
          zoomEnd: input.zoom.end,
        });
        if (mismatch) lines.push(mismatch);
      }
    } else {
      lines.push(`Zoom meeting ${input.zoom.id || "unnamed"} was not read. ${input.zoom.error} Nothing was changed.`);
    }
  }
  if (input.outlookEvent) {
    const event = input.outlookEvent;
    if (event.found) {
      const people = (event.attendees || []).filter(Boolean).join(", ");
      lines.push(`Outlook record (source: Outlook): event ${event.id || "not returned"}, title ${event.title || "not returned"}, start ${event.start || "not returned"}, end ${event.end || "not returned"}${people ? `, attendees ${people}` : ""}.`);
      if (input.row && event.start && event.end) {
        const mismatch = zoomScheduleMismatch({
          startLocal: input.row.payload.startLocal,
          endLocal: input.row.payload.endLocal,
          timeZone: input.row.payload.timeZone,
          zoomStart: event.start,
          zoomEnd: event.end,
        });
        lines.push(mismatch
          ? `Outlook record does not match the stored intended time. Outlook returned ${event.start} to ${event.end}. The existing event was not changed, recreated, or resent.`
          : "Outlook record matches the stored intended time.");
      }
    } else {
      lines.push(`Outlook event ${event.id || "unnamed"} was not read. ${event.error} Nothing was changed.`);
    }
  }
  if (input.capabilities) lines.push(capabilityStatusText(input.capabilities));
  if (input.destinationLine) lines.push(input.destinationLine);
  lines.push("Nothing was created, sent, edited, or cancelled on this check.");
  return lines.join("\n");
}

export function graphCalendarEvent(payload: MeetingPayload, join: string) {
  const amp = "&" + "amp;";
  const lt = "&" + "lt;";
  const gt = "&" + "gt;";
  const quot = "&" + "quot;";
  const safe = (value: string) => String(value || "").replace(/&/g, amp).replace(/</g, lt).replace(/>/g, gt).replace(/"/g, quot);
  const link = safe(join);
  return {
    subject: payload.title,
    body: {
      contentType: "HTML",
      content: `<p>${safe(payload.title)}</p><p>Join Zoom: <a href="${link}">${link}</a></p>`,
    },
    location: { displayName: join },
    start: { dateTime: payload.startLocal, timeZone: payload.timeZone },
    end: { dateTime: payload.endLocal, timeZone: payload.timeZone },
    attendees: [{ emailAddress: { address: payload.recipient }, type: "required" }],
    responseRequested: true,
  };
}

function unquote(text: string) {
  return String(text || "").replace(/[“"][^”"]*[”"]/g, " ").replace(/\s+/g, " ").trim();
}

function zoneName(value: string) {
  const zone = String(value || "").trim();
  if (/^America\/Toronto$/i.test(zone)) return "America/Toronto";
  if (/^Toronto$/i.test(zone)) return "America/Toronto";
  if (/^[A-Za-z_]+\/[A-Za-z_]+$/.test(zone)) return zone;
  return "";
}

function clock(value: string) {
  const match = String(value || "").match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] || "0");
  const suffix = String(match[3] || "").toLowerCase();
  if (!suffix) return null;
  if (hour > 12 || minute > 59) return null;
  if (suffix.startsWith("p") && hour < 12) hour += 12;
  if (suffix.startsWith("a") && hour === 12) hour = 0;
  return { hour, minute };
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function addMinutes(local: string, minutes: number) {
  const [date, time] = local.split("T");
  const [hour, minute] = time.split(":").map(Number);
  const total = hour * 60 + minute + minutes;
  const dayShift = Math.floor(total / 1440);
  const rest = ((total % 1440) + 1440) % 1440;
  const stamp = new Date(`${date}T00:00:00Z`);
  stamp.setUTCDate(stamp.getUTCDate() + dayShift);
  return `${stamp.getUTCFullYear()}-${pad(stamp.getUTCMonth() + 1)}-${pad(stamp.getUTCDate())}T${pad(Math.floor(rest / 60))}:${pad(rest % 60)}`;
}

function parseDate(when: string) {
  const iso = String(when || "").match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const named = String(when || "").match(/\b([A-Za-z]+)\s+(\d{1,2})(?:,)?\s+(\d{4})\b/);
  if (!named) return "";
  const full = MONTHS.indexOf(named[1].toLowerCase());
  const short = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(named[1].toLowerCase().slice(0, 3));
  const index = full >= 0 ? full : short;
  if (index < 0) return "";
  const day = Number(named[2]);
  if (day < 1 || day > 31) return "";
  return `${named[3]}-${pad(index + 1)}-${pad(day)}`;
}

function rangeMinutes(time: string) {
  const match = String(time || "").match(/(\d{1,2}:\d{2}\s*(?:a\.?m\.?|p\.?m\.?))\s*[–-]\s*(\d{1,2}:\d{2}\s*(?:a\.?m\.?|p\.?m\.?)|\d{1,2}:\d{2})/i);
  if (!match) return 0;
  const start = clock(match[1]);
  const endText = /[ap]\.?m/i.test(match[2]) ? match[2] : `${match[2]} ${/[ap]\.?m/i.exec(match[1])?.[0] || ""}`;
  const end = clock(endText);
  if (!start || !end) return 0;
  const minutes = end.hour * 60 + end.minute - (start.hour * 60 + start.minute);
  return minutes > 0 && minutes <= 240 ? minutes : 0;
}

export function meetingPayloadFromTool(input: {
  args: Record<string, unknown>;
  userText: string;
  contactEmail?: string;
}): { ok: true; payload: MeetingPayload } | { ok: false; error: string } {
  const args = input.args || {};
  const person = String(args.person || "").trim();
  const title = String(args.title || "").trim() || (person.includes("@") ? "" : person);
  const recipient = String(args.recipient || (person.includes("@") ? person : input.contactEmail || "")).trim().toLowerCase();
  const when = String(args.when || "").trim();
  const time = String(args.time || "").trim();
  const zone = zoneName(String(args.timeZone || "")) || (/\bToronto\b/i.test(`${input.userText} ${when} ${time} ${args.timeZone || ""}`) ? "America/Toronto" : "");
  const date = parseDate(when);
  const startClock = clock(time);
  const ranged = rangeMinutes(time);
  const minutes = ranged || Number(args.minutes);
  if (!title) return { ok: false, error: "The meeting title is still required. Nothing was booked or sent." };
  if (!recipient.includes("@") || recipient.includes(" ")) return { ok: false, error: "A recipient email is still required. Nothing was booked or sent." };
  if (!date || !startClock) return { ok: false, error: "The date and start time are still required. I did not guess them. Nothing was booked or sent." };
  if (!Number.isFinite(minutes) || minutes <= 0) return { ok: false, error: "The meeting length is still required. Nothing was booked or sent." };
  if (!zone) return { ok: false, error: "The time zone is still required. Nothing was booked or sent." };
  const startLocal = `${date}T${pad(startClock.hour)}:${pad(startClock.minute)}`;
  return {
    ok: true,
    payload: {
      title: title.slice(0, 140),
      startLocal,
      endLocal: addMinutes(startLocal, minutes),
      timeZone: zone,
      recipient: recipient.slice(0, 180),
      minutes,
      kind: "zoom",
    },
  };
}

function samePayload(left: MeetingPayload, right: MeetingPayload) {
  return left.title.toLowerCase() === right.title.toLowerCase()
    && left.startLocal === right.startLocal
    && left.endLocal === right.endLocal
    && left.timeZone === right.timeZone
    && left.recipient.toLowerCase() === right.recipient.toLowerCase();
}

export function pendingMeetingText(row: StoredMeeting) {
  return [
    `Pending meeting #${row.id} version ${row.version} for advisor ${row.advisorId}. Nothing was booked or sent.`,
    `Title: ${row.payload.title}`,
    `When: ${row.payload.startLocal} to ${row.payload.endLocal} ${row.payload.timeZone}`,
    "Kind: Zoom",
    `Recipient: ${row.payload.recipient}`,
    "This is a saved pending action, not a draft sentence. Approval must name this proposal, this time, and this recipient.",
  ].join("\n");
}

function looksLikeMeetingApproval(text: string) {
  return /\b(?:approve|approved|create|book)\b/i.test(text) && /\b(?:zoom|meeting|outlook|invitation|proposal)\b/i.test(text);
}

function mentionsWhen(text: string, payload: MeetingPayload) {
  const monthIndex = Number(payload.startLocal.slice(5, 7)) - 1;
  const month = MONTHS[monthIndex] || "";
  const short = month.slice(0, 3);
  const day = String(Number(payload.startLocal.slice(8, 10)));
  const year = payload.startLocal.slice(0, 4);
  const hour24 = Number(payload.startLocal.slice(11, 13));
  const minute = payload.startLocal.slice(14, 16);
  const hour12 = hour24 % 12 || 12;
  const suffix = hour24 >= 12 ? "p" : "a";
  const hasDate = new RegExp(`\\b${month}\\s+${day}(?:,)?\\s+${year}\\b`, "i").test(text)
    || new RegExp(`\\b${short}\\.?\\s+${day}(?:,)?\\s+${year}\\b`, "i").test(text)
    || text.includes(`${year}-${payload.startLocal.slice(5, 10)}`);
  const hasTime = new RegExp(`\\b${hour12}:${minute}\\b[^.]{0,24}\\b${suffix}\\.?m\\.?\\b`, "i").test(text)
    || text.includes(`${pad(hour24)}:${minute}`);
  return hasDate && hasTime;
}

function refusesMeetingWrite(text: string) {
  const stripped = stripRetryLimits(text);
  if (/\bread-only\b/i.test(text)) return true;
  if (/\bnot\s+approval\b/i.test(text)) return true;
  if (/\b(?:do not|don't|never)\s+approve\b/i.test(stripped)) return true;
  if (/\b(?:do not|don't|never)\s+(?:create|book|add)\b/i.test(stripped)) return true;
  return false;
}

export function approvalBinds(userText: string, row: StoredMeeting): { ok: true } | { ok: false; text: string } {
  const quoted = String(userText || "");
  const text = unquote(quoted);
  if (explicitSendRefusal(quoted)) return { ok: false, text: "This message says not to send. Nothing was sent." };
  if (/\b(?:maybe|if you think|not sure|or not)\b/i.test(text)) {
    return { ok: false, text: "Meeting result: That request is ambiguous. Nothing was created, added to Outlook, or sent." };
  }
  const namedVersion = text.match(/\bversion\s+(\d+)\b/i);
  if (namedVersion && Number(namedVersion[1]) !== row.version) {
    return { ok: false, text: `Meeting result: That approval is for version ${namedVersion[1]}. Pending meeting #${row.id} is version ${row.version}. Nothing was created, added to Outlook, or sent.` };
  }
  const namedId = text.match(/\b(?:meeting|proposal)\s+#(\d+)\b/i);
  if (namedId && Number(namedId[1]) !== row.id) {
    return { ok: false, text: "Meeting result: That approval is for a different proposal. Nothing was created, added to Outlook, or sent." };
  }
  if (refusesMeetingWrite(quoted)) {
    return { ok: false, text: `Meeting result: That does not approve pending meeting #${row.id} version ${row.version} (${row.payload.title}, ${row.payload.startLocal} ${row.payload.timeZone}, ${row.payload.recipient}). Nothing was created, added to Outlook, or sent.` };
  }
  const explicit = /\b(?:approve|approved)\b/i.test(text) || (/\b(?:create|book|add)\b/i.test(text) && /\b(?:zoom|outlook|invitation)\b/i.test(text));
  if (!explicit || !text.toLowerCase().includes(row.payload.recipient.toLowerCase()) || !mentionsWhen(text, row.payload)) {
    return { ok: false, text: `Meeting result: That does not approve pending meeting #${row.id} version ${row.version} (${row.payload.title}, ${row.payload.startLocal} ${row.payload.timeZone}, ${row.payload.recipient}). Nothing was created, added to Outlook, or sent.` };
  }
  const title = row.payload.title.toLowerCase();
  if (!text.toLowerCase().includes(title) && !/\b(?:this exact proposal|pending meeting)\b/i.test(text)) {
    return { ok: false, text: `Meeting result: That approval does not name “${row.payload.title}”. Nothing was created, added to Outlook, or sent.` };
  }
  return { ok: true };
}

function receiptSentences(row: StoredMeeting) {
  const lines: string[] = [];
  const zoomId = String(row.receipts.zoomId || "");
  const join = String(row.receipts.join || "");
  const outlookId = String(row.receipts.outlookId || "");
  if (zoomId && join) lines.push(`Zoom meeting ${zoomId} was created. Join link: ${join}`);
  else lines.push("Zoom was not created.");
  if (outlookId) lines.push(`Outlook event ${outlookId} was added for ${row.payload.recipient}. The invitation is that calendar event. No separate email was sent.`);
  else lines.push("Outlook was not added. No separate email was sent.");
  if (row.status === "uncertain") lines.push("The unfinished step is uncertain. It was not retried.");
  if (zoomId && join && outlookId) lines.push("Both steps have receipts.");
  else lines.push("Not every step succeeded.");
  return lines.join(" ");
}

function blockedReason(caps: MeetingCapabilities) {
  if (caps.writesBlocked) return "Outbound provider calls are blocked. Nothing was created, added to Outlook, or sent.";
  if (!caps.recipientAllowed) return `${caps.recipientReason || "That address is not allowed."} Nothing was created, added to Outlook, or sent.`;
  if (!caps.calendarWrite) return "Calendar write permission is not granted. A successful calendar read does not prove write permission. Nothing was created, added to Outlook, or sent.";
  if (!caps.zoomWrite) return "Zoom meeting write permission is not granted. A successful Zoom read does not prove write permission. Nothing was created, added to Outlook, or sent.";
  return "";
}

export async function runMeetingApproval(userText: string, desk: MeetingDesk): Promise<{ handled: boolean; text: string }> {
  const row = await desk.latest();
  const text = String(userText || "");
  if (!row || row.status === "withdrawn") {
    if (looksLikeMeetingApproval(text) || explicitSendRefusal(text)) {
      return { handled: true, text: "Meeting result: Nothing is waiting for approval. The proposal was not saved for this advisor, so nothing was created, added to Outlook, or sent." };
    }
    return { handled: false, text: "" };
  }
  if (row.advisorId !== desk.advisorId) {
    return { handled: true, text: "Meeting result: That pending meeting belongs to another advisor. Nothing was created, added to Outlook, or sent." };
  }
  const bound = approvalBinds(text, row);
  if (!bound.ok) return { handled: true, text: bound.text };
  if (row.status === "done" || row.status === "partial" || row.status === "uncertain" || row.status === "failed") {
    return { handled: true, text: `Meeting result: This approval was not run again. ${receiptSentences(row)}` };
  }
  if (row.status === "running") {
    return { handled: true, text: row.receipts.zoomId ? `Meeting result: Zoom confirmed meeting #${row.receipts.zoomId}. Check Outlook before any retry. It was not started again.` : "Meeting result: That meeting is already being approved. It was not started again." };
  }
  const caps = await desk.capabilities(row.payload);
  const blocked = blockedReason(caps);
  if (blocked) return { handled: true, text: `Meeting result: ${blocked}` };
  const claim = await desk.claim(row.id, row.version);
  if (!claim.ok) {
    if (claim.row && (claim.reason === "done" || claim.reason === "busy")) {
      const prefix = claim.reason === "busy" ? "That meeting is already being approved. It was not started again." : "This approval was not run again.";
      return { handled: true, text: `Meeting result: ${prefix} ${claim.row.receipts.zoomId ? receiptSentences(claim.row) : ""}`.trim() };
    }
    return { handled: true, text: `Meeting result: That approval does not match pending meeting #${row.id} version ${row.version}. Nothing was created, added to Outlook, or sent.` };
  }
  let known = "The Zoom result is unknown. Outlook was not attempted.";
  try {
    const zoom = await desk.createZoom(claim.row.payload);
    if (zoom.ok === "uncertain") {
      const saved = await desk.saveReceipts(claim.row.id, "uncertain", { zoomId: zoom.zoomId || "", join: zoom.join || "", invitation: "not-sent" });
      return { handled: true, text: `Meeting result: ${zoom.error} ${receiptSentences(saved)}` };
    }
    if (!zoom.ok) {
      await desk.release(claim.row.id);
      return { handled: true, text: `Meeting result: ${zoom.error} Nothing was created, added to Outlook, or sent. This call did not retry.` };
    }
    known = `Zoom confirmed meeting #${zoom.zoomId}. Outlook was not attempted.`;
    await desk.saveReceipts(claim.row.id, "running", { zoomId: zoom.zoomId, join: zoom.join, invitation: "not-sent" });
    known = `Zoom confirmed meeting #${zoom.zoomId}. The Outlook result is unknown.`;
    const outlook = await desk.createOutlook(claim.row.payload, { zoomId: zoom.zoomId, join: zoom.join });
    if (outlook.ok === "uncertain") {
      const saved = await desk.saveReceipts(claim.row.id, "uncertain", { zoomId: zoom.zoomId, join: zoom.join, outlookId: outlook.outlookId || "", invitation: "uncertain" });
      return { handled: true, text: `Meeting result: ${outlook.error} ${receiptSentences(saved)}` };
    }
    if (!outlook.ok) {
      const saved = await desk.saveReceipts(claim.row.id, "partial", { zoomId: zoom.zoomId, join: zoom.join, invitation: "failed" });
      return { handled: true, text: `Meeting result: ${outlook.error} ${receiptSentences(saved)}` };
    }
    known = `Zoom confirmed meeting #${zoom.zoomId}. Outlook confirmed event #${outlook.outlookId}.`;
    const saved = await desk.saveReceipts(claim.row.id, "done", { zoomId: zoom.zoomId, join: zoom.join, outlookId: outlook.outlookId, invitation: "graph-invite" });
    return { handled: true, text: `Meeting result: ${receiptSentences(saved)}` };
  } catch {
    return { handled: true, text: `Meeting result: ${known} Could not verify the saved outcome for proposal #${row.id}. Check provider records before any retry. No automatic retry was made.` };
  }
}

export function memoryMeetingDesk(advisorId: number, providers: Pick<MeetingDesk, "capabilities" | "createZoom" | "createOutlook">): MeetingDesk {
  let seq = 0;
  let version = 0;
  const rows: StoredMeeting[] = [];
  const copy = (row: StoredMeeting): StoredMeeting => ({ ...row, payload: { ...row.payload }, receipts: { ...row.receipts } });
  return {
    advisorId,
    async save(payload) {
      const pending = [...rows].reverse().find((row) => row.status === "pending");
      if (pending && samePayload(pending.payload, payload)) return copy(pending);
      for (const row of rows) if (row.status === "pending") row.status = "withdrawn";
      version += 1;
      seq += 1;
      const row: StoredMeeting = { id: seq, advisorId, version, status: "pending", payload, receipts: {} };
      rows.push(row);
      return copy(row);
    },
    async latest() {
      const row = [...rows].reverse().find((item) => item.advisorId === advisorId);
      return row ? copy(row) : null;
    },
    async withdraw() {
      const pending = rows.filter((row) => row.status === "pending" && row.advisorId === advisorId);
      for (const row of pending) row.status = "withdrawn";
      return pending.length;
    },
    async claim(id, claimedVersion) {
      const row = rows.find((item) => item.id === id && item.advisorId === advisorId);
      if (!row || row.version !== claimedVersion) return { ok: false, reason: "stale", row: row ? copy(row) : undefined };
      if (row.status === "running") return { ok: false, reason: "busy", row: copy(row) };
      if (row.status === "done" || row.status === "partial" || row.status === "uncertain" || row.status === "failed") {
        return { ok: false, reason: "done", row: copy(row) };
      }
      if (row.status !== "pending") return { ok: false, reason: "missing", row: copy(row) };
      row.status = "running";
      return { ok: true, row: copy(row) };
    },
    async saveReceipts(id, status, receipts) {
      const row = rows.find((item) => item.id === id && item.advisorId === advisorId);
      if (!row) throw new Error("That meeting is not saved for this advisor.");
      row.status = status;
      row.receipts = { ...row.receipts, ...receipts };
      return copy(row);
    },
    async release(id) {
      const row = rows.find((item) => item.id === id && item.advisorId === advisorId);
      if (row?.status === "running" && !row.receipts.zoomId) row.status = "pending";
    },
    capabilities: providers.capabilities,
    createZoom: providers.createZoom,
    createOutlook: providers.createOutlook,
  };
}

export function duplicateMeeting(slots: Array<{ title?: string; when?: string; time?: string }>, payload: MeetingPayload) {
  const day = String(Number(payload.startLocal.slice(8, 10)));
  const month = MONTHS[Number(payload.startLocal.slice(5, 7)) - 1] || "";
  const clockLabel = payload.startLocal.slice(11, 16);
  return slots.some((slot) => {
    const title = String(slot.title || "");
    const when = `${slot.when || ""} ${slot.time || ""}`.toLowerCase();
    return title.toLowerCase() === payload.title.toLowerCase()
      && when.includes(month)
      && when.includes(day)
      && (when.includes(clockLabel) || when.includes(`${Number(clockLabel.slice(0, 2)) % 12 || 12}:${clockLabel.slice(3)}`));
  });
}
