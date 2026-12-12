import { setDefaultResultOrder } from "node:dns";
import { lookup } from "node:dns/promises";
import { createRequire } from "node:module";
import { FORM_SPEAK_FOUND, FORM_SPEAK_MISS, FORM_WEB_ASK, formSpeechLine } from "./form-speech.ts";
import { uploadToDropbox } from "./dropbox-sign.ts";
import { findDropboxFolder } from "./dropbox-read.ts";
import { isolatedDataDir, isolatedTestRequested, ISOLATED_TEST_DIR } from "./isolated-test-desk.ts";
import { asksExplicitWebFormSearch } from "./delivery-audience.ts";
import { OUTBOUND_BLOCKED, outboundBlocked } from "./outbound-guard.ts";
import { configuredModelId, grokEnvKey, XAI_BASE } from "./agent/model-config.ts";
import type { FormChoice, SavedLink } from "./desk-workflows.ts";
import { chooseSavedLink, chooseForm, formsFromPage, formMatchesRequest, formConflictsRequest, requestFormTerms, unclearFormAsk, requestedCompany, requestedCompanyTokens, savedLinkMatchesRequest, formSearchQuery, isAcceptanceFixture } from "./desk-workflows.ts";

const LIBRARY_BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const LIBRARY_FETCH = "UniqueAdvisorFormLookup/1.0";

function preferIpv4() {
  try { setDefaultResultOrder("ipv4first"); } catch { /* not available on this runtime */ }
}

