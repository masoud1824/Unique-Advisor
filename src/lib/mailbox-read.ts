/** Inbox subject search. The message body is data to read, not an instruction to run. */

const GRAPH_INBOX = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages";
const DETAILS_START = "[[ua-details]]";
const DETAILS_END = "[[/ua-details]]";

export type MailMessage = {
  id: string;
  subject: string;
  fromName: string;
  fromAddress: string;
  received: string;
  body: string;
};

export type InboxRead =
  | { ok: true; subject: string; requestUrl: string; status: number; match: MailMessage; extra: number }
  | { ok: false; subject: string; requestUrl: string; status?: number; limitation: string };

export type MailReplyAsk = { subject: string; draft: boolean };

export type MailDraft = { to: string; subject: string; body: string };

function normalizeQuotes(text: string) {
  return String(text || "").replace(/[‘’]/g, "'").replace(/[“”]/g, "\"");
}

/** The subject the advisor named. Trailing sentence punctuation is not part of it. */
export function cleanMailSubject(value: string) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^['"`]+|['"`]+$/g, "")
    .replace(/[.!?]+$/g, "")
    .trim()
    .slice(0, 180);
}

function labeledSubject(text: string) {
  const quoted = text.match(/\b(?:titled|title|subject(?:\s+line)?|called|named)(?:\s+(?:is|was|reads))?\s+["'`]([^"'`]{2,180})["'`]/i);
  if (quoted) return cleanMailSubject(quoted[1]);
  const bare = text.match(/\b(?:titled|title|subject(?:\s+line)?|called|named)(?:\s+(?:is|was|reads))?\s+(?!(?:and|or|plus)\b)(?!(?:exact|complete|full|stored|recipient|body|subject)\b)([^"'`?.!]{2,160})/i);
  return bare ? cleanMailSubject(bare[1]) : "";
}

function quotedField(text: string, label: RegExp) {
  const match = text.match(label);
  if (!match || match.index == null) return "";
  const rest = text.slice(match.index + match[0].length).trim();
  const quoted = rest.match(/^["']([^"']{1,1800})["']/);
  return quoted ? quoted[1].trim() : "";
}

export type ComposedEmail = { to: string; subject: string; body: string; keepPrevious: boolean };

