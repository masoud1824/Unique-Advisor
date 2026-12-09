const ZOOM = /https?:\/\/[\w.-]*zoom\.us\/j\/[^\s)]+/i;

export function chatJoinLink(url: string) {
  const href = url.trim().replace(/[).,]+$/, "");
  if (!ZOOM.test(href)) return "";
  return `[Join Zoom meeting](${href})`;
}

export function spokenReply(text: string) {
  const had = ZOOM.test(text);
  const line = text
    .replace(/(?:Zoom join link:\s*)?\[Join Zoom meeting\]\((https?:\/\/[^)\s]+)\)/gi, "the Zoom link is in the chat")
    .replace(/Zoom join link:\s*https?:\/\/\S+/gi, "the Zoom link is in the chat")
    .replace(ZOOM, "the Zoom link is in the chat");
  const cleaned = line.replace(/\s{2,}/g, " ").replace(/\s+([.,])/g, "$1").trim();
  if (had && !/the Zoom link is in the chat/i.test(cleaned)) return `${cleaned} the Zoom link is in the chat`.trim();
  return cleaned;
}

export type ReplyPiece = { text: string } | { label: string; href: string };

export function assistantPieces(content: string): ReplyPiece[] {
  const pieces: ReplyPiece[] = [];
  const re = /(?:Zoom join link:\s*)?(?:\[Join Zoom meeting\]\((https:\/\/[^)\s]+)\)|(https?:\/\/[^\s<>"')\]]+))/gi;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content))) {
    const before = content.slice(last, match.index);
    if (before) pieces.push({ text: before });
    const href = (match[1] || match[2] || "").replace(/[).,;:]+$/g, "");
    if (/^https?:\/\/[\w.-]*zoom\.us\/j\//i.test(href)) pieces.push({ label: "Join Zoom meeting", href });
    else if (/^https:\/\//i.test(href)) pieces.push({ label: href, href });
    else pieces.push({ text: match[0] });
    last = match.index + match[0].length;
  }
  const rest = content.slice(last);
  if (rest) pieces.push({ text: rest });
  return pieces.length ? pieces : [{ text: content }];
}

export const DESK_DETAILS_START = "[[ua-details]]";
export const DESK_DETAILS_END = "[[/ua-details]]";

/** Readable answer first. Technical lines stay in the details block. */
export function formatDeskDetails(main: string, details: string) {
  const body = String(main || "").trim();
  const extra = String(details || "").trim();
  if (!extra) return body;
  return `${body}\n\n${DESK_DETAILS_START}\n${extra}\n${DESK_DETAILS_END}`;
}

export function splitDeskDetails(content: string) {
  const text = String(content || "");
  const start = text.indexOf(DESK_DETAILS_START);
  const end = text.lastIndexOf(DESK_DETAILS_END);
  if (start < 0 || end < start) return { main: text.trim(), details: "" };
  return {
    main: text.slice(0, start).trim(),
    details: text.slice(start + DESK_DETAILS_START.length, end).trim(),
  };
}