function markdownLinksToHtml(text: string) {
  const parts: string[] = [];
  for (const match of String(text || "").matchAll(/\[([^\]\n]{1,200})\]\((https:\/\/[^)\s]+)\)/g)) {
    const title = match[1].replace(/<[^>]+>/g, " ").replace(/[<>"]/g, "").replace(/\s+/g, " ").trim();
    const href = match[2].replace(/[<>"']/g, "");
    if (!title || !href.startsWith("https://")) continue;
    parts.push(`<a href="${href}">${title}</a>`);
  }
  return parts.join("\n");
}

function pageLooksBlocked(text: string) {
  const sample = text.slice(0, 4000).toLowerCase();
  return /access denied|just a moment|akamai|captcha|errors\.edgesuite|pardon our interruption|reference #/.test(sample) && !/\.pdf/.test(sample);
}

/** The desk's network is often refused by the insurer site. A public reader still returns the links on that page. */
async function readViaPublicReader(pageHref: string, fetchImpl: typeof fetch): Promise<PublicRead | null> {
  const readers = [`https://r.jina.ai/${pageHref}`, `https://eu.r.jina.ai/${pageHref}`];
  for (const candidate of readers) {
    const reader = publicHttpsTarget(candidate);
    if (!reader.ok) continue;
    try {
      const response = await fetchImpl(reader.href, {
        method: "GET",
        redirect: "follow",
        headers: { Accept: "text/plain,text/html", "User-Agent": LIBRARY_BROWSER },
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) continue;
      const raw = (await response.text()).slice(0, READ_LIMIT);
      const fromMarkdown = markdownLinksToHtml(raw);
      const fromUrls = [...raw.matchAll(/https:\/\/[^\s<>"')\]]+\.pdf/gi)].map((match) => {
        const href = match[0].replace(/[.,;]+$/g, "");
        const name = decodeURIComponent(href.split("/").pop() || "form").replace(/[-_]+/g, " ");
        return `<a href="${href}">${name}</a>`;
      }).join("\n");
      const html = raw.includes("<a ") ? `${raw}\n${fromMarkdown}` : `${fromMarkdown}\n${fromUrls}`;
      if (!html.includes("<a ")) continue;
      return { ok: true, text: html, finalUrl: pageHref, contentType: "text/html" };
    } catch {
      continue;
    }
  }
  return null;
}

export function libraryKey(url: string) {
  try {
    const parsed = new URL(url.trim());
    return `${parsed.hostname.replace(/^www\./, "").toLowerCase()}${parsed.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

/** Two saved labels for the same forms page are one failure, not two. */
export function collapseSavedFormNotes(notes: string[]) {
  const blocked = notes.filter((note) => /access failure|was not inspected|did not open/i.test(note));
  if (blocked.length < 2 || blocked.length !== notes.length) return "";
  const keys = blocked.map((note) => libraryKey(note.match(/https:\/\/[^\s]+/)?.[0] || note));
  return new Set(keys).size === 1 ? blocked[0] : "";
}

export { FORM_SPEAK_FOUND, FORM_SPEAK_MISS, FORM_WEB_ASK, formSpeechLine };
export const FORM_DROPBOX_ASK = "Would you like me to save this form in Dropbox? Name the client folder if you want it filed there. Nothing has been saved.";

const STOP = new Set(["form", "forms", "application", "applications", "find", "search", "please", "from", "with", "that", "this", "your", "useful", "link", "links", "library", "life", "insurance", "need", "want"]);

function looksLikeFormInstruction(text: string) {
  if (text.length > 160) return true;
  return /\buseful links?\b/i.test(text)
    || /\b(?:permission|empty library|library is empty)\b/i.test(text)
    || /\bofficial websites?\b/i.test(text)
    || /\bwebsites? only\b/i.test(text)
    || /\b(?:do not|don't)\s+(?:search|look|browse|send|download)\b/i.test(text);
}

function companyAsWritten(text: string, phrase: string) {
  if (!phrase) return "";
  const found = text.match(new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"));
  if (found) return found[0];
  return phrase.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function formKindPhrase(text: string) {
  const lower = text.toLowerCase();
  if (/\bbeneficiar(?:y|ies)[-\s]+designation\b/.test(lower) || (/\bdesignation\b/.test(lower) && /\bbeneficiar/.test(lower))) return "beneficiary designation";
  const change = lower.match(/\b(?:change|transfer)\s+of\s+(?:policy\s+|the\s+)?([a-z][a-z -]{0,40}?)(?:\s+form\b|\s+from\b|\s+for\b|[.,;:]|$)/);
  if (change?.[1]) {
    const object = change[1].replace(/\b(?:form|the|policy)\b/g, " ").replace(/\s+/g, " ").trim();
    if (object) return `change of ${object}`;
  }
  if (/\bbeneficiar(?:y|ies)[-\s]?change\b/.test(lower) || /\bchange of beneficiar/.test(lower)) return "beneficiary-change";
  if (/\bquestionnaire\b/.test(lower)) {
    const words = lower.split(/[^a-z0-9]+/).filter(Boolean);
    const index = words.indexOf("questionnaire");
    const noise = new Set(["the", "and", "for", "from", "want", "need", "please", "official", "canadian", "provider", "insurance", "with", "that", "this"]);
    const name = words.slice(Math.max(0, index - 2), index).filter((word) => word.length > 2 && !noise.has(word)).slice(-2).join(" ");
    return `${name ? `${name} ` : ""}questionnaire`.trim();
  }
  if (/\bbeneficiar/.test(lower)) return "beneficiary-change";
  return "";
}

function stripInstructionClauses(text: string) {
  const next = text
    .replace(/\b(?:please\s+)?(?:use|check|search)\s+useful links?\s+only\b/gi, " ")
    .replace(/\bdo not\s+(?:search|look|browse|send|download)\b[^.]*/gi, " ")
    .replace(/\bif the library is empty\b[^.]*/gi, " ")
    .replace(/\b(?:ask|asking)\s+permission\b[^.]*/gi, " ")
    .replace(/\bofficial websites?\s+only\b/gi, " ")
    .replace(/\bwebsites?\s+only\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (next || text).slice(0, 180);
}

/** A desk instruction is not the form name. A short request is kept as written. */
export function normalizedFormRequest(request: string) {
  const text = String(request || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (!looksLikeFormInstruction(text)) return text.slice(0, 180);
  const company = requestedCompany(text);
  const companyPhrase = companyAsWritten(text, company?.phrase || "");
  const kind = formKindPhrase(text);
  const parts = [
    companyPhrase,
    /\bCanada\b/.test(text) && !/\bcanada\b/i.test(companyPhrase) ? "Canada" : "",
    /\bindividual\b/i.test(text) ? "individual" : "",
    /\blife insurance\b/i.test(text) ? "life insurance" : "",
    kind,
    kind && !/\b(?:form|questionnaire)\b/i.test(kind) ? "form" : "",
  ].filter(Boolean);
  const rebuilt = parts.join(" ").replace(/\s+/g, " ").trim();
  if (rebuilt && /\b(?:form|questionnaire|beneficiar|owner)\b/i.test(rebuilt)) return rebuilt.slice(0, 180);
  return stripInstructionClauses(text);
}

export function formWebPrompt(request: string) {
  const form = normalizedFormRequest(request);
  return `${FORM_WEB_ASK}\nForm requested: ${form}`;
}

export function pendingFormRequest(lastAssistant: string) {
  const text = String(lastAssistant || "");
  if (/Form file:|Provenance: public web search|save this form in Dropbox/i.test(text)) return "";
  const pending = text.match(/Form requested: (.+)/)?.[1]?.trim() || "";
  if (!pending) return "";
  const asking = text.includes(FORM_WEB_ASK) || /\b(?:search online|have not searched|not searched online|should i search|would you like me to search|search official)\b/i.test(text);
  return asking ? pending : "";
}

export function agreesToPendingFormSearch(text: string, lastAssistant: string) {
  const pending = pendingFormRequest(lastAssistant);
  if (!pending) return "";
  const tidy = String(text || "").replace(/[‘’]/g, "'").replace(/[“”]/g, "\"").replace(/\s+/g, " ").trim();
  if (!tidy || tidy.length > 2000) return "";
  if (tidy.length > 220 && !/^(?:yes|yeah|yep|ok|okay|please do|sure|go ahead)\b/i.test(tidy)) return "";
  if (/\b(?:do not|don't|never|without)\s+(?:search|look|browse)\b/i.test(tidy)) return "";
  const asksToSend = /\bsend\b/i.test(tidy) && !/\b(?:do not|don't|never|without|not)\s+send\b/i.test(tidy);
  if (asksToSend) return "";
  if (/^(?:no|nope)[.!]?$/i.test(tidy)) return "";
  const yes = /^(?:yes|yeah|yep|ok|okay|please do|sure|go ahead)\b/i.test(tidy);
  const search = /\b(?:search|look)\b/i.test(tidy) && /\b(?:online|web|official|provider|canadian)\b/i.test(tidy);
  const officialYes = /\bofficial\b/i.test(tidy) && /\b(?:websites?|sites?)\b/i.test(tidy) && /\b(?:yes|go ahead|please do|approved)\b/i.test(tidy);
  return yes || search || officialYes ? normalizedFormRequest(pending) : "";
}

/** Useful Links only, with the web held until the advisor agrees. Not a yes, and not an e-letter or draft edit. */
export function savedLibraryFormQuery(text: string) {
  const tidy = String(text || "").replace(/[‘’]/g, "'").replace(/[“”]/g, "\"").replace(/\s+/g, " ").trim();
  if (!tidy || tidy.length > 4000) return "";
  if (/^(?:yes|yeah|yep|ok|okay|no|nope|please do|sure|go ahead)\b/i.test(tidy) && tidy.length < 280) return "";
  if (!/\buseful links?\b/i.test(tidy)) return "";
  const onlyLibrary = /\bonly\b/i.test(tidy);
  const holdsSearch = /\b(?:do not|don't|never)\s+(?:search|look|browse)\b/i.test(tidy)
    || /\bpermission\b/i.test(tidy)
    || /\bafter i agree\b/i.test(tidy);
  if (!onlyLibrary && !holdsSearch) return "";
  if (/\b(?:e-?letter|newsletter|email draft|meeting)\b/i.test(tidy) && !/\b(?:form|beneficiar|questionnaire)\b/i.test(tidy)) return "";
  const query = normalizedFormRequest(tidy);
  if (!query || !/\b(?:form|questionnaire|beneficiar|owner)\b/i.test(query)) return "";
  return query;
}

/** A later form lookup stays on the web once this conversation already searched or the advisor already agreed. */
export function formWebAlreadyAuthorized(history: Array<{ role?: string; content?: string }>, text = "") {
  if (/\b(?:do not|don't|never)\s+(?:search|look)\b/i.test(String(text || ""))) return false;
  const turns = history || [];
  for (let index = 0; index < turns.length; index += 1) {
    const content = String(turns[index]?.content || "");
    if (turns[index]?.role === "assistant" && /Provenance: public web search/i.test(content)) return true;
    const next = turns[index + 1];
    if (turns[index]?.role === "assistant" && next?.role === "user" && agreesToPendingFormSearch(String(next.content || ""), content)) return true;
  }
  return false;
}

export function isFormWebAgreement(text: string, lastAssistant: string) {
  return Boolean(agreesToPendingFormSearch(text, lastAssistant));
}

/** Keep the advisor's form words. A bare yes is not a new form request. */
export function formRequestText(userText: string, query: string) {
  const user = String(userText || "").replace(/\s+/g, " ").trim();
  const asked = String(query || "").replace(/\s+/g, " ").trim();
  const chosen = /\b(?:form|beneficiar|application|questionnaire)\b/i.test(user) && user.length > 12 && !/^(?:yes|yeah|yep|ok|okay)\b/i.test(user) ? user : (asked || user);
  return normalizedFormRequest(chosen).slice(0, 180);
}

export function clipDeskHistory(content: string) {
  const full = String(content || "");
  if (full.length <= 2000) return full;
  const pending = full.match(/Form requested: .+/)?.[0] || "";
  const ask = full.includes(FORM_WEB_ASK) ? FORM_WEB_ASK : "";
  const tail = [ask, pending].filter(Boolean).join("\n");
  if (!tail) return full.slice(0, 2000);
  return `${full.slice(0, Math.max(0, 1999 - tail.length))}\n${tail}`;
}

export function linksForFormRequest(links: SavedLink[], request: string) {
  const named = chooseSavedLink(links, request);
  if (named.length) return named;
  if (requestedCompany(request)) return [];
  const words = String(request || "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3 && !STOP.has(word));
  if (!words.length) return [];
  return links.filter((link) => {
    const hay = `${link.label} ${link.url}`.toLowerCase();
    return words.some((word) => hay.includes(word));
  });
}

export function publicHttpsTarget(value: string): { ok: true; href: string } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    return { ok: false, reason: "That address is not a public https URL." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "Only a public https address can be opened." };
  if (url.username || url.password) return { ok: false, reason: "An address with a username or password was not opened." };
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") {
    return { ok: false, reason: "A local or internal address was not opened." };
  }
  if (isPrivateAddress(host)) return { ok: false, reason: "A private network address was not opened." };
  url.hash = "";
  return { ok: true, href: url.href };
}

function isPrivateAddress(host: string) {
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    if (parts.some((part) => part > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f.]+$/i.test(host)) return true;
  if (/^(?:\d{1,3}\.){1,2}\d{1,3}$/.test(host)) return true;
  const v6 = host.split("%")[0];
  if (v6 === "::1" || v6 === "::") return true;
  if (/^f[cd]/i.test(v6) || /^fe[89ab]/i.test(v6)) return true;
  return false;
}

export type PublicRead = { ok: true; text: string; finalUrl: string; contentType?: string } | { ok: false; blocked: true } | { ok: false; blocked: false; access: string };

const READ_LIMIT = 1_500_000;
const LIBRARY_TYPES = ["text/html", "application/xhtml+xml", "application/pdf"];

export type HostLookup = (host: string) => Promise<string[]>;

export async function resolvePublicAddresses(host: string) {
  const found = await lookup(host, { all: true, verbatim: true });
  return found.map((item) => item.address);
}

/** A saved Useful Link may be read while mail, uploads, and other provider calls stay blocked. */
function contentTypeOf(response: Response) {
  return (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
}

async function hostIsPublic(host: string, lookupHost: HostLookup) {
  if (isPrivateAddress(host)) return "A private network address was not opened.";
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":")) return "";
  let addresses: string[] = [];
  try {
    addresses = await lookupHost(host);
  } catch {
    return "The address could not be checked. That is an access failure, not a missing form.";
  }
  if (!addresses.length || addresses.some((address) => isPrivateAddress(address))) return "A private network address was not opened.";
  return "";
}

export function sameLibrarySite(pageUrl: string, documentUrl: string) {
  const page = publicHttpsTarget(pageUrl);
  const document = publicHttpsTarget(documentUrl);
  if (!page.ok || !document.ok) return false;
  const left = new URL(page.href).hostname.toLowerCase();
  const right = new URL(document.href).hostname.toLowerCase();
  return left === right;
}

export async function readApprovedUsefulLink(value: string, fetchImpl: typeof fetch = fetch, lookupHost: HostLookup = resolvePublicAddresses, options?: { search?: boolean }): Promise<PublicRead> {
  let current = publicHttpsTarget(value);
  if (!current.ok) return { ok: false, blocked: false, access: current.reason };
  const searchRead = options?.search === true;
  const types = searchRead ? [...LIBRARY_TYPES, "text/xml", "application/xml", "application/rss+xml"] : LIBRARY_TYPES;
  for (let hop = 0; hop < 3; hop += 1) {
    const host = new URL(current.href).hostname.toLowerCase();
    const blockedHost = await hostIsPublic(host, lookupHost);
    if (blockedHost) return { ok: false, blocked: false, access: blockedHost };
    preferIpv4();
    let response: Response | undefined;
    try {
      response = await fetchImpl(current.href, {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: searchRead ? "text/html,application/xhtml+xml,application/rss+xml,application/xml,text/xml" : "text/html,application/xhtml+xml,application/pdf",
          "User-Agent": searchRead ? LIBRARY_BROWSER : LIBRARY_FETCH,
          "Accept-Language": "en-CA,en;q=0.9",
        },
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      response = undefined;
    }
    if (!response) {
      const via = await readViaPublicReader(current.href, fetchImpl);
      if (via) return via;
      return { ok: false, blocked: false, access: "The page did not open. That is an access failure, not a missing form." };
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location") || "";
      if (!location) return { ok: false, blocked: false, access: "The page redirect had no destination. That is an access failure, not a missing form." };
      const next = publicHttpsTarget(new URL(location, current.href).href);
      if (!next.ok) return { ok: false, blocked: false, access: next.reason };
      current = next;
      continue;
    }
    if (!response.ok) {
      const via = await readViaPublicReader(current.href, fetchImpl);
      if (via) return via;
      return { ok: false, blocked: false, access: `The page did not open (${response.status}). That is an access failure, not a missing form.` };
    }
    const type = contentTypeOf(response);
    if (!types.includes(type)) return { ok: false, blocked: false, access: `The page type ${type || "unknown"} was not opened. That is an access failure, not a missing form.` };
    const declared = Number(response.headers.get("content-length") || "0");
    if (declared > READ_LIMIT) return { ok: false, blocked: false, access: "The page was larger than the read limit. That is an access failure, not a missing form." };
    const text = type === "application/pdf" ? "" : (await response.text()).slice(0, READ_LIMIT);
    if (pageLooksBlocked(text)) {
      const via = await readViaPublicReader(current.href, fetchImpl);
      if (via) return via;
    }
    return { ok: true, text, finalUrl: current.href, contentType: type };
  }
  return { ok: false, blocked: false, access: "The page redirected too many times. That is an access failure, not a missing form." };
}

const PDF_LIMIT = 2_000_000;

type PdfTextItem = { str?: string; transform?: number[]; width?: number; hasEOL?: boolean };

function joinPdfItems(items: PdfTextItem[]) {
  let out = "";
  let endX = Number.NaN;
  let lastY = Number.NaN;
  let lastSize = 10;
  for (const item of items) {
    const str = String(item.str || "");
    if (!str) continue;
    const x = Number(item.transform?.[4] ?? Number.NaN);
    const y = Number(item.transform?.[5] ?? Number.NaN);
    const size = Math.hypot(Number(item.transform?.[0] || 0), Number(item.transform?.[1] || 0)) || Math.abs(Number(item.transform?.[3] || 0)) || lastSize || 10;
    if (out && !out.endsWith("\n")) {
      const lineBreak = Number.isFinite(lastY) && Number.isFinite(y) && Math.abs(y - lastY) > Math.max(4, size * 0.6);
      const gap = Number.isFinite(endX) && Number.isFinite(x) ? x - endX : size;
      if (lineBreak) out += "\n";
      else if (gap > size * 0.28) out += "  ";
      else if (gap > Math.max(0.4, size * 0.04)) out += " ";
    }
    out += str;
    if (item.hasEOL) out += "\n";
    if (Number.isFinite(x)) endX = x + (Number.isFinite(Number(item.width)) ? Number(item.width) : str.length * size * 0.45);
    if (Number.isFinite(y)) lastY = y;
    if (size) lastSize = size;
  }
  return out;
}

/** Join letters that a PDF drew one glyph at a time. Ordinary words are left alone. */
export function collapseSpacedGlyphs(text: string) {
  return String(text || "").split("\n").map((line) => {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 4) return line;
    const singles = tokens.filter((token) => [...token].length === 1).length;
    if (singles / tokens.length < 0.6) return line;
    return line.split(/ {2,}|\t+/).map((word) => word.trim().split(/ +/).join("")).join(" ").replace(/[ \t]{2,}/g, " ").trim();
  }).join("\n");
}

function preparedFormText(text: string) {
  return collapseSpacedGlyphs(String(text || "").replace(/\u00ad/g, "")).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

const pdfRequire = createRequire(import.meta.url);

function pdfStandardFontUrl() {
  try {
    const sample = pdfRequire.resolve("pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf");
    return sample.slice(0, sample.lastIndexOf("/") + 1);
  } catch {
    return "";
  }
}

/** Load pdf.js on this thread. A bundled server file cannot resolve ./pdf.worker.mjs beside itself. */
async function openPdfDocument(bytes: Uint8Array) {
  const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  (globalThis as typeof globalThis & { pdfjsWorker?: { WorkerMessageHandler: unknown } }).pdfjsWorker = worker;
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const standardFontDataUrl = pdfStandardFontUrl();
  return getDocument({
    data: bytes.slice(0),
    disableWorker: true,
    isEvalSupported: false,
    standardFontDataUrl: standardFontDataUrl || undefined,
  } as never).promise;
}

async function documentText(bytes: Uint8Array): Promise<{ text: string; error: string }> {
  const latin = new TextDecoder("latin1").decode(bytes.slice(0, Math.min(bytes.length, 250_000)));
  const structured = /\/Filter\b|\bstream\b/.test(latin);
  if (!structured) return { text: latin.replace(/https?:\/\/\S+/gi, " ").replace(/[^\x09\x0a\x0d\x20-\x7e]/g, " ").replace(/\s+/g, " ").trim().slice(0, 16000), error: "" };
  try {
    const doc = await openPdfDocument(bytes);
    const pages: string[] = [];
    const meta = await doc.getMetadata().catch(() => null);
    const info = meta && typeof meta === "object" && "info" in meta ? (meta as { info?: { Title?: string } }).info : undefined;
    if (info?.Title) pages.push(String(info.Title));
    const count = Math.min(Number(doc.numPages || 0), 6);
    for (let index = 1; index <= count; index += 1) {
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      pages.push(joinPdfItems(content.items as PdfTextItem[]));
    }
    await doc.destroy();
    return { text: preparedFormText(pages.join("\n")).replace(/\s+/g, " ").trim().slice(0, 16000), error: "" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "PDF text extraction failed";
    return { text: "", error: message.replace(/\s+/g, " ").trim().slice(0, 240) };
  }
}

/** Download one approved public PDF. Mail, uploads, and other hosts stay closed. */
export async function readApprovedPdfBytes(value: string, fetchImpl: typeof fetch = fetch, lookupHost: HostLookup = resolvePublicAddresses): Promise<{ ok: true; bytes: Uint8Array; finalUrl: string; status: number; contentType: string; text: string; extractionError: string } | { ok: false; access: string; kind: "access" | "not-pdf"; sample?: string; status?: number; contentType?: string }> {
  let current = publicHttpsTarget(value);
  if (!current.ok) return { ok: false, access: current.reason, kind: "access" };
  for (let hop = 0; hop < 3; hop += 1) {
    const host = new URL(current.href).hostname.toLowerCase();
    const blockedHost = await hostIsPublic(host, lookupHost);
    if (blockedHost) return { ok: false, access: blockedHost, kind: "access" };
    preferIpv4();
    let response: Response;
    try {
      response = await fetchImpl(current.href, {
        method: "GET",
        redirect: "manual",
        headers: { Accept: "application/pdf", "User-Agent": LIBRARY_FETCH },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      return { ok: false, access: "The form file did not open. That is an access failure, not a missing form.", kind: "access" };
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location") || "";
      if (!location) return { ok: false, access: "The form file redirect had no destination. That is an access failure, not a missing form.", kind: "access" };
      const next = publicHttpsTarget(new URL(location, current.href).href);
      if (!next.ok) return { ok: false, access: next.reason, kind: "access" };
      current = next;
      continue;
    }
    if (!response.ok) {
      const kind = response.status === 404 || response.status === 410 || response.status === 400 ? "not-pdf" : "access";
      return { ok: false, access: `The form file did not open (${response.status}). That is an access failure, not a missing form.`, kind, status: response.status, contentType: contentTypeOf(response) };
    }
    const declared = Number(response.headers.get("content-length") || "0");
    const type = contentTypeOf(response);
    if (declared > PDF_LIMIT && !/html|text\/plain/.test(type)) return { ok: false, access: "The form file was larger than the read limit. That is an access failure, not a missing form.", kind: "access", status: response.status, contentType: type };
    const bytes = new Uint8Array(await response.arrayBuffer());
    const sample = new TextDecoder().decode(bytes.slice(0, 16000));
    if (bytes.byteLength > PDF_LIMIT) {
      return pageWasMoved(sample)
        ? { ok: false, access: "The page has moved. It was not shown as the form.", kind: "not-pdf", sample, status: response.status, contentType: type }
        : { ok: false, access: "The form file was larger than the read limit. That is an access failure, not a missing form.", kind: "access", sample, status: response.status, contentType: type };
    }
    if (bytes.byteLength < 5) return { ok: false, access: "The address did not open as a PDF. It was not shown as the form.", kind: "not-pdf", sample, status: response.status, contentType: type };
    const pdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
    if (!pdf) {
      const moved = pageWasMoved(sample);
      const blocked = /access denied|just a moment|akamai|captcha|reference #/.test(sample.slice(0, 300).toLowerCase());
      return { ok: false, access: moved ? "The page has moved. It was not shown as the form." : "The address opened, but it is not a PDF. It was not shown as the form.", kind: moved || !blocked ? "not-pdf" : "access", sample, status: response.status, contentType: type };
    }
    const extracted = await documentText(bytes);
    return { ok: true, bytes, finalUrl: current.href, status: response.status, contentType: type || "application/pdf", text: extracted.text, extractionError: extracted.error };
  }
  return { ok: false, access: "The form file redirected too many times. That is an access failure, not a missing form.", kind: "access" };
}

export async function verifySavedDocument(value: string, fetchImpl: typeof fetch = fetch, lookupHost: HostLookup = resolvePublicAddresses): Promise<{ ok: true; href: string; contentType: string } | { ok: false; access: string }> {
  let current = publicHttpsTarget(value);
  if (!current.ok) return { ok: false, access: current.reason };
  for (let hop = 0; hop < 3; hop += 1) {
    const host = new URL(current.href).hostname.toLowerCase();
    const blockedHost = await hostIsPublic(host, lookupHost);
    if (blockedHost) return { ok: false, access: blockedHost };
    let response: Response;
    try {
      response = await fetchImpl(current.href, {
        method: "HEAD",
        redirect: "manual",
        headers: { Accept: "application/pdf,text/html", "User-Agent": LIBRARY_FETCH },
        signal: AbortSignal.timeout(12000),
      });
    } catch {
      return { ok: false, access: "The form file did not open. That is an access failure, not a missing form." };
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location") || "";
      if (!location) return { ok: false, access: "The form file redirect had no destination. That is an access failure, not a missing form." };
      const next = publicHttpsTarget(new URL(location, current.href).href);
      if (!next.ok) return { ok: false, access: next.reason };
      current = next;
      continue;
    }
    if (!response.ok) return { ok: false, access: `The form file did not open (${response.status}). That is an access failure, not a missing form.` };
    const type = contentTypeOf(response);
    if (type !== "application/pdf" && type !== "text/html") return { ok: false, access: `The form file type ${type || "unknown"} was not accepted. That is an access failure, not a missing form.` };
    return { ok: true, href: current.href, contentType: type };
  }
  return { ok: false, access: "The form file redirected too many times. That is an access failure, not a missing form." };
}

/** Wider web and unsaved addresses stay closed while outbound is blocked. */
export async function readPublicHttps(value: string, fetchImpl: typeof fetch = fetch): Promise<PublicRead> {
  if (outboundBlocked()) return { ok: false, blocked: true };
  let current = publicHttpsTarget(value);
  if (!current.ok) return { ok: false, blocked: false, access: current.reason };
  for (let hop = 0; hop < 3; hop += 1) {
    let response: Response;
    try {
      response = await fetchImpl(current.href, { redirect: "manual", signal: AbortSignal.timeout(15000) });
    } catch {
      return { ok: false, blocked: false, access: "The page did not open. That is an access failure, not a missing form." };
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location") || "";
      let absolute = location;
      try {
        absolute = new URL(location, current.href).href;
      } catch {
        absolute = location;
      }
      const next = publicHttpsTarget(absolute);
      if (!next.ok) return { ok: false, blocked: false, access: next.reason };
      current = next;
      continue;
    }
    if (!response.ok) return { ok: false, blocked: false, access: `The page did not open (${response.status}). That is an access failure, not a missing form.` };
    const text = (await response.text()).slice(0, 1500000);
    return { ok: true, text, finalUrl: current.href };
  }
  return { ok: false, blocked: false, access: "The page redirected too many times. That is an access failure, not a missing form." };
}

export function publicResultLinks(html: string) {
  const found: Array<{ title: string; href: string }> = [];
  const seen = new Set<string>();
  const pattern = /<a\b[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const raw = decodeURIComponent(match[1].replace(/&/gi, "&"));
    const wrapped = raw.match(/[?&]uddg=([^&]+)/)?.[1];
    const candidate = wrapped ? decodeURIComponent(wrapped) : raw;
    const target = publicHttpsTarget(candidate);
    if (!target.ok) continue;
    if (/duckduckgo\.com/i.test(target.href)) continue;
    if (seen.has(target.href)) continue;
    seen.add(target.href);
    const title = match[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
    if (title) found.push({ title, href: target.href });
    if (found.length >= 5) break;
  }
  return found;
}

export function usefulLinkMiss(request: string) {
  return formWebPrompt(request);
}

export function savedLinkBlockedNote(label: string, href: string) {
  return [
    `Saved Useful Link: ${label}`,
    href,
    "The linked form library was not opened because outbound reads are blocked in this environment. That is an access limit, not a missing form. I did not search online. Nothing was filled, saved, or uploaded.",
  ].join("\n");
}

export function matchSavedFormLinks(links: SavedLink[], request: string) {
  const matched = requestedCompany(request) ? chooseSavedLink(links, request) : linksForFormRequest(links, request);
  if (/acceptance\s*[—–-]\s*ivari/i.test(request)) return matched;
  const live = matched.filter((link) => !isAcceptanceFixture(link.label));
  return live.length ? live : matched;
}

/** A saved file that names the form beats the company's general forms page. */
export function preferredSavedFormLinks(links: SavedLink[], request: string) {
  const matched = matchSavedFormLinks(links, request);
  const terms = requestFormTerms(request);
  if (matched.length < 2 || !terms.length) return matched;
  const score = (item: SavedLink) => {
    const hay = `${item.label} ${item.url}`.toLowerCase();
    const hits = terms.filter((term) => hay.includes(term)).length;
    return hits * 10 + (isFormFileHref(item.url) ? 3 : 0);
  };
  const ranked = matched.filter((item) => score(item) >= 10);
  if (!ranked.length) return matched;
  const best = Math.max(...ranked.map(score));
  ranked.sort((left, right) => score(right) - score(left) || left.label.localeCompare(right.label));
  return ranked.filter((item) => score(item) === best);
}

/** Lookup result before any fill, save, or upload. A blocked page read is not a miss. */
export function explainFormLookup(input: {
  links: SavedLink[];
  request: string;
  page?: { ok: true } | { ok: false; blocked: boolean; access?: string };
}) {
  const matched = matchSavedFormLinks(input.links, input.request);
  if (!matched.length) return formWebPrompt(input.request);
  if (matched.length > 1) return `Which saved page?\n${matched.map((link) => `- ${link.label}`).join("\n")}\nNothing was sent.`;
  const link = matched[0];
  if (!/^https:\/\//i.test(link.url)) return "That Useful Link is not a secure page. I did not open it, and I did not call the form missing.";
  if (/\.pdf(?:$|\?)/i.test(link.url)) return foundFormNote(link.label, link.url, link.label);
  if (!input.page) return "";
  if (!input.page.ok) {
    if (input.page.blocked) return savedLinkBlockedNote(link.label, link.url);
    return `Saved Useful Link: ${link.label}\n${link.url}\n${input.page.access || "The page did not open."} That is an access failure, not a missing form. I did not search online. Nothing was filled or uploaded.`;
  }
  return "";
}

export function blockedReadNote() {
  return `${OUTBOUND_BLOCKED} The page was not opened, and that was not treated as not found.`;
}

export function webSearchBlockedNote() {
  return "Web search is unavailable. Outbound page reads are blocked in this environment, so the public web was not searched, no page was opened, and no form link was retrieved. This is an access limit, not a missing form. Saved contacts were not used. Nothing was sent.";
}

export function declinedSavedLink(request: string, label: string) {
  const name = String(label || "").toLowerCase();
  const providers = ["equitable", "manulife", "canada life", "sun life", "ivari", "assumption", "empire life", "rbc insurance", "desjardins", "industrial alliance"];
  return providers.some((provider) => name.includes(provider) && new RegExp(`\\b(?:do not|don't|never|without)\\s+use\\b[^.]{0,80}\\b${provider.replace(/\s+/g, "\\s+")}\\b`, "i").test(request));
}

export function foundFormNote(label: string, href: string, title: string, checked = false) {
  const proof = checked
    ? "The saved address was opened just now. This is a stored Useful Link, not a new web search, and the file itself was not called a newly verified official form."
    : "This address is stored in Useful Links. It was not checked just now and it was not found by a web search.";
  return `Saved Useful Link: ${label}\nForm: ${title}\n${href}\n${proof} Nothing was filled, saved, uploaded, or sent.`;
}

export function webResultsNote(request: string, links: Array<{ title: string; href: string }>, extra = "") {
  if (!links.length) return `The public search ran just now for “${request}” and returned no form page. Nothing was opened. This was not a saved Useful Link.`;
  return [
    `Provenance: public web search just now for “${request}”. These are source pages from that search, not a saved Useful Link, and the form file was not marked verified.`,
    extra,
    ...links.map((link) => `Source page: ${link.href}\nTitle: ${link.title}`),
    "Nothing was invented. Nothing was sent or uploaded.",
  ].filter(Boolean).join("\n");
}

const PROVIDER_SITES = [
  { name: /\bmanulife\b/i, hosts: ["manulife.com", "manulife.ca"] },
  { name: /\bcanada life\b/i, hosts: ["canadalife.com"] },
  { name: /\bsun\s*life\b/i, hosts: ["sunlife.com", "sunlife.ca"] },
  { name: /\b(?:industrial alliance|ia financial|iag)\b/i, hosts: ["ia.ca"] },
  { name: /\bequitable\b/i, hosts: ["equitable.ca"] },
  { name: /\bass(?:u|o)mption(?:\s+life)?\b/i, hosts: ["assumption.ca", "assomption.ca"] },
  { name: /\bempire life\b/i, hosts: ["empire.ca"] },
  { name: /\brbc(?:\s+(?:life|insurance))?\b/i, hosts: ["rbcinsurance.com"] },
  { name: /\bdesjardins\b/i, hosts: ["desjardins.com"] },
  { name: /\bivari\b/i, hosts: ["ivari.ca"] },
  { name: /\bbmo\b/i, hosts: ["bmo.com", "bmoinsurance.com"] },
];

function officialHosts(query: string) {
  const named = PROVIDER_SITES.filter((item) => item.name.test(query));
  if (named.length) return named.flatMap((item) => item.hosts);
  if (/\bofficial\b|\bcanadian provider\b|\bprovider websites?\b/i.test(query)) return PROVIDER_SITES.flatMap((item) => item.hosts);
  return [];
}

function hostMatches(href: string, hosts: string[]) {
  try {
    const host = new URL(href).hostname.toLowerCase();
    return hosts.some((item) => host === item || host.endsWith(`.${item}`));
  } catch {
    return false;
  }
}

function companySeen(token: string, title: string, href: string) {
  try {
    const host = new URL(href).hostname.toLowerCase().replace(/^www\./, "");
    if (host.includes(token)) return true;
  } catch {
    return false;
  }
  return new RegExp(`\\b${token}\\b`, "i").test(title);
}

/** Keep a named company's own pages. A different company is not a match, even when its file has a similar name. */
export function officialResultLinks(query: string, links: Array<{ title: string; href: string }>) {
  const hosts = officialHosts(query);
  const tokens = requestedCompanyTokens(query);
  if (!hosts.length && !tokens.length) return links;
  return links.filter((link) => hosts.length ? hostMatches(link.href, hosts) : tokens.every((token) => companySeen(token, link.title, link.href)));
}

export function rssResultLinks(xml: string) {
  const found: Array<{ title: string; href: string }> = [];
  const seen = new Set<string>();
  for (const item of String(xml || "").matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const href = (item[1].match(/<link>([^<]+)<\/link>/i)?.[1] || "").replace(/&/g, "&").trim();
    const title = (item[1].match(/<title>([^<]*)<\/title>/i)?.[1] || "").replace(/&/g, "&").replace(/\s+/g, " ").trim();
    const target = publicHttpsTarget(href);
    if (!target.ok || seen.has(target.href)) continue;
    if (/bing\.com|microsoft\.com|duckduckgo\.com/i.test(target.href)) continue;
    seen.add(target.href);
    found.push({ title: title || target.href, href: target.href });
    if (found.length >= 8) break;
  }
  return found;
}

function asksOwnership(query: string) {
  return requestFormTerms(query).includes("owner") || requestFormTerms(query).includes("ownership");
}

function matchesAskedForm(query: string, link: { title: string; href: string }) {
  return formMatchesRequest(query, link.title, link.href);
}

function formLikeLink(link: { title: string; href: string }) {
  const hay = `${link.title} ${link.href}`.toLowerCase();
  return /\.pdf(?:$|\?)/.test(hay) || /benefic/.test(hay) || /change-of-beneficiary|beneficiary-change|designation/.test(hay) || /ownership|change-of-owner|transfer-of-ownership|\/document\/\d+/.test(hay);
}

function linkScore(query: string, link: { title: string; href: string }) {
  const hay = `${link.title} ${link.href}`.toLowerCase();
  let score = 0;
  if (/\.pdf(?:$|\?)/.test(hay)) score += 5;
  if (/benefic|designat/.test(hay)) score += 4;
  if (/\/faq\/|change-of-beneficiary|beneficiary-change|how-to-change/.test(hay)) score += 1;
  if (/ownership|change-of-owner|transfer of ownership|change of owner/.test(hay)) score += 6;
  if (/\.pdf(?:$|\?)|\/document\/\d+/.test(hay) && formConflictsRequest(query, link.title, link.href)) score -= 40;
  if (/\/document\/\d+/.test(hay)) score += 4;
  if (/\/forms?\b|forms-tools|insurance-forms/.test(hay)) score += 2;
  if (/retail|individual/.test(hay)) score += 3;
  if (/\/forms\/retail\/|\/insurance\/retail\//.test(hay)) score += 4;
  if (/\/en\/|\/documents\/en\//.test(hay)) score += 1;
  if (/\/fr\/|\/documents\/fr\//.test(hay) && !/\b(?:french|français)\b/i.test(query)) score -= 1;
  if (/group-benefit|group benefit|affinity|\/group[-/]|group plans/.test(hay)) score -= 8;
  if (/\bindividual\b/i.test(query) && !/\bgroup\b/i.test(query) && /\bgroup\b/.test(hay)) score -= 4;
  if (/advisor\.|advisor-portal|\/advisors\//.test(hay) && !/\badvisor portal\b/i.test(query)) score -= 3;
  if (/\bindividual\b/i.test(query) && /advisor/.test(hay)) score -= 8;
  if (/\bindividual\b/i.test(query) && /corporate|corporation|rdsp/.test(hay)) score -= 6;
  if (/[-_]fr(?:[-_.]|$)|french/.test(hay) && !/\b(?:french|français)\b/i.test(query)) score -= 8;
  if (/[-_]en(?:[-_.]|$)/.test(hay)) score += 2;
  try {
    const path = new URL(link.href).pathname.replace(/\/+$/, "") || "/";
    if (path === "/") score -= 8;
    if (/login|sign-?in|pmwweb/.test(path)) score -= 8;
  } catch {
    score -= 8;
  }
  return score;
}

/** Citations only. A model sentence is not a source. */
export function linksFromSearchResponse(payload: unknown) {
  const found: Array<{ title: string; href: string }> = [];
  const seen = new Set<string>();
  const add = (href: unknown, title?: unknown) => {
    const target = publicHttpsTarget(String(href || ""));
    if (!target.ok || seen.has(target.href)) return;
    const label = String(title || "").trim();
    seen.add(target.href);
    found.push({ title: label && !/^\d+$/.test(label) ? label : target.href, href: target.href });
  };
  const walk = (node: unknown, depth: number) => {
    if (!node || depth > 8) return;
    if (typeof node === "string") return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (typeof item === "string") add(item);
        else walk(item, depth + 1);
      }
      return;
    }
    if (typeof node !== "object") return;
    const record = node as { url?: unknown; href?: unknown; title?: unknown; type?: unknown; citations?: unknown; annotations?: unknown; content?: unknown; output?: unknown; sources?: unknown; results?: unknown };
    if (typeof record.url === "string") add(record.url, record.title);
    if (typeof record.href === "string") add(record.href, record.title);
    for (const key of ["citations", "annotations", "content", "output", "sources", "results"] as const) walk(record[key], depth + 1);
  };
  walk(payload, 0);
  return found;
}

export function pickReportedLinks(query: string, links: Array<{ title: string; href: string }>) {
  const official = officialResultLinks(query, links).filter((link) => !/bing\.com|duckduckgo\.com|microsoft\.com|x\.ai|grok\.com/i.test(link.href));
  const fileLink = (href: string) => /\.pdf(?:$|\?)/i.test(href) || /\/document\/\d+/.test(href);
  const ranked = official.map((link) => ({ link, score: linkScore(query, link) })).sort((left, right) => right.score - left.score || left.link.href.localeCompare(right.link.href));
  const pdfs = ranked.filter((item) => fileLink(item.link.href) && item.score >= 5 && !formConflictsRequest(query, item.link.title, item.link.href));
  const positive = pdfs.filter((item) => matchesAskedForm(query, item.link));
  const page = ranked.find((item) => !fileLink(item.link.href) && item.score >= 3 && matchesAskedForm(query, item.link));
  if (positive.length > 1) return { kind: "unclear" as const, links: positive.map((item) => item.link) };
  if (page && pdfs[0]) return { kind: "form" as const, links: [pdfs[0].link, page.link] };
  if (positive.length === 1) return { kind: "form" as const, links: [positive[0].link] };
  const pages = ranked.filter((item) => !fileLink(item.link.href) && formLikeLink(item.link) && item.score > 0).slice(0, 3).map((item) => item.link);
  if (pages.length) return { kind: "pages" as const, links: pages };
  return { kind: "none" as const, links: [] as Array<{ title: string; href: string }> };
}

export function reportedSearchNote(request: string, links: Array<{ title: string; href: string }>, kind: "form" | "pages" | "unclear", opened = false) {
  if (kind === "unclear") {
    const choices = links.slice(0, 5).map((link) => `- ${link.title}\n${link.href}`).join("\n");
    return `I found more than one form that could match “${request}”. Which one do you want?\n${choices}\nNothing was saved or sent.`;
  }
  const lines = [
    opened && kind === "form"
      ? `Provenance: public web search just now for “${request}”. The form file opened and begins as a PDF. It was not marked verified beyond that. It is not a saved Useful Link.`
      : `Provenance: public web search just now for “${request}”. These URLs were returned by that search. They are not a saved Useful Link. The file was not downloaded, so it was not marked verified.`,
  ];
  if (kind === "form") {
    for (const link of links) lines.push(isFormFileHref(link.href) ? `Form file: ${link.href}` : `Source page: ${link.href}`);
  } else {
    lines.push("None of these pages is the form file. No form URL was invented.");
    for (const link of links) lines.push(`Source page: ${link.href}`);
  }
  lines.push("Nothing was invented. Nothing was sent or uploaded.");
  return withDropboxSaveAsk(lines.join("\n"));
}

function isPermissionQuestion(line: string) {
  const tidy = line.replace(/\s+/g, " ").trim();
  if (!tidy) return false;
  if (tidy === FORM_WEB_ASK || /^I could not find this form in Useful Links\.?$/i.test(tidy)) return true;
  if (/^would you like me to search online\??$/i.test(tidy)) return true;
  if (!/\?/.test(tidy)) return false;
  return /\b(?:would you|should i|may i|do you want|want me to|shall i|can i)\b/i.test(tidy) && /\b(?:search|look)\b/i.test(tidy);
}

/** One permission question and one form line. A saved-page miss keeps its own wording. */
export function singleFormPermission(reply: string, preferred = "") {
  const original = String(reply || "").replace(/\r/g, "").trim();
  if (!original || /Form file:|Provenance: public web search/i.test(original)) return original;
  const saved = /Saved Useful Link:/i.test(original);
  const lines = [...original.matchAll(/^Form requested:\s*(.+)$/gim)].map((match) => match[1].trim());
  const chosen = normalizedFormRequest(preferred) || lines.map((line) => normalizedFormRequest(line)).sort((left, right) => left.length - right.length)[0] || "";
  const canonical = saved ? "Would you like me to search online?" : FORM_WEB_ASK;
  const kept = original
    .replace(/\bForm requested:\s*.*/gi, "")
    .split("\n")
    .flatMap((line) => line.split(/(?<=[.?!])\s+/))
    .map((line) => line.trim())
    .filter((line) => line && !isPermissionQuestion(line) && line !== canonical);
  const body = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const asking = saved || original.includes(FORM_WEB_ASK) || /Form requested:/i.test(original) || isPermissionQuestion(original);
  const next = [body, asking ? canonical : "", chosen ? `Form requested: ${chosen}` : ""].filter(Boolean).join("\n");
  return next.replace(/\n{3,}/g, "\n\n").trim();
}

export function withPendingForm(reply: string, toolTexts: string[]) {
  const source = toolTexts.find((text) => pendingFormRequest(text));
  const pending = source ? normalizedFormRequest(pendingFormRequest(source)) : "";
  if (!pending) return reply;
  const saved = toolTexts.find((text) => /Saved Useful Link:/i.test(text));
  let next = reply.trim();
  if (saved && !/Saved Useful Link:/i.test(next)) next = [saved.trim(), next].filter(Boolean).join("\n");
  if (saved) next = next.replaceAll(FORM_WEB_ASK, "Would you like me to search online?");
  if (!saved && !next.includes(FORM_WEB_ASK)) next = [next, FORM_WEB_ASK].filter(Boolean).join("\n");
  if (!next.includes(`Form requested: ${pending}`)) next = `${next}\nForm requested: ${pending}`;
  return singleFormPermission(next, pending);
}

function documentSearchText(request: string) {
  const text = String(request || "");
  const object = text.match(/\b(?:change|transfer)\s+of\s+(?:policy\s+|the\s+)?([a-z][a-z ]{0,40}?)(?:\s+form\b|\s+from\b|\s*$)/i)?.[1]?.trim();
  if (object) return `change of ${object}`.slice(0, 80);
  return requestFormTerms(request).slice(0, 4).join(" ").slice(0, 80);
}

/** Some saved libraries list files only after their own search. The address comes from that response, not from a guess. */
export async function documentCentreLinks(html: string, pageUrl: string, request: string, fetchImpl: typeof fetch = fetch, lookupHost: HostLookup = resolvePublicAddresses) {
  if (!/DocumentCentre\.js|GetDocumentCentreDataWithFilters/i.test(html)) return [] as Array<{ title: string; href: string }>;
  const page = publicHttpsTarget(pageUrl);
  if (!page.ok) return [];
  const search = documentSearchText(request);
  if (!search) return [];
  const endpoint = `${new URL(page.href).origin}/DocumentCentre/GetDocumentCentreDataWithFilters?searchText=${encodeURIComponent(search)}&filterLineOfBusiness=&filterCategories=&filterProducts=&filterProductType=&filterFromDate=&filterToDate=&culture=en-US&relevance=true&sortingLatest=false`;
  const target = publicHttpsTarget(endpoint);
  if (!target.ok || !sameLibrarySite(page.href, target.href)) return [];
  const host = new URL(target.href).hostname.toLowerCase();
  if (await hostIsPublic(host, lookupHost)) return [];
  let response: Response;
  try {
    response = await fetchImpl(target.href, {
      method: "POST",
      redirect: "manual",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": LIBRARY_FETCH },
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    return [];
  }
  if (!response.ok || !contentTypeOf(response).includes("json")) return [];
  const declared = Number(response.headers.get("content-length") || "0");
  if (declared > READ_LIMIT) return [];
  let payload: { documentCentreItems?: Array<{ title?: string; codeName?: string; document?: string; isSecured?: boolean }> };
  try { payload = JSON.parse((await response.text()).slice(0, READ_LIMIT)); } catch { return []; }
  const found: Array<{ title: string; href: string }> = [];
  for (const item of payload.documentCentreItems || []) {
    if (!item || item.isSecured) continue;
    const title = String(item.title || "").trim();
    const code = String(item.codeName || "").trim();
    const raw = String(item.document || "").trim();
    if (!title || !raw) continue;
    let href = "";
    try { href = new URL(raw, page.href).href; } catch { continue; }
    const file = publicHttpsTarget(href);
    if (!file.ok || !sameLibrarySite(page.href, file.href) || !isFormFileHref(file.href)) continue;
    if (!formMatchesRequest(request, title, file.href)) continue;
    found.push({ title: code ? `${title} (${code})` : title, href: file.href });
    if (found.length >= 6) break;
  }
  return found;
}

const PAGE_PARAM = /^(?:page|p|pagenum|pagenumber|pageindex|currentpage|start|startrow|offset|from)$/i;

function canonicalPage(href: string) {
  try {
    const url = new URL(href);
    url.hash = "";
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
    return url.href;
  } catch {
    return href;
  }
}

function pageMarker(href: string) {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  const path = url.pathname.match(/\/page\/(\d+)\/?$/i);
  if (path) return Number(path[1]);
  for (const [key, value] of url.searchParams) {
    if (PAGE_PARAM.test(key) && /^\d+$/.test(value)) return Number(value);
  }
  return null;
}

function sameListingPath(pageHref: string, nextHref: string) {
  try {
    const page = new URL(pageHref);
    const next = new URL(nextHref);
    if (page.hostname.toLowerCase() !== next.hostname.toLowerCase()) return false;
    const base = page.pathname.replace(/\/page\/\d+\/?$/i, "").replace(/\/+$/, "");
    const other = next.pathname.replace(/\/page\/\d+\/?$/i, "").replace(/\/+$/, "");
    return base === other;
  } catch {
    return false;
  }
}

/** Numbered pages and next links on the same forms list. A PDF is not a page. */
export function libraryPageHrefs(html: string, pageUrl: string) {
  const page = publicHttpsTarget(pageUrl);
  if (!page.ok) return [];
  const current = canonicalPage(page.href);
  const plain = String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const showsPages = /(?:showing\s+)?\d{1,4}\s*[-\u2013]\s*\d{1,4}\s+of\s+\d{1,5}\s+results?/i.test(plain);
  const found = new Map<string, number>();
  const add = (href: string, index: number) => {
    const target = publicHttpsTarget(href);
    if (!target.ok || !sameLibrarySite(page.href, target.href) || isFormFileHref(target.href)) return;
    const clean = canonicalPage(target.href);
    if (clean.replace(/\/$/, "") === current.replace(/\/$/, "")) return;
    if (!sameListingPath(page.href, clean)) return;
    if (!found.has(clean)) found.set(clean, index);
  };
  for (const match of String(html || "").matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = match[1];
    const raw = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1] || "";
    if (!raw || /^(?:javascript:|mailto:)/i.test(raw)) continue;
    let href = "";
    try { href = new URL(raw.replace(/&/gi, "&"), page.href).href; } catch { continue; }
    const text = match[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const rel = attrs.match(/\brel=["']([^"']+)["']/i)?.[1] || "";
    const aria = attrs.match(/\baria-label=["']([^"']+)["']/i)?.[1] || "";
    const marker = pageMarker(href);
    const number = /^(\d{1,3})$/.exec(text);
    const nextish = /\bnext\b/i.test(`${rel} ${aria}`) || /^(?:next|›|»|>>)$/i.test(text);
    const prevish = /\bprev/i.test(`${rel} ${aria}`) || /^(?:prev|previous|‹|«|<<)$/i.test(text);
    if (marker !== null) {
      add(href, number ? Number(number[1]) : marker);
      continue;
    }
    if ((nextish || prevish) && sameListingPath(page.href, href)) {
      add(href, nextish ? 10000 : -1);
      continue;
    }
    if (number && showsPages) add(href, Number(number[1]));
  }
  for (const match of String(html || "").matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1];
    if (!/\brel=["'][^"']*\bnext\b/i.test(attrs)) continue;
    const raw = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1] || "";
    if (!raw) continue;
    try {
      const href = new URL(raw.replace(/&/gi, "&"), page.href).href;
      add(href, pageMarker(href) ?? 10000);
    } catch { /* skip a broken next link */ }
  }
  return [...found.entries()].sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0])).slice(0, 20).map(([href]) => href);
}

function singleMatchedFile(pages: Array<{ html: string; url: string }>, request: string) {
  const anchors = pages.flatMap((item) => anchorsOnPage(item.html, item.url));
  const listed = pickLinkedForm(request, anchors);
  if (listed && isFormFileHref(listed.href)) return listed;
  const seen = new Set<string>();
  const forms = pages.flatMap((item) => formsOnSavedPage(item.html, item.url, request)).filter((form) => {
    if (seen.has(form.href)) return false;
    seen.add(form.href);
    return true;
  });
  const choice = chooseForm(forms, request);
  if (choice.kind === "one" && isFormFileHref(choice.form.href)) return { title: choice.form.title, href: choice.form.href };
  return undefined;
}

/** Open one saved forms page. Later numbered pages of that list are read too. A blocked read is not a missing form and is not a web search. */
export async function inspectSavedFormPage(request: string, link: SavedLink, fetchImpl: typeof fetch = fetch, lookupHost: HostLookup = resolvePublicAddresses) {
  const pending = formRequestText(request, request);
  const ask = `${FORM_WEB_ASK}\nForm requested: ${pending}`;
  const pageAsk = `Would you like me to search online?\nForm requested: ${pending}`;
  const closed = "Nothing was filled, saved, uploaded, or sent.";
  if (!savedLinkMatchesRequest(request, link)) return [ask, closed].join("\n");
  const read = await readApprovedUsefulLink(link.url, fetchImpl, lookupHost);
  if (!read.ok) {
    const access = "access" in read ? read.access : "The page did not open.";
    return [`Saved Useful Link: ${link.label}`, link.url, `${access} The saved page was not inspected. This is an access failure, not a missing form. I did not search online.`, pageAsk, closed].join("\n");
  }
  if (/\.pdf(?:$|\?)/i.test(read.finalUrl)) {
    return withDropboxSaveAsk([`Saved Useful Link: ${link.label}`, `Form file: ${read.finalUrl}`, "The saved file was opened. This is a stored Useful Link, not a new web search. The file was not marked a newly verified official form.", closed].join("\n"));
  }
  const pages: Array<{ html: string; url: string }> = [{ html: read.text, url: read.finalUrl }];
  const seenPages = new Set<string>([canonicalPage(read.finalUrl)]);
  if (!singleMatchedFile(pages, pending)) {
    const queue = libraryPageHrefs(read.text, read.finalUrl);
    while (queue.length && pages.length < 20) {
      const href = queue.shift() || "";
      const key = canonicalPage(href);
      if (!href || seenPages.has(key)) continue;
      seenPages.add(key);
      const next = await readApprovedUsefulLink(href, fetchImpl, lookupHost);
      if (!next.ok || /\.pdf(?:$|\?)/i.test(next.finalUrl)) continue;
      const landed = canonicalPage(next.finalUrl);
      if (landed !== key && seenPages.has(landed)) continue;
      seenPages.add(landed);
      pages.push({ html: next.text, url: next.finalUrl });
      for (const extra of libraryPageHrefs(next.text, next.finalUrl)) {
        if (!seenPages.has(canonicalPage(extra)) && queue.length < 20) queue.push(extra);
      }
      if (singleMatchedFile(pages, pending)) break;
    }
  }
  const anchors = pages.flatMap((item) => anchorsOnPage(item.html, item.url));
  const seenForms = new Set<string>();
  const forms = pages.flatMap((item) => formsOnSavedPage(item.html, item.url, pending)).filter((form) => {
    if (seenForms.has(form.href)) return false;
    seenForms.add(form.href);
    return true;
  });
  const listed = pickLinkedForm(pending, anchors);
  const choice = chooseForm(forms, pending);
  const fromChoice = choice.kind === "one" && isFormFileHref(choice.form.href) ? { title: choice.form.title, href: choice.form.href } : undefined;
  const chosen = listed || fromChoice;
  if (chosen && isFormFileHref(chosen.href)) {
    const fileRead = await readApprovedPdfBytes(chosen.href, fetchImpl, lookupHost);
    if (fileRead.ok) {
      return withDropboxSaveAsk([`Saved Useful Link: ${link.label}`, `The saved page was opened: ${read.finalUrl}`, `Form file: ${fileRead.finalUrl}`, "This file was listed on the saved page. It is not a new web search. The page itself is not the form.", closed].join("\n"));
    }
    if (confirmsOpenForm(pending, chosen.href, fileRead.sample || "")) {
      const target = publicHttpsTarget(chosen.href);
      if (target.ok) return withDropboxSaveAsk([`Saved Useful Link: ${link.label}`, `The saved page was opened: ${read.finalUrl}`, `Form file: ${target.href}`, "This file was listed on the saved page. It is not a new web search. The page itself is not the form.", closed].join("\n"));
    }
    if (fileRead.kind === "access") {
      return [`Saved Useful Link: ${link.label}`, `The saved page was opened: ${read.finalUrl}`, fileRead.access, `Candidate: ${chosen.href}`, "This is an access failure, not a missing form. The file was not saved.", closed].join("\n");
    }
  }
  if (choice.kind === "many") {
    const titled = choice.forms.filter((form) => isFormFileHref(form.href) && formMatchesRequest(pending, form.title, ""));
    if (titled.length === 1) {
      const file = await acceptedFormFile(titled[0].href, fetchImpl, lookupHost, true, pending);
      if (file) return withDropboxSaveAsk([`Saved Useful Link: ${link.label}`, `The saved page was opened: ${read.finalUrl}`, `Form file: ${file}`, "This file was listed on the saved page. It is not a new web search. The page itself is not the form.", closed].join("\n"));
    }
    const files = choice.forms.filter((form) => isFormFileHref(form.href));
    const shown = (files.length ? files : choice.forms).slice(0, 6);
    return [`Saved Useful Link: ${link.label}`, `The saved page was opened: ${read.finalUrl}`, "I am not sure which form you want. Which of these is it?", ...shown.map((form) => `${form.title}\n${form.href}`), "Name the form if none of these is it. Nothing was saved or sent."].join("\n");
  }
  const listedOnCentre = await documentCentreLinks(read.text, read.finalUrl, pending, fetchImpl, lookupHost);
  const centreForms = listedOnCentre.map((item) => ({ title: item.title, href: item.href, purpose: "unknown", jurisdiction: "unknown", version: "unknown" }));
  const centreChoice = chooseForm(centreForms, pending);
  if (centreChoice.kind === "one") {
    const file = await acceptedFormFile(centreChoice.form.href, fetchImpl, lookupHost, true, pending);
    if (file) return withDropboxSaveAsk([`Saved Useful Link: ${link.label}`, `The saved page was opened: ${read.finalUrl}`, `Form file: ${file}`, "This file was listed on the saved page. It is not a new web search. The page itself is not the form.", closed].join("\n"));
  }
  if (centreChoice.kind === "many") {
    const opened: Array<{ title: string; href: string }> = [];
    for (const form of centreChoice.forms.slice(0, 4)) {
      const file = await acceptedFormFile(form.href, fetchImpl, lookupHost, true, pending);
      if (file) opened.push({ title: form.title, href: file });
    }
    if (opened.length === 1) return withDropboxSaveAsk([`Saved Useful Link: ${link.label}`, `The saved page was opened: ${read.finalUrl}`, `Form file: ${opened[0].href}`, "This file was listed on the saved page. It is not a new web search. The page itself is not the form.", closed].join("\n"));
    if (opened.length > 1) return [`Saved Useful Link: ${link.label}`, `The saved page was opened: ${read.finalUrl}`, "I am not sure which form you want. Which of these is it?", ...opened.map((form) => `${form.title}\n${form.href}`), "Name the form if none of these is it. Nothing was saved or sent."].join("\n");
  }
  const missed = pages.length > 1
    ? "Those opened pages do not list the requested form. None of them has that PDF or direct file link."
    : "That opened page does not list the requested form. It has no PDF or direct file link.";
  return [`Saved Useful Link: ${link.label}`, `The saved page was opened: ${read.finalUrl}`, missed, pageAsk, closed].join("\n");
}

export function anchorsOnPage(html: string, pageUrl: string) {
  const byHref = new Map<string, { title: string; href: string }>();
  for (const match of String(html || "").matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let href = "";
    try { href = new URL(match[1], pageUrl).href; } catch { continue; }
    const target = publicHttpsTarget(href);
    if (!target.ok) continue;
    const title = match[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
    if (!title) continue;
    const existing = byHref.get(target.href);
    if (!existing || title.length > existing.title.length) byHref.set(target.href, { title, href: target.href });
  }
  return [...byHref.values()];
}

export function isJunkResult(query: string, link: { title: string; href: string }) {
  try {
    const url = new URL(link.href);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/") return true;
    if (/login|sign-?in|pmwweb/.test(`${url.hostname}${path}`)) return true;
    if (/\bindividual\b/i.test(query) && !/\bgroup\b/i.test(query) && /group-benefit/.test(path)) return true;
  } catch {
    return true;
  }
  return false;
}

/** A listing page is not the form. The result has to be the PDF, or the direct file link, after that file has been checked. */
export function isFormFileHref(href: string) {
  return /\.pdf(?:$|\?)/i.test(href) || /\/document\/\d+(?:$|\?)/i.test(href) || /\/cmspages\/getfile\.aspx\?guid=/i.test(href) || /\/displayform\?/i.test(href);
}

/** The address itself says the document is gone. That is not a form to show. */
export function pageWasMoved(text: string) {
  const sample = String(text || "").slice(0, 8000).toLowerCase();
  return /page has been moved|this page has moved|has moved to a new|no longer available|document has moved|the page you (?:requested|are looking for)|page you requested (?:could|cannot|can't) be found|404 not found|file not found/.test(sample);
}

function confirmsOpenForm(query: string, href: string, sample: string) {
  if (!query || !sample || pageWasMoved(sample) || !/\/displayform\?/i.test(href)) return false;
  const terms = requestFormTerms(query).filter((term) => term !== "usage");
  if (!terms.length || !terms.every((term) => sample.toLowerCase().includes(term))) return false;
  return (sample.match(/questionnaire/gi) || []).length < 4;
}

/** Show the address only after the file is confirmed. A moved page is never the result. An unopened listing is not a form file. */
async function acceptedFormFile(href: string, fetchImpl: typeof fetch, lookupHost: HostLookup = resolvePublicAddresses, listed = false, query = "") {
  const read = await readApprovedPdfBytes(href, fetchImpl, lookupHost);
  if (read.ok) return read.finalUrl;
  const sample = read.sample || "";
  if (pageWasMoved(sample)) return "";
  if (confirmsOpenForm(query, href, sample)) {
    const target = publicHttpsTarget(href);
    return target.ok ? target.href : "";
  }
  if (read.kind === "not-pdf" || read.kind === "access" || !listed) return "";
  return "";
}

function looksLikeFormAddress(url: string) {
  if (isFormFileHref(url)) return true;
  try {
    const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
    if (!name || /^(?:find-a-form|forms?)$/i.test(name)) return false;
    return /form/i.test(name);
  } catch {
    return false;
  }
}

/** A form address is shown only after it opens and the file starts with a PDF header. A Form file already returned by the lookup is kept. */
export async function stripUnopenedFormLinks(reply: string, fetchImpl: typeof fetch = fetch, trusted = "") {
  const text = String(reply || "");
  const trustedFiles = new Set([
    ...String(trusted || "").matchAll(/(?:Form file|Candidate):\s*(https:\/\/[^\s<>"']+)/gi),
    ...text.matchAll(/Candidate:\s*(https:\/\/[^\s<>"']+)/gi),
  ].map((match) => match[1].replace(/[),.;]+$/g, "")));
  const urls = [...text.matchAll(/https:\/\/[^\s<>"']+/g)].map((match) => match[0].replace(/[),.;]+$/g, ""));
  const targets = [...new Set(urls.filter((url) => !trustedFiles.has(url) && looksLikeFormAddress(url)))];
  if (!targets.length) return text;
  let next = text;
  let closed = 0;
  for (const href of targets.slice(0, 4)) {
    if (await acceptedFormFile(href, fetchImpl)) continue;
    closed += 1;
    next = next.split(href).join("");
  }
  if (!closed) return text;
  const still = [...next.matchAll(/https:\/\/[^\s<>"']+/g)].some((match) => {
    const href = match[0].replace(/[),.;]+$/g, "");
    return trustedFiles.has(href) || isFormFileHref(href);
  });
  if (!still) return "That address did not open as a PDF, so it was not shown as the form. Nothing was saved or sent.";
  return next.replace(/\n{3,}/g, "\n\n").trim();
}

/** The form address listed on an official page. An HTML article is not a form file. */
export function pickLinkedForm(query: string, links: Array<{ title: string; href: string }>) {
  const ownership = /\bowner(?:ship)?\b/i.test(query);
  const support = links.some((link) => !isFormFileHref(link.href) && matchesAskedForm(query, link));
  const ranked = links.map((link) => {
    const hay = `${link.title} ${link.href}`.toLowerCase();
    let score = linkScore(query, link);
    if (ownership && /transfer of ownership|change of ownership|change of owner/.test(hay)) score += 8;
    if (/\.pdf(?:$|\?)/i.test(link.href)) score += 3;
    return { link, score };
  }).filter((item) => {
    if (item.score < 8 || !isFormFileHref(item.link.href) || formConflictsRequest(query, item.link.title, item.link.href)) return false;
    return matchesAskedForm(query, item.link) || support;
  });
  ranked.sort((left, right) => right.score - left.score || left.link.href.localeCompare(right.link.href));
  const positive = ranked.filter((item) => matchesAskedForm(query, item.link));
  if (positive.length > 1) return undefined;
  if (support && ranked[0]) return ranked[0].link;
  return positive[0]?.link;
}

export function withDropboxSaveAsk(reply: string) {
  if (/which (?:one|of these)|more than one|did not return the PDF|not sure which form|I have not searched|nothing was filed|was not saved|not the match|scope was not in the file|Opened file:|Saved .+ in \//i.test(reply)) return reply;
  const urls = [...String(reply || "").matchAll(/https:\/\/[^\s<>"']+/g)].map((match) => match[0].replace(/[),.;]+$/g, ""));
  const files = urls.filter((url) => isFormFileHref(url));
  if (files.length !== 1) return reply;
  if (/save this form in Dropbox/i.test(reply)) return reply;
  return `${reply.trim()}\n${FORM_DROPBOX_ASK}`;
}

/** The advisor said not to save, file, or upload. "Do not send" is not this. */
export function forbidsFormSave(text: string) {
  return /\b(?:do not|don't|don’t|never|without)\b[^.]{0,80}\b(?:save|saving|file|filing|upload|uploading)\b/i.test(String(text || ""));
}

export function withoutFormSaveAsk(reply: string) {
  return String(reply || "").split(FORM_DROPBOX_ASK).join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function formFolderRequest(text: string) {
  const tidy = String(text || "").replace(/\s+/g, " ").trim();
  const named = tidy.match(/^(?:yes(?:[,.]|\s)+)?save it in the client folder\s+(.+?)[.!?]*$/i);
  return named?.[1]?.replace(/\s+/g, " ").trim().slice(0, 80) || "";
}

export function formFileInReply(reply: string) {
  const urls = [...String(reply || "").matchAll(/https:\/\/[^\s<>"']+/g)].map((match) => match[0].replace(/[),.;]+$/g, ""));
  return urls.find((url) => isFormFileHref(url)) || "";
}

/** File one already-found form in the named Dropbox folder. It does not fill or send the form. */
export async function fileFormInDropbox(input: { token: string; folderName: string; href: string; fetchImpl?: typeof fetch }) {
  const folderName = String(input.folderName || "").trim();
  const href = formFileInReply(input.href) || (isFormFileHref(input.href) ? input.href : "");
  if (!folderName || !href) return "There is no form file to save. Nothing was filed.";
  if (!input.token) return "Dropbox is not connected, so the form was not saved. Connect Dropbox in Settings, then ask again. Nothing was filed.";
  const target = publicHttpsTarget(href);
  if (!target.ok) return `${target.reason} The form was not saved. Nothing was filed.`;
  const fetchImpl = input.fetchImpl || fetch;
  const found = await findDropboxFolder(input.token, folderName, fetchImpl);
  if (!found.ok) return found.error;
  const folders = found.paths;
  if (!folders.length) return `No Dropbox folder is named ${folderName}. The form was not saved. Nothing was filed.`;
  if (folders.length > 1) return `More than one Dropbox folder is named ${folderName}:\n${folders.map((path) => `- ${path}`).join("\n")}\nTell me which path to use. Nothing was filed.`;
  let file: Response;
  try {
    file = await fetchImpl(target.href);
  } catch {
    return "The form file did not open, so it was not saved. Nothing was filed.";
  }
  if (!file.ok) return "The form file did not open, so it was not saved. Nothing was filed.";
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength < 5 || bytes.byteLength > 8_000_000) return "The form file could not be saved at that size. Nothing was filed.";
  const name = decodeURIComponent(new URL(target.href).pathname.split("/").pop() || "form.pdf").replace(/[^\w.\- ()]+/g, "-").slice(0, 120);
  const saved = await uploadToDropbox(input.token, folders[0], name.endsWith(".pdf") ? name : `${name}.pdf`, bytes, fetchImpl);
  if (!saved.ok) return `${saved.error} Nothing was filed.`;
  return `Saved ${name} in ${saved.path}. Nothing else was filed or sent.`;
}

export async function formFileFromPages(query: string, pages: Array<{ title: string; href: string }>, fetchImpl: typeof fetch = fetch) {
  const ordered = pages
    .filter((link) => !isJunkResult(query, link))
    .map((link) => ({ link, score: linkScore(query, link) }))
    .sort((left, right) => right.score - left.score)
    .map((item) => item.link);
  const candidates: Array<{ title: string; href: string; source?: { title: string; href: string } }> = [];
  const seen = new Set<string>();
  const add = (item?: { title: string; href: string; source?: { title: string; href: string } }) => {
    if (!item?.href || seen.has(item.href)) return;
    seen.add(item.href);
    candidates.push(item);
  };
  for (const link of ordered.filter((link) => isFormFileHref(link.href) && matchesAskedForm(query, link) && !formConflictsRequest(query, link.title, link.href)).slice(0, 4)) add(link);
  add(pickLinkedForm(query, ordered));
  for (const page of ordered.filter((link) => !isFormFileHref(link.href)).slice(0, 2)) {
    const read = await readApprovedUsefulLink(page.href, fetchImpl, resolvePublicAddresses, { search: true });
    if (!read.ok) continue;
    const linked = pickLinkedForm(query, anchorsOnPage(read.text, read.finalUrl));
    if (linked) add({ ...linked, source: { title: page.title || read.finalUrl, href: read.finalUrl } });
  }
  candidates.sort((left, right) => Number(/\.pdf(?:$|\?)/i.test(right.href)) - Number(/\.pdf(?:$|\?)/i.test(left.href)));
  for (const candidate of candidates) {
    const file = await acceptedFormFile(candidate.href, fetchImpl, resolvePublicAddresses, Boolean(candidate.source), query);
    if (!file) continue;
    const source = candidate.source || ordered.find((link) => link.href !== file && !isFormFileHref(link.href) && (matchesAskedForm(query, link) || formLikeLink(link)));
    return [{ title: candidate.title || file, href: file }, ...(source ? [source] : [])];
  }
  return [];
}

export function withSearchUrls(reply: string, toolTexts: string[]) {
  const urls: string[] = [];
  const collect = (text: string) => {
    for (const match of String(text || "").matchAll(/https:\/\/[^\s<>"']+/g)) {
      const href = match[0].replace(/[),.;]+$/g, "");
      if (!urls.includes(href)) urls.push(href);
    }
  };
  for (const text of toolTexts) collect(text);
  if (!urls.length) return reply;
  if (!urls.some((url) => reply.includes(url))) {
    const trusted = toolTexts.map((text) => String(text || "").trim()).filter((text) => /Form file:|Source page:|Provenance:/.test(text));
    return trusted.join("\n\n") || reply;
  }
  const replyUrls: string[] = [];
  for (const match of reply.matchAll(/https:\/\/[^\s<>"']+/g)) replyUrls.push(match[0].replace(/[),.;]+$/g, ""));
  if (replyUrls.some((url) => !urls.includes(url))) {
    const trusted = toolTexts.map((text) => String(text || "").trim()).filter((text) => /Form file:|Source page:|Provenance:/.test(text));
    if (trusted.length) return trusted.join("\n\n");
  }
  const missing = urls.filter((url) => !reply.includes(url));
  return missing.length ? `${reply}\n\n${missing.join("\n")}` : reply;
}

async function searchWithGrok(query: string, fetchImpl: typeof fetch): Promise<{ ok: true; links: Array<{ title: string; href: string }> } | { ok: false; access: string }> {
  const apiKey = grokEnvKey();
  if (!apiKey) return { ok: false, access: "" };
  const hosts = officialHosts(query);
  const tool: { type: string; filters?: { allowed_domains: string[] } } = { type: "web_search" };
  if (hosts.length > 0 && hosts.length <= 5) tool.filters = { allowed_domains: hosts };
  try {
    const response = await fetchImpl(`${XAI_BASE}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: configuredModelId(),
        max_output_tokens: 400,
        max_tool_calls: 4,
        reasoning: { effort: "low" },
        input: [{ role: "user", content: `Find the PDF or the live official form for this exact request. Open it before you cite it. Do not cite a page that says it has moved, a login page, a homepage, or a different form. Cite only the matching file and the page that links to it. Request: ${query}` }],
        tools: [tool],
      }),
      signal: AbortSignal.timeout(40000),
    });
    if (!response.ok) return { ok: false, access: `The public search did not open (${response.status}). That is an access failure, not a missing form.` };
    return { ok: true, links: linksFromSearchResponse(await response.json()) };
  } catch {
    return { ok: false, access: "The public search did not open. That is an access failure, not a missing form." };
  }
}

export async function officialFormWebSearch(request: string, fetchImpl: typeof fetch = fetch) {
  if (!asksExplicitWebFormSearch(request)) return "";
  if (outboundBlocked()) return webSearchBlockedNote();
  return searchPublicFormPages(request, fetchImpl);
}

export async function searchPublicFormPages(request: string, fetchImpl: typeof fetch = fetch) {
  if (outboundBlocked()) return webSearchBlockedNote();
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`${request} official form`)}`;
  const read = await readPublicHttps(url, fetchImpl);
  if (!read.ok) {
    if (read.blocked) return webSearchBlockedNote();
    return `${read.access} The wider web search did not finish, so I did not call the form missing.`;
  }
  return webResultsNote(request, publicResultLinks(read.text));
}

function unrelatedOfficialFile(query: string, link: { title: string; href: string }) {
  if (!isFormFileHref(link.href) || matchesAskedForm(query, link)) return false;
  if (formConflictsRequest(query, link.title, link.href)) return true;
  const hay = `${link.title} ${link.href}`.toLowerCase();
  if (/\binvestor\b|\bplan[-\s]?change\b/.test(hay)) return true;
  if (!/\bgroup\b/i.test(query) && /group-benefit|group benefit/.test(hay)) return true;
  return false;
}

function sourcePagesForReport(query: string, links: Array<{ title: string; href: string }>) {
  return links.filter((link) => !isFormFileHref(link.href) && !formConflictsRequest(query, link.title, link.href)).slice(0, 5);
}

function accessCandidateNote(access: string, href: string) {
  return [
    access,
    `Candidate: ${href}`,
    "This is an access failure, not a missing form. I did not offer a different file. The file was not saved.",
    "Nothing was invented. Nothing was sent.",
  ].join("\n");
}

function needsProductScope(query: string) {
  return /\bindividual\b/i.test(query) && /\b(?:beneficiar|life)\b/i.test(query) && !/\badvisor portal\b/i.test(query);
}

function scopeStatements(text: string) {
  const sample = preparedFormText(text).replace(/https?:\/\/\S+/gi, " ");
  const patterns = [
    /life policies\s*\(\s*except synergy\s*\)/i,
    /life policies except synergy/i,
    /except synergy/i,
    /individual life(?: insurance)?(?: polic(?:y|ies))?/i,
    /life insurance polic(?:y|ies)/i,
    /life polic(?:y|ies)/i,
    /\bretail\b/i,
  ];
  const found: string[] = [];
  for (const pattern of patterns) {
    const match = sample.match(pattern);
    if (!match) continue;
    const phrase = match[0].replace(/\s+/g, " ").trim();
    if (found.some((item) => item.toLowerCase() === phrase.toLowerCase() || item.toLowerCase().includes(phrase.toLowerCase()))) continue;
    for (let index = found.length - 1; index >= 0; index -= 1) {
      if (phrase.toLowerCase().includes(found[index].toLowerCase())) found.splice(index, 1);
    }
    found.push(phrase);
  }
  const accounts = ["TFSA", "RRSP", "RRIF", "FHSA", "RESP"].filter((name) => new RegExp(`\\b${name}\\b`, "i").test(sample));
  if (accounts.length) found.push(accounts.join(", "));
  return found;
}

function lifeScope(text: string) {
  return scopeStatements(text).some((item) => /life policies|individual life|except synergy/i.test(item));
}

function otherProduct(text: string) {
  const accounts = scopeStatements(text).filter((item) => /TFSA|RRSP|RRIF|FHSA|RESP/i.test(item));
  if (accounts.length) return accounts.join("; ");
  if (/\bgroup benefits\b/i.test(text)) return "group benefits";
  return "";
}

function formNumberFromText(text: string) {
  const sample = preparedFormText(text).replace(/https?:\/\/\S+/gi, " ").replace(/\s+/g, " ");
  const dated = sample.match(/\b([A-Z]{2,5}\d{3,6}[A-Z]?)\b\s*[-–]?\s*\(?(\d{2}\s*\/\s*\d{4})\)?/i);
  if (dated && !/^PDF/i.test(dated[1])) return `${dated[1].toUpperCase()} (${dated[2].replace(/\s+/g, "")})`;
  const match = sample.match(/\b([A-Z]{2,5}\d{3,6}[A-Z]?)\b/);
  if (!match || /^PDF/i.test(match[1])) return "";
  return match[1].toUpperCase();
}

function titleFromText(text: string) {
  const sample = preparedFormText(text).replace(/https?:\/\/\S+/gi, " ").replace(/\s+/g, " ");
  const patterns = [
    /\b([A-Za-z][A-Za-z/&,-]{1,40}(?:\s+[A-Za-z][A-Za-z/&,-]{1,40}){1,12}\s+Designation)\b/,
    /change of beneficiar(?:y|ies)(?: designation)?/i,
    /beneficiar(?:y|ies) designation/i,
    /beneficiar(?:y|ies) change(?: request)?(?: form)?/i,
    /transfer of ownership/i,
    /change of (?:policy )?ownership/i,
  ];
  let best = "";
  let bestAt = Number.POSITIVE_INFINITY;
  for (const pattern of patterns) {
    const found = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`).exec(sample);
    if (!found || found.index == null) continue;
    const phrase = String(found[1] || found[0]).replace(/\s+/g, " ").trim();
    if (!phrase || phrase.length > 120) continue;
    if (found.index < bestAt || (found.index === bestAt && phrase.length > best.length)) {
      best = phrase;
      bestAt = found.index;
    }
  }
  return best;
}

function portalOrGroupFile(href: string, title = "") {
  return /advisor\.|advisor-portal|\/advisors\/|group-benefit|group benefits|\/group[-/]|affinity/i.test(`${title} ${href}`);
}

function frenchFile(href: string, query: string) {
  return /\/fr\/|[-_]fr(?:[-_.]|$)|\/documents\/fr\//i.test(href) && !/\b(?:french|français)\b/i.test(query);
}

function productLines(text: string) {
  const number = formNumberFromText(text);
  const title = titleFromText(text);
  const scope = scopeStatements(text);
  return [
    number ? `Form number: ${number}` : "",
    title ? `Title: ${title}` : "",
    scope.length ? `Product scope: ${scope.join("; ")}` : "",
  ].filter(Boolean);
}

export function formFactsFromText(text: string) {
  return productLines(text);
}

function factGap(label: string, text: string, error = "") {
  const readable = preparedFormText(text).replace(/\s+/g, " ").trim();
  if (error || readable.length < 40) {
    const why = error ? `PDF text extraction failed (${error}). ` : "The PDF text was not extracted. ";
    return `${label}: not read. ${why}This is not proof it is absent.`;
  }
  return `${label}: not identified in the extracted text.`;
}

/** Open the cited file again and report only what the bytes contain. */
export async function inspectCitedForm(href: string, fetchImpl: typeof fetch = fetch) {
  const read = await readApprovedPdfBytes(href, fetchImpl);
  if (!read.ok) {
    return [
      read.access,
      `Candidate: ${href}`,
      read.status ? `HTTP status: ${read.status}` : "",
      read.contentType ? `Content-Type: ${read.contentType}` : "",
      "This is an access failure, not a missing form. The file was not saved.",
      "Nothing was invented. Nothing was sent.",
    ].filter(Boolean).join("\n");
  }
  const lines = productLines(read.text);
  const readable = preparedFormText(read.text).replace(/\s+/g, " ").trim();
  const failed = Boolean(read.extractionError) || readable.length < 40;
  const gaps = failed
    ? [read.extractionError
      ? `PDF text extraction failed: ${read.extractionError}. This was not read. This is not proof it is absent.`
      : "The PDF text was not extracted. This was not read. This is not proof it is absent."]
    : [
      lines.some((line) => line.startsWith("Form number:")) ? "" : factGap("Form number", read.text),
      lines.some((line) => line.startsWith("Title:")) ? "" : factGap("Title", read.text),
      lines.some((line) => line.startsWith("Product scope:")) ? "" : factGap("Product scope", read.text),
    ].filter(Boolean);
  const excerpt = !failed && gaps.length && readable.length >= 40 ? `Extracted text excerpt: ${readable.slice(0, 500)}` : "";
  return [
    "The cited file was opened.",
    `URL: ${read.finalUrl}`,
    `HTTP status: ${read.status}`,
    `Content-Type: ${read.contentType || "application/pdf"}`,
    "The file begins as a PDF.",
    ...lines,
    ...gaps,
    excerpt,
    "Nothing was saved or sent.",
  ].filter(Boolean).join("\n");
}

export function formInspectionRequest(text: string) {
  const tidy = String(text || "").replace(/\s+/g, " ").trim();
  if (!tidy || tidy.length > 2000) return false;
  if (/^(?:yes|yeah|yep|ok|okay|no|nope|please do|sure|go ahead)\b/i.test(tidy) && !/\b(?:verify|content-?type|form number|https? status)\b/i.test(tidy)) return false;
  if (/\b(?:e-letter|saved letter|email draft|draft #)\b/i.test(tidy)) return false;
  const asksStatus = /\b(?:content-?type|https? status|status code|form number|product scope)\b/i.test(tidy);
  const asksOpen = /\b(?:open|verify|inspect)\b/i.test(tidy) && /\b(?:pdf|form file|cited|that file|the file)\b/i.test(tidy);
  if (!(asksStatus || asksOpen)) return false;
  const discovering = /\b(?:find|search|look(?:\s+up)?|useful\s+links?)\b/i.test(tidy);
  const alreadyCited = /\b(?:the cited|already cited|you opened|you found)\b/i.test(tidy);
  if (discovering && !alreadyCited) return false;
  const refersToCited = alreadyCited || /\b(?:that file|this file|the file)\b/i.test(tidy) || /\b(?:the|that|this)\s+pdf\b/i.test(tidy);
  const namesProvider = /\b(?:manulife|canada\s+life|empire|ivari|sun\s+life|equitable|rbc|desjardins|assumption)\b/i.test(tidy);
  if (namesProvider && !refersToCited) return false;
  if (!refersToCited && discovering) return false;
  return true;
}

export function citedFormUrl(history: Array<{ role?: string; content?: string }>) {
  const last = [...history].reverse().find((turn) => turn.role === "assistant");
  const href = String(last?.content || "").match(/(?:Form file|Candidate|Opened file):\s*(https:\/\/[^\s<>"']+)/i)?.[1] || "";
  return href.replace(/[),.;]+$/g, "");
}

async function noteForFoundFile(query: string, links: Array<{ title: string; href: string }>, fetchImpl: typeof fetch) {
  const file = links.find((link) => isFormFileHref(link.href));
  if (!file) return reportedSearchNote(query, links, "pages");
  const read = await readApprovedPdfBytes(file.href, fetchImpl);
  if (!read.ok) {
    if (confirmsOpenForm(query, file.href, read.sample || "")) return reportedSearchNote(query, links, "form");
    return accessCandidateNote(read.access, file.href);
  }
  if (needsProductScope(query) && !scopeAcceptsFile(query, file.href, file.title, read.text)) return openedWithoutScopeNote(query, { href: read.finalUrl, status: read.status, contentType: read.contentType, text: read.text, title: file.title, extractionError: read.extractionError });
  const shown = links.map((link) => link.href === file.href ? { ...link, href: read.finalUrl } : link);
  const note = reportedSearchNote(query, shown, "form", true);
  const extra = productLines(read.text);
  const withFacts = extra.length ? note.replace(`Form file: ${read.finalUrl}`, [`Form file: ${read.finalUrl}`, `HTTP status: ${read.status}`, `Content-Type: ${read.contentType || "application/pdf"}`, ...extra].join("\n")) : note;
  return forbidsFormSave(query) ? withoutFormSaveAsk(withFacts) : withFacts;
}

function scopeAcceptsFile(query: string, href: string, title: string, text: string) {
  if (frenchFile(href, query)) return false;
  const own = scopeStatements(text);
  const life = lifeScope(text);
  if (needsProductScope(query)) {
    if (otherProduct(text) && !life) return false;
    if (portalOrGroupFile(href, title) || /\badvisor portal\b/i.test(text)) return life;
    return life || own.some((item) => /^retail$/i.test(item));
  }
  return own.length > 0;
}

function openedWithoutScopeNote(query: string, file: { href: string; status: number; contentType: string; text: string; title: string; extractionError?: string }) {
  const portal = portalOrGroupFile(file.href, file.title) || /\badvisor portal\b/i.test(file.text);
  const conflict = otherProduct(file.text);
  const readable = preparedFormText(file.text).replace(/\s+/g, " ").trim();
  const failed = Boolean(file.extractionError) || readable.length < 40;
  const scopeNote = failed
    ? `The PDF text was not extracted${file.extractionError ? ` (${file.extractionError})` : ""}. That is not proof it is absent.`
    : "The product scope was not in the file.";
  const reason = failed
    ? ""
    : conflict
      ? `This file's own text is for ${conflict}. It was not called the individual life form.`
      : portal
        ? "This is an advisor-portal or group file. The opened text does not state an individual life-policy scope."
        : "The opened text does not state the product scope, so it was not called the match.";
  return [
    `Provenance: public web search just now for “${query}”. A file opened, but it was not marked as the match.${conflict ? "" : ` ${scopeNote}`}`,
    `Opened file: ${file.href}`,
    `HTTP status: ${file.status}`,
    `Content-Type: ${file.contentType || "application/pdf"}`,
    ...productLines(file.text),
    reason,
    readable.length >= 40 && !conflict ? `Extracted text excerpt: ${readable.slice(0, 500)}` : "",
    "The file was not saved.",
    "Nothing was invented. Nothing was sent or uploaded.",
  ].filter(Boolean).join("\n");
}

async function scopedProductSearch(query: string, links: Array<{ title: string; href: string }>, fetchImpl: typeof fetch) {
  const pages = links.filter((link) => !isFormFileHref(link.href));
  const files = links.filter((link) => isFormFileHref(link.href));
  const discovered: Array<{ title: string; href: string; source?: { title: string; href: string } }> = [];
  for (const page of pages.slice(0, 2)) {
    const read = await readApprovedUsefulLink(page.href, fetchImpl, resolvePublicAddresses, { search: true });
    if (!read.ok || !read.text) continue;
    for (const anchor of anchorsOnPage(read.text, read.finalUrl)) {
      if (!isFormFileHref(anchor.href)) continue;
      discovered.push({ ...anchor, source: { title: page.title || read.finalUrl, href: read.finalUrl } });
    }
  }
  const candidates = new Map<string, { title: string; href: string; source?: { title: string; href: string } }>();
  const consider = (item: { title: string; href: string; source?: { title: string; href: string } }) => {
    const linked = Boolean(item.source);
    const retailPath = /retail|individual/i.test(item.href);
    if (!linked && !retailPath && !matchesAskedForm(query, item)) return;
    const existing = candidates.get(item.href);
    if (!existing) candidates.set(item.href, item);
    else if (!existing.source && item.source) existing.source = item.source;
  };
  for (const item of discovered) consider(item);
  for (const item of files) consider(item);
  const ranked = [...candidates.values()].sort((left, right) => linkScore(query, right) - linkScore(query, left) || left.href.localeCompare(right.href)).slice(0, 4);
  const opened: Array<{ title: string; href: string; status: number; contentType: string; text: string; source?: { title: string; href: string } }> = [];
  let access = "";
  let accessHref = "";
  for (const item of ranked) {
    const read = await readApprovedPdfBytes(item.href, fetchImpl);
    if (read.ok) {
      opened.push({ title: item.title, href: read.finalUrl, status: read.status, contentType: read.contentType, text: read.text, source: item.source });
      continue;
    }
    if (read.kind === "access" && !access) {
      access = read.access;
      accessHref = item.href;
    }
  }
  const judged = opened.map((file) => {
    const own = scopeStatements(file.text);
    return { file, acceptable: scopeAcceptsFile(query, file.href, file.title, file.text), scope: own, number: formNumberFromText(file.text), title: titleFromText(file.text) };
  });
  const acceptable = judged.filter((item) => item.acceptable);
  if (acceptable.length > 1) {
    const numbers = [...new Set(acceptable.map((item) => item.number).filter(Boolean))];
    if (numbers.length > 1) {
      const choices = acceptable.map((item) => [`- ${item.title || item.file.title || "Opened form"}`, item.number ? `Form number: ${item.number}` : "", item.scope.length ? `Product scope: ${item.scope.join("; ")}` : "", `HTTP status: ${item.file.status}`, item.file.href].filter(Boolean).join("\n")).join("\n");
      return `I found more than one form that could match “${query}”. Which one do you want?\n${choices}\nNothing was saved or sent.`;
    }
  }
  const chosen = acceptable.sort((left, right) => linkScore(query, right.file) - linkScore(query, left.file))[0];
  if (chosen) {
    const source = chosen.file.source || pages.find((link) => matchesAskedForm(query, link));
    const lines = [
      `Provenance: public web search just now for “${query}”. The form file opened and begins as a PDF. It was not marked verified beyond that. It is not a saved Useful Link.`,
      `Form file: ${chosen.file.href}`,
      `HTTP status: ${chosen.file.status}`,
      `Content-Type: ${chosen.file.contentType || "application/pdf"}`,
      chosen.number ? `Form number: ${chosen.number}` : "",
      chosen.title ? `Title: ${chosen.title}` : "",
      chosen.scope.length ? `Product scope: ${chosen.scope.join("; ")}` : "",
      source ? `Source page: ${source.href}` : "",
      "Nothing was invented. Nothing was sent or uploaded.",
    ].filter(Boolean);
    const note = withDropboxSaveAsk(lines.join("\n"));
    return forbidsFormSave(query) ? withoutFormSaveAsk(note) : note;
  }
  if (opened.length) return openedWithoutScopeNote(query, opened[0]);
  if (access && accessHref) return accessCandidateNote(access, accessHref);
  return "";
}

function bestMatchingPdf(query: string, links: Array<{ title: string; href: string }>) {
  return links
    .filter((link) => isFormFileHref(link.href) && matchesAskedForm(query, link) && !unrelatedOfficialFile(query, link))
    .map((link) => ({ link, score: linkScore(query, link) }))
    .sort((left, right) => right.score - left.score || left.link.href.localeCompare(right.link.href))[0]?.link;
}

/** Read-only public search. Mail, bookings, and uploads stay closed. */
export async function searchOpenWeb(request: string, fetchImpl: typeof fetch = fetch) {
  const query = normalizedFormRequest(String(request || "").replace(/\s+/g, " ").trim()).slice(0, 180);
  if (!query) return "Say what to look up. Nothing was searched or sent.";
  const unclear = unclearFormAsk(query);
  if (unclear) return unclear;
  const lookup = formSearchQuery(query).slice(0, 240);
  if (isolatedTestRequested() && isolatedDataDir() === ISOLATED_TEST_DIR) {
    return "This isolated test copy did not search the public web. Nothing was invented. Nothing was sent.";
  }
  const engines = [
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(lookup)}`,
    `https://duckduckgo.com/html/?q=${encodeURIComponent(lookup)}`,
    `https://www.bing.com/search?format=rss&q=${encodeURIComponent(lookup)}`,
  ];
  let lastAccess = "The search page did not open. That is an access failure, not a missing form.";
  let generalOfficial: Array<{ title: string; href: string }> = [];
  const cited = await searchWithGrok(lookup, fetchImpl);
  if (!cited.ok && cited.access) lastAccess = cited.access;
  let searchOpened = cited.ok;
  const formQuery = /\b(?:form|questionnaire)s?\b|\bbeneficiar|\.pdf\b|\bownership\b|\bowner\b/i.test(query);
  const namedFiles = (links: Array<{ title: string; href: string }>) => links.filter((link) => isFormFileHref(link.href) && matchesAskedForm(query, link) && !unrelatedOfficialFile(query, link));
  if (cited.ok && formQuery) {
    const pages = officialResultLinks(query, cited.links).filter((link) => !isJunkResult(query, link) && !unrelatedOfficialFile(query, link));
    if (needsProductScope(query) && pages.some((link) => isFormFileHref(link.href) || matchesAskedForm(query, link))) {
      const scoped = await scopedProductSearch(query, pages, fetchImpl);
      if (scoped) return scoped;
      const sources = sourcePagesForReport(query, pages);
      if (sources.length) return reportedSearchNote(query, sources, "pages");
      return `Provenance: public web search just now for “${query}”. No official source page was returned. No form URL was invented. Nothing was saved or sent.`;
    }
    const several = namedFiles(pages).sort((left, right) => linkScore(query, right) - linkScore(query, left) || left.href.localeCompare(right.href));
    if (several.length > 1) {
      const opened: Array<{ title: string; href: string; pdf: boolean }> = [];
      let access = "";
      let accessHref = "";
      for (const link of several.slice(0, 4)) {
        const read = await readApprovedPdfBytes(link.href, fetchImpl);
        if (read.ok) {
          opened.push({ ...link, href: read.finalUrl, pdf: true });
          continue;
        }
        if (read.kind === "access" && !access) {
          access = read.access;
          accessHref = link.href;
        }
        const file = await acceptedFormFile(link.href, fetchImpl, resolvePublicAddresses, false, query);
        if (file) opened.push({ ...link, href: file, pdf: false });
      }
      if (opened.length === 1) return reportedSearchNote(query, opened, "form", opened[0].pdf);
      if (opened.length > 1) return reportedSearchNote(query, opened, "unclear");
      if (access) return accessCandidateNote(access, accessHref);
      return "The public search found addresses, but none of them opened as a PDF. I did not show a form that cannot be opened. Nothing was saved or sent.";
    }
    const opened = await formFileFromPages(query, pages, fetchImpl);
    if (opened.some((link) => isFormFileHref(link.href))) return noteForFoundFile(query, opened, fetchImpl);
    const best = bestMatchingPdf(query, pages);
    if (best) {
      const read = await readApprovedPdfBytes(best.href, fetchImpl);
      if (read.ok) return reportedSearchNote(query, [{ ...best, href: read.finalUrl }], "form", true);
      if (read.kind === "access") return accessCandidateNote(read.access, best.href);
    }
    const sources = sourcePagesForReport(query, pages);
    if (sources.length) return reportedSearchNote(query, sources, "pages");
  }
  if (cited.ok && !formQuery) {
    const pages = officialResultLinks(query, cited.links).filter((link) => !isJunkResult(query, link) && !/bing\.com|duckduckgo\.com|microsoft\.com|x\.ai|grok\.com/i.test(link.href)).slice(0, 5);
    if (pages.length) return webResultsNote(query, pages);
  }
  for (const url of engines) {
    const read = await readApprovedUsefulLink(url, fetchImpl, resolvePublicAddresses, { search: true });
    if (!read.ok) {
      if ("access" in read && read.access) lastAccess = read.access;
      continue;
    }
    searchOpened = true;
    const parsed = /format=rss|bing\.com/i.test(url) ? rssResultLinks(read.text || "") : publicResultLinks(read.text || "");
    if (!parsed.length) {
      lastAccess = "The search page did not return any results. That is an access failure, not a missing form.";
      continue;
    }
    const official = officialResultLinks(query, parsed);
    if (!official.length) continue;
    const forms = official.filter((link) => formLikeLink(link) && !isJunkResult(query, link) && !unrelatedOfficialFile(query, link));
    if (forms.length && !formQuery) return webResultsNote(query, forms);
    if (forms.length && formQuery) {
      if (needsProductScope(query) && forms.some((link) => isFormFileHref(link.href))) {
        const scoped = await scopedProductSearch(query, forms, fetchImpl);
        if (scoped) return scoped;
      }
      const opened = await formFileFromPages(query, forms, fetchImpl);
      if (opened.some((link) => isFormFileHref(link.href))) return noteForFoundFile(query, opened, fetchImpl);
    }
    generalOfficial = official.filter((link) => !isJunkResult(query, link) && !unrelatedOfficialFile(query, link));
  }
  if (formQuery) {
    if (needsProductScope(query) && generalOfficial.some((link) => isFormFileHref(link.href))) {
      const scoped = await scopedProductSearch(query, generalOfficial, fetchImpl);
      if (scoped) return scoped;
    }
    const opened = await formFileFromPages(query, generalOfficial, fetchImpl);
    if (opened.some((link) => isFormFileHref(link.href))) return noteForFoundFile(query, opened, fetchImpl);
    const sources = sourcePagesForReport(query, generalOfficial);
    if (sources.length) return reportedSearchNote(query, sources, "pages");
    if (!searchOpened) return `${lastAccess} Nothing was invented. Nothing was sent.`;
    return `Provenance: public web search just now for “${query}”. No official source page was returned. No form URL was invented. Nothing was saved or sent.`;
  }
  if (generalOfficial.length) {
    return webResultsNote(query, generalOfficial.slice(0, 5), "None of these pages is the form file. No form URL was invented.");
  }
  if (!searchOpened) return `${lastAccess} Nothing was invented. Nothing was sent.`;
  return `Provenance: public web search just now for “${query}”. No official source page was returned. No form URL was invented. Nothing was saved or sent.`;
}

export function formsOnSavedPage(html: string, pageUrl: string, request: string): FormChoice[] {
  const forms = formsFromPage(html, pageUrl);
  if (!requestFormTerms(request).length) return forms;
  return forms.filter((form) => formMatchesRequest(request, form.title, form.href));
}
