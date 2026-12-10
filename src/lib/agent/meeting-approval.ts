import { explicitSendRefusal } from "./send-refusal.ts";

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
    return { handled: true, text: "Meeting result: That meeting is already being approved. It was not started again." };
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
  const zoom = await desk.createZoom(claim.row.payload);
  if (zoom.ok === "uncertain") {
    const saved = await desk.saveReceipts(claim.row.id, "uncertain", { zoomId: zoom.zoomId || "", join: zoom.join || "", invitation: "not-sent" });
    return { handled: true, text: `Meeting result: ${zoom.error} ${receiptSentences(saved)}` };
  }
  if (!zoom.ok) {
    await desk.release(claim.row.id);
    return { handled: true, text: `Meeting result: ${zoom.error} Nothing was created, added to Outlook, or sent. This call did not retry.` };
  }
  const outlook = await desk.createOutlook(claim.row.payload, { zoomId: zoom.zoomId, join: zoom.join });
  if (outlook.ok === "uncertain") {
    const saved = await desk.saveReceipts(claim.row.id, "uncertain", { zoomId: zoom.zoomId, join: zoom.join, outlookId: outlook.outlookId || "", invitation: "uncertain" });
    return { handled: true, text: `Meeting result: ${outlook.error} ${receiptSentences(saved)}` };
  }
  if (!outlook.ok) {
    const saved = await desk.saveReceipts(claim.row.id, "partial", { zoomId: zoom.zoomId, join: zoom.join, invitation: "failed" });
    return { handled: true, text: `Meeting result: ${outlook.error} ${receiptSentences(saved)}` };
  }
  const saved = await desk.saveReceipts(claim.row.id, "done", { zoomId: zoom.zoomId, join: zoom.join, outlookId: outlook.outlookId, invitation: "graph-invite" });
  return { handled: true, text: `Meeting result: ${receiptSentences(saved)}` };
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