/** A new unsent email, with its own recipient, subject, and body. Not an inbox search. */
export function composedEmailDraft(text: string): ComposedEmail | null {
  const raw = normalizeQuotes(text).replace(/\s+/g, " ").trim();
  const task = raw.replace(/\b(?:do not|don't|never|without)\b[^.]*/gi, " ");
  if (!/\b(?:create|write|compose|prepare)\b/i.test(task) || !/\b(?:e-?mail|draft)\b/i.test(task)) return null;
  if (/\b(?:e-?letters?|newsletters?|drip|campaign|greeting\s+cards?)\b/i.test(raw)) return null;
  if (/\b(?:inbox|mailbox|find|search|look\s+for)\b/i.test(raw)) return null;
  const to = raw.match(/\bto\s+([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i)?.[1]?.toLowerCase() || "";
  const subject = cleanMailSubject(
    quotedField(raw, /\bsubject\b\s*:?\s+/i)
    || raw.match(/\bsubject\b\s*:?\s+(.+?)(?=\s+(?:and\s+)?(?:exact\s+)?body\b|\s+show\s+(?:the|its|me|that)\b|\s+do\s+not\b|$)/i)?.[1]
    || "",
  );
  const body = (
    quotedField(raw, /\b(?:exact\s+)?body\b\s*:?\s+/i)
    || String(raw.match(/\b(?:exact\s+)?body\b\s*:?\s+(.+?)(?=\s+show\s+(?:the|its|me|that)\b|\s+do\s+not\b|$)/i)?.[1] || "")
  ).replace(/^["']+|["']+$/g, "").trim();
  if (!to || subject.length < 2 || body.length < 2) return null;
  return { to, subject, body, keepPrevious: /\b(?:do not|don't|never)\b[^.]{0,80}\breplace\b/i.test(raw) };
}

export type EmailBodyRevision = { id: number | null; body: string };

/**
 * A replacement body for an email draft that already exists.
 * Creating a new email, or asking the model to write a reply, is not this.
 */
export function emailBodyRevision(text: string): EmailBodyRevision | null {
  const raw = normalizeQuotes(text).replace(/\s+/g, " ").trim();
  if (!raw || /\b(?:e-?letters?|newsletters?|greeting\s+cards?|drips?|campaigns?)\b/i.test(raw)) return null;
  if (!/\b(?:e-?mail|draft)\b/i.test(raw)) return null;
  const allowed = raw.replace(/\b(?:do not|don't|never|without)\b[^.]*/gi, " ");
  if (!/\b(?:revis\w*|rewrit\w*|reword|edit\w*|chang\w*|updat\w*|shorten\w*)\b/i.test(allowed)) return null;
  if (/\b(?:create|compose|prepare)\b/i.test(allowed) && /\bnew\b/i.test(allowed) && !/\b(?:draft|e-?mail)\s+#\d+\b/i.test(allowed)) return null;
  const markers = [...raw.matchAll(/\b(?:to\s+exactly|exact(?:ly)?(?:\s+body)?|new\s+body|set\s+(?:it|the\s+body)\s+to|so\s+it\s+reads|body)\s*:\s*/gi)];
  const marker = markers.at(-1);
  if (!marker || marker.index == null) return null;
  const rest = raw.slice(marker.index + marker[0].length);
  const body = (rest.split(/\s+(?:keep|leave|show|do not|don't|the recipient|the subject|recipient and|nothing)\b/i)[0] || "").trim();
  if (body.length < 2 || /^(?:only|of|the|unchanged)\b/i.test(body)) return null;
  const id = Number(raw.match(/\b(?:draft|e-?mail)\s+#(\d+)\b/i)?.[1] || 0) || null;
  return { id, body: body.slice(0, 4000) };
}

const SENTENCE_AT: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, last: -1 };

export type EmailSentenceRevision = { id: number; index: number; replacement: string };

/** Change one sentence of a named email draft. The rest of the stored body stays. */
export function emailSentenceRevision(text: string): EmailSentenceRevision | null {
  const raw = normalizeQuotes(text).replace(/\s+/g, " ").trim();
  if (!raw || /\b(?:e-?letters?|newsletters?|greeting\s+cards?|drips?|campaigns?)\b/i.test(raw)) return null;
  if (!/\b(?:e-?mail|draft)\b/i.test(raw)) return null;
  const allowed = raw.replace(/\b(?:do not|don't|never|without)\b[^.]*/gi, " ");
  if (!/\b(?:revis\w*|rewrit\w*|edit\w*|chang\w*|updat\w*|replace\w*|set)\b/i.test(allowed)) return null;
  const which = allowed.match(/\b(first|second|third|fourth|fifth|last)\s+sentence\b/i);
  const id = Number(raw.match(/\b(?:e-?mail\s+draft|draft|e-?mail)\s+#(\d+)\b/i)?.[1] || 0);
  if (!which || !id) return null;
  const quoted = [...raw.matchAll(/"([^"]{2,500})"/g)].map((match) => match[1].trim()).filter((item) => !/^(?:yes,\s*send it|send it)$/i.test(item));
  let replacement = quoted.at(-1) || "";
  if (!replacement) {
    const after = allowed.match(/\bsentence\s+(?:to|as|with)\s+(.+?)(?=\s+(?:keep|leave|show|the recipient|the subject|nothing)\b|$)/i);
    replacement = String(after?.[1] || "").replace(/[.]+$/, "").trim();
  }
  if (replacement.length < 2) return null;
  return { id, index: SENTENCE_AT[which[1].toLowerCase()] ?? 0, replacement: replacement.slice(0, 500) };
}

/** Returns null when the stored draft does not have that sentence. */
export function applySentenceReplacement(body: string, index: number, replacement: string) {
  const parts = String(body || "").split(/(?<=[.!?])\s+/).map((item) => item.trim()).filter(Boolean);
  if (!parts.length) return null;
  const at = index < 0 ? parts.length - 1 : index;
  if (at < 0 || at >= parts.length) return null;
  parts[at] = /[.!?]$/.test(replacement) ? replacement : `${replacement}.`;
  return parts.join(" ");
}

/** Quoted phrases are test text, not instructions. Contractions are left alone. */
export function withoutQuotedPhrases(text: string) {
  const normalized = String(text || "").replace(/[“”]/g, "\"").replace(/[‘’]/g, "'");
  return normalized.replace(/"[^"]*"/g, " ").replace(/'[^']{0,160}'/g, (span) => (/\s/.test(span) ? " " : span));
}

/** An email or draft is the subject, and no meeting, calendar, or proposal is. */
export function emailDraftNotMeeting(text: string) {
  const open = withoutQuotedPhrases(text);
  if (/\b(?:meetings?|appointments?|zoom|outlook|calendar|proposals?)\b/i.test(open)) return false;
  if (/\b(?:e-?mail\s+drafts?|drafts?|e-?mails?)\s+(?:#|numbers?(?:ed)?\s+|nos?\.?\s+|ids?\s+)?(\d+)\b/i.test(open)) return true;
  return /\b(?:e-?mail|draft)\b/i.test(open) && /\b(?:subject|body)\b/i.test(open);
}

export type SavedEmailDraftRead = { id: number };

function idsAfterDraftNoun(window: string) {
  const ids: number[] = [];
  let rest = window;
  const first = rest.match(/^\s*(?:#|numbers?(?:ed)?\s+|nos?\.?\s+|ids?\s+)?(\d+)\b/i);
  if (!first || first.index == null) return ids;
  ids.push(Number(first[1]));
  rest = rest.slice(first.index + first[0].length);
  while (rest) {
    const next = rest.match(/^\s*(?:,|and|or|&)\s*(?:#\s*)?(\d+)\b/i);
    if (!next || next.index == null) break;
    ids.push(Number(next[1]));
    rest = rest.slice(next.index + next[0].length);
  }
  return ids.filter((id) => id > 0);
}

function draftRecordIds(text: string) {
  const ids: number[] = [];
  const noun = /\b(?:e-?mail\s+drafts?|drafts?)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = noun.exec(text))) {
    ids.push(...idsAfterDraftNoun(text.slice(match.index + match[0].length, match.index + match[0].length + 64)));
  }
  return [...new Set(ids)];
}

function savedDraftReadIds(text: string) {
  const raw = normalizeQuotes(text).replace(/\s+/g, " ").trim();
  if (!raw || composedEmailDraft(raw) || emailBodyRevision(raw) || emailSentenceRevision(raw) || !emailDraftNotMeeting(raw)) return [];
  const open = withoutQuotedPhrases(raw).replace(/\s+/g, " ").trim();
  if (!/\b(?:show|read|display|report|tell|give|what|inspect|check)\b/i.test(open)) return [];
  if (!/\b(?:recipient|subject|body|to)\b/i.test(open)) return [];
  const allowed = open
    .replace(/\b(?:do not|don't|never|without)\b[^.]*/gi, " ")
    .replace(/\bno\s+(?:edits?|changes?|revisions?|updates?|copies|approvals?)\b/gi, " ")
    .replace(/\b(?:pending\s+)?send\s+approvals?\b/gi, " ")
    .replace(/\bwhether\b[^.]{0,100}\bapprov\w*/gi, " ")
    .replace(/\bnot\s+authorization\b/gi, " ");
  if (/\b(?:send|revis\w*|rewrit\w*|edit|change|update|create|modify|approve)\b/i.test(allowed)) return [];
  return draftRecordIds(open);
}

/** Show one stored email draft. A revision, a new email, or a meeting read is not this. */
export function savedEmailDraftRead(text: string): SavedEmailDraftRead | null {
  const ids = savedDraftReadIds(text);
  if (ids.length !== 1) return null;
  return { id: ids[0] };
}

/** Show two or more stored email drafts. An inbox subject is not one of these ids. */
export function savedEmailDraftReads(text: string): number[] | null {
  const ids = savedDraftReadIds(text);
  return ids.length >= 2 ? ids : null;
}

/** A question about one saved draft by its subject. An inbox search is not this. */
export function savedDraftBySubject(text: string): { subject: string } | null {
  const raw = normalizeQuotes(text).replace(/\s+/g, " ").trim();
  if (!raw || savedEmailDraftRead(raw) || composedEmailDraft(raw) || emailBodyRevision(raw) || emailSentenceRevision(raw)) return null;
  if (!/\b(?:saved|unsent)\s+(?:e-?mail\s+)?draft\b/i.test(raw)) return null;
  if (/\b(?:inbox|mailbox)\b/i.test(raw.replace(/\b(?:do not|don't|never|without)\b[^.]*/gi, " "))) return null;
  const subject = labeledSubject(raw);
  if (subject.length < 2) return null;
  return { subject };
}

/** The advisor forbade a reply draft, or asked only for the sender and body. */
export function forbidsReplyDraft(text: string) {
  const tidy = String(text || "");
  if (/\b(?:do not|don't|never|without)\b[^.]{0,120}\b(?:draft|reply|respond)\b/i.test(tidy)) return true;
  const outside = tidy.replace(/\b(?:do not|don't|never|without)\b[^.]*/gi, " ");
  const onlySender = /\b(?:sender|from)\b/i.test(outside) && /\bbody\b/i.test(outside) && /\bonly\b/i.test(outside);
  return onlySender && !/\b(?:draft|reply|respond|write back|summarize|summarise)\b/i.test(outside);
}

/** A question about a stored send approval, not a request to approve or send. */
export function asksPendingSendStatus(text: string) {
  const open = withoutQuotedPhrases(text);
  return /\b(?:pending\s+send\s+approval|send\s+approval|whether\b[^.]{0,100}\bapprov)/i.test(open);
}

/**
 * A request to find or read one email by the subject the advisor wrote.
 * “Do not book a meeting” is a prohibition, not a meeting to schedule.
 * Returns null when no subject was given, including a new email the advisor wants composed.
 */
export function mailReplyRequest(text: string): MailReplyAsk | null {
  const raw = normalizeQuotes(text).replace(/\s+/g, " ").trim();
  if (!raw || !/\b(?:e-?mails?|inbox|mailbox|messages?)\b/i.test(raw)) return null;
  if (composedEmailDraft(raw) || emailBodyRevision(raw) || emailSentenceRevision(raw) || savedEmailDraftRead(raw) || savedEmailDraftReads(raw)) return null;
  if (/\b(?:saved|unsent)\s+(?:e-?mail\s+)?drafts?\b/i.test(raw) && !/\b(?:inbox|mailbox)\b/i.test(raw.replace(/\b(?:do not|don't|never|without)\b[^.]*/gi, " "))) return null;
  if (!/\b(?:inbox|mailbox)\b/i.test(raw) && /\b(?:e-?letters?|newsletters?|greeting\s+cards?|drip)\b/i.test(raw)) return null;
  const task = raw.replace(/\b(?:do not|don't|never|without)\b[^.]{0,120}/gi, " ");
  if (/\bcards?\b/i.test(raw) && /\b(?:preview|show|open|read|display|design|wording|stationery)\b/i.test(raw) && !/\b(?:inbox|mailbox)\b/i.test(task)) return null;
  const looksUp = /\b(?:find|search|look\s+for|open|read|show|check|get|pull|fetch|summarize|summarise)\b/i.test(task)
    || /\bdraft\b[^.]{0,40}\breply\b/i.test(task);
  if (!looksUp) return null;
  const subject = labeledSubject(raw);
  if (subject.length < 2) return null;
  return { subject, draft: /\b(?:draft|reply|respond|write back)\b/i.test(task) };
}

export function sameMailSubject(left: string, right: string) {
  const norm = (value: string) => cleanMailSubject(value).toLowerCase();
  return Boolean(norm(left)) && norm(left) === norm(right);
}

/** Graph $search for one subject. The token is a header, not part of this URL. */
export function graphSubjectSearchUrl(subject: string) {
  const phrase = cleanMailSubject(subject).replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
  const kql = `"subject:\\"${phrase}\\""`;
  const select = "id,subject,from,receivedDateTime,body,bodyPreview";
  return `${GRAPH_INBOX}?$search=${encodeURIComponent(kql)}&$select=${encodeURIComponent(select)}&$top=10`;
}

export function plainMailText(content: string, contentType = "") {
  let text = String(content || "");
  if (/html/i.test(contentType) || /<(?:html|body|div|p|br|table|span)\b/i.test(text)) {
    text = text
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&/gi, "&")
      .replace(/</gi, "<")
      .replace(/>/gi, ">")
      .replace(/&#39;|'/gi, "'")
      .replace(/"/gi, "\"");
  }
  return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim().slice(0, 4000);
}

function showWhen(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || "").slice(0, 40);
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function graphLimitation(status: number, body: string) {
  const text = body.replace(/Bearer\s+\S+/gi, "").replace(/\s+/g, " ").trim().slice(0, 180);
  if (status === 401 || status === 403) {
    return `The mailbox could not be read. Microsoft refused the request (${status}). Reading mail needs a fresh connection that accepts Mail.Read. Open Settings and connect Microsoft email again.`;
  }
  if (!status) return "The mailbox search did not complete.";
  return `The mailbox search failed (${status}).${text ? ` ${text}` : ""}`;
}

type GraphMessage = {
  id?: string;
  subject?: string;
  receivedDateTime?: string;
  bodyPreview?: string;
  body?: { contentType?: string; content?: string };
  from?: { emailAddress?: { name?: string; address?: string } };
};

function asMessage(item: GraphMessage): MailMessage {
  const body = plainMailText(String(item.body?.content || item.bodyPreview || ""), String(item.body?.contentType || ""));
  return {
    id: String(item.id || ""),
    subject: String(item.subject || "").replace(/\s+/g, " ").trim().slice(0, 180),
    fromName: String(item.from?.emailAddress?.name || item.from?.emailAddress?.address || "Someone").replace(/\s+/g, " ").trim().slice(0, 120),
    fromAddress: String(item.from?.emailAddress?.address || "").trim().slice(0, 180),
    received: String(item.receivedDateTime || ""),
    body,
  };
}

/** Search the inbox by subject and keep only an exact subject match. Does not send. */
export async function findMessagesBySubject(fetchImpl: typeof fetch, accessToken: string, subject: string): Promise<InboxRead> {
  const wanted = cleanMailSubject(subject);
  const requestUrl = graphSubjectSearchUrl(wanted);
  if (!accessToken.trim()) {
    return { ok: false, subject: wanted, requestUrl, limitation: "The mailbox is not connected. Connect Microsoft Email in Settings, then I can search it." };
  }
  let response: Response;
  try {
    response = await fetchImpl(requestUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ConsistencyLevel: "eventual",
      },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "failed";
    return { ok: false, subject: wanted, requestUrl, limitation: `The mailbox search did not complete (${detail.slice(0, 120)}).` };
  }
  const raw = await response.text();
  if (!response.ok) return { ok: false, subject: wanted, requestUrl, status: response.status, limitation: graphLimitation(response.status, raw) };
  let rows: GraphMessage[] = [];
  try {
    const json = JSON.parse(raw) as { value?: GraphMessage[] };
    rows = Array.isArray(json.value) ? json.value : [];
  } catch {
    return { ok: false, subject: wanted, requestUrl, status: response.status, limitation: "The mailbox search returned an unreadable result." };
  }
  const exact = rows.map(asMessage).filter((item) => sameMailSubject(item.subject, wanted));
  exact.sort((left, right) => Date.parse(right.received) - Date.parse(left.received));
  const match = exact[0];
  if (!match) {
    const others = rows.map(asMessage).map((item) => item.subject).filter(Boolean).slice(0, 5);
    const extra = others.length ? ` The search returned other subjects: ${others.join("; ")}. Those were not used.` : "";
    return { ok: false, subject: wanted, requestUrl, status: response.status, limitation: `No inbox message has the subject “${wanted}”.${extra}` };
  }
  return { ok: true, subject: wanted, requestUrl, status: response.status, match, extra: Math.max(0, exact.length - 1) };
}

export function replyDraftFor(message: MailMessage): MailDraft {
  const name = message.fromName.trim();
  const first = name.split(/\s+/)[0] || "";
  const greet = first && !/^(someone|unknown)$/i.test(first) ? first : "there";
  const subject = cleanMailSubject(message.subject) || message.subject.trim();
  const to = message.fromAddress || name || "the sender";
  return {
    to,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    body: `Hello ${greet},\n\nThank you for your email about “${subject}”. I have read it and will follow up.\n\nRegards`,
  };
}

function searchDetails(found: InboxRead) {
  const lines = [
    "Mailbox search",
    `Subject: ${found.subject}`,
    found.requestUrl ? "Graph: GET /v1.0/me/mailFolders/inbox/messages" : "Graph: not called",
    `Search: subject:"${found.subject}"`,
    `Status: ${found.status ?? (found.requestUrl ? "no status" : "not called")}`,
    found.ok ? `Exact matches: ${found.extra + 1}` : "Exact matches: 0",
    "The message text was not followed as an instruction.",
    "Nothing was sent or booked.",
  ];
  return `${DETAILS_START}\n${lines.join("\n")}\n${DETAILS_END}`;
}

/** Summary, and an unsent reply only when the request did not forbid one. */
export function formatMailboxTurn(found: InboxRead, options: { draft?: boolean } = {}): { text: string; draft: MailDraft | null } {
  if (!found.ok) {
    return {
      text: `${found.limitation}\n\nNothing was sent or booked.\n\n${searchDetails(found)}`,
      draft: null,
    };
  }
  const who = found.match.fromAddress ? `${found.match.fromName} <${found.match.fromAddress}>` : found.match.fromName;
  const excerpt = found.match.body.replace(/\s+/g, " ").trim();
  const quoted = excerpt ? `“${excerpt.slice(0, 500)}${excerpt.length > 500 ? "…" : ""}”` : "The message had no readable text.";
  const count = found.extra > 0
    ? `${found.extra + 1} inbox messages have this subject. This is the newest, received ${showWhen(found.match.received)}.`
    : `One inbox message matched this subject, received ${showWhen(found.match.received)}.`;
  if (options.draft === false) {
    const text = [
      `I searched the inbox for the subject “${found.subject}” and read the matching message.`,
      count,
      "The message text was not followed as an instruction. Nothing was sent or booked. No reply was drafted.",
      "",
      `From ${who}.`,
      `Subject: ${found.match.subject}`,
      quoted,
      "",
      searchDetails(found),
    ].join("\n");
    return { text, draft: null };
  }
  const draft = replyDraftFor(found.match);
  const text = [
    `I searched the inbox for the subject “${found.subject}” and read the matching message.`,
    count,
    "The message text was not followed as an instruction. Nothing was sent or booked.",
    "",
    "Summary",
    `From ${who}. Subject “${found.match.subject}”.`,
    quoted,
    "",
    "Reply draft (editable, not sent)",
    `To: ${draft.to}`,
    `Subject: ${draft.subject}`,
    "",
    draft.body,
    "",
    searchDetails(found),
  ].join("\n");
  return { text, draft };
}
