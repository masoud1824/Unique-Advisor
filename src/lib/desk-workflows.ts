export type DeliveryPacket = {
  kind: "card" | "letter" | "newsletter" | "form" | "campaign";
  recipients: Array<{ name: string; email: string }>;
  subject: string;
  design: string;
  body: string;
  attachments: string[];
};

export type ToolResult = { ok: true; detail: string } | { ok: false; error: string };

export function approvalFingerprint(packet: DeliveryPacket) {
  const people = packet.recipients.map((person) => `${person.name}<${person.email}>`).sort();
  const files = [...packet.attachments].sort();
  return [packet.kind, people.join("|"), packet.subject, packet.design, packet.body, files.join("|")].join("\n");
}

export function confirmationText(packet: DeliveryPacket) {
  const who = packet.recipients.map((person) => `${person.name} <${person.email || "no email on file"}>`).join(", ") || "no recipient";
  const files = packet.attachments.length ? packet.attachments.join(", ") : "none";
  const label = packet.kind === "card" ? "e-card" : packet.kind === "letter" ? "e-letter" : packet.kind === "form" ? "form" : packet.kind === "campaign" ? "campaign" : "newsletter";
  return [
    `Just to confirm: send this ${label} “${packet.subject}” to ${who}?`,
    `Design: ${packet.design || "none"}`,
    `Attachments: ${files}`,
    "This approval is only for this version and these recipients. A revision withdraws it.",
  ].join("\n");
}

export function approvalStillValid(approved: string, packet: DeliveryPacket) {
  return approved === approvalFingerprint(packet);
}

export function contactDeliveryBlock(tags: string, email: string) {
  const unsubscribed = String(tags || "").split(",").some((tag) => tag.trim().toLowerCase() === "unsubscribed");
  if (unsubscribed) return "Unsubscribed";
  if (!String(email || "").trim()) return "No email is recorded";
  return "";
}

export type NewsletterCandidate = { id: number; title: string; articles: Array<{ title: string; body: string }> };

function namedCopyId(text: string) {
  const source = String(text || "");
  if (/\bdid not open or change\b/i.test(source)) return 0;
  const ids = [
    ...source.matchAll(/\bsaved copy:?\s*#\s*(\d+)\b/gi),
    ...source.matchAll(/\b(?:newsletter\s+)?cop(?:y|ies)\s+#\s*(\d+)\b/gi),
    ...source.matchAll(/\bnewsletter\s+#\s*(\d+)\b/gi),
    ...source.matchAll(/\b(?:newsletter|issue|copy)\s+(?:number|no\.?|#)\s*(\d+)\b/gi),
  ].map((match) => Number(match[1]));
  const unique = [...new Set(ids)];
  return unique.length === 1 ? unique[0] : 0;
}

function namesOpenDraft(text: string) {
  return /\b(?:the|this|that)\s+open\b/i.test(String(text || "")) || /\bcurrently open\b/i.test(String(text || ""));
}

export function chooseOpenNewsletter<T extends NewsletterCandidate>(issues: T[], request: string, lastAssistant = "", preferredId = 0) {
  const haystack = `${request}\n${lastAssistant}`;
  const lowered = haystack.toLowerCase();
  const quoted = [...haystack.matchAll(/[“"]([^"”]{2,80})[”"]/g)].map((match) => match[1].trim().toLowerCase());
  const byArticle = issues.filter((issue) => issue.articles.some((article) => quoted.includes(article.title.toLowerCase())));
  if (byArticle.length === 1) return byArticle[0];
  const byLoose = issues.filter((issue) => issue.articles.some((article) => {
    const title = article.title.trim().toLowerCase();
    return title.length > 3 && lowered.includes(title);
  }));
  if (byLoose.length === 1) return byLoose[0];
  const byTitle = issues.filter((issue) => issue.title.trim().length > 3 && lowered.includes(issue.title.toLowerCase()));
  if (byTitle.length === 1) return byTitle[0];
  if (byTitle.length > 1) {
    const names = new Set(byTitle.map((issue) => issue.title.trim().toLowerCase()));
    if (names.size === 1) {
      const explicit = namedCopyId(request);
      const fromRequest = explicit ? byTitle.find((issue) => issue.id === explicit) : undefined;
      if (fromRequest) return fromRequest;
      const preferred = Number(preferredId) > 0 ? byTitle.find((issue) => issue.id === Number(preferredId)) : undefined;
      if (preferred) return preferred;
      if (namesOpenDraft(request)) {
        const fromOpen = namedCopyId(lastAssistant);
        const openDraft = fromOpen ? byTitle.find((issue) => issue.id === fromOpen) : undefined;
        if (openDraft) return openDraft;
      }
      const requestNamesTitle = [...names].some((name) => request.toLowerCase().includes(name));
      if (!requestNamesTitle) {
        const fromChat = namedCopyId(lastAssistant);
        const remembered = fromChat ? byTitle.find((issue) => issue.id === fromChat) : undefined;
        if (remembered) return remembered;
      }
      return null;
    }
  }
  const copy = namedCopyId(request) || namedCopyId(lastAssistant);
  if (copy) {
    const found = issues.find((issue) => issue.id === copy);
    if (found) return found;
  }
  return issues.length === 1 ? issues[0] : null;
}

/** Same-title copies that were not identified by a saved-copy number or an open draft. */
export function newsletterCopyAmbiguity<T extends NewsletterCandidate>(issues: T[], request: string, lastAssistant = "", preferredId = 0) {
  if (chooseOpenNewsletter(issues, request, lastAssistant, preferredId)) return [] as T[];
  const lowered = `${request}\n${lastAssistant}`.toLowerCase();
  const titled = issues.filter((issue) => issue.title.trim().length > 3 && lowered.includes(issue.title.toLowerCase()));
  const names = new Set(titled.map((issue) => issue.title.trim().toLowerCase()));
  return titled.length > 1 && names.size === 1 ? titled : [];
}

export function newsletterCopyQuestion(copies: NewsletterCandidate[]) {
  const title = copies[0]?.title || "that newsletter";
  const list = copies.map((copy) => `saved copy #${copy.id}`).join(", ");
  return `There are ${copies.length} saved copies of “${title}”: ${list}. Tell me which saved copy to use. I did not open or change any of them. Nothing was sent.`;
}

export function reviseNamedParagraph(body: string, instruction: string) {
  const parts = String(body || "").split(/\n\n/);
  const content = parts
    .map((part, index) => ({ part, index }))
    .filter((item) => item.part.trim() && !/^dear\b/i.test(item.part.trim()));
  const words = ["first", "second", "third", "fourth"];
  const found = String(instruction || "").match(/\b(first|second|third|fourth)(?:\s+[a-z]+){0,3}\s+paragraph\b/i)
    || String(instruction || "").match(/\bparagraph\s+(one|two|three|four)\b/i);
  if (!found) return { body: parts.join("\n\n"), changed: false, already: false, index: -1, label: "" };
  const ordinalWord = found[1].toLowerCase();
  const ordinal = words.indexOf(ordinalWord) >= 0 ? words.indexOf(ordinalWord) : ["one", "two", "three", "four"].indexOf(ordinalWord);
  const target = content[ordinal];
  const tidy = String(instruction || "").replace(/\s+/g, " ").trim();
  const quoted = tidy.match(/[“"‘']([^"”‘’']{2,500})[”"’']/);
  const led = tidy.match(/\b(?:so it reads|so it says|so that it says|so that it reads|should say|should read|now says|now reads|to say|to read|to|with)\s+([\s\S]+)/i);
  let replacement = String(quoted?.[1] || led?.[1] || "").trim().replace(/^(?:say|read|be|become|the following:|this:)\s+/i, "");
  if (!replacement) {
    const colon = tidy.match(/\bparagraph\b[^:]{0,60}:\s+([\s\S]+)/i);
    replacement = colon?.[1]?.trim() || "";
  }
  replacement = replacement.replace(/^[“"‘']+/, "").replace(/[”"’']+$/, "");
  replacement = (replacement.split(/\b(?:keep|leave|don't|do not|without changing|the other|the rest|nothing else|and show|show the|preview|nothing was|unchanged)\b/i)[0] || "").trim();
  replacement = replacement.replace(/\s+/g, " ").replace(/^[,:;\s]+/, "").replace(/[.!?]+$/g, "").trim();
  if (!target || replacement.length < 2) return { body: parts.join("\n\n"), changed: false, already: false, index: target?.index ?? -1, label: "" };
  if (/\b(?:change|replace|revise|rewrite|update|edit)\s+the\b/i.test(replacement)) {
    return { body: parts.join("\n\n"), changed: false, already: false, index: target.index, label: "" };
  }
  const sentence = `${replacement.charAt(0).toUpperCase()}${replacement.slice(1)}`.replace(/[.!?]+$/g, "") + ".";
  if (parts[target.index] === sentence) {
    return { body: parts.join("\n\n"), changed: false, already: true, index: target.index, label: words[ordinal] || words[0] };
  }
  const next = parts.slice();
  next[target.index] = sentence;
  const preserved = next.every((part, index) => index === target.index || part === parts[index]);
  if (!preserved || next.length !== parts.length) return { body: parts.join("\n\n"), changed: false, already: false, index: target.index, label: "" };
  return { body: next.join("\n\n"), changed: true, already: false, index: target.index, label: words[ordinal] || words[0] };
}

export const ACCEPTANCE_FORM: FormChoice = {
  title: "Acceptance — ivari life application",
  href: "https://example.invalid/acceptance/ivari-life-application.pdf",
  purpose: "Fictional life application kept with the Acceptance useful link",
  jurisdiction: "Ontario",
  version: "acceptance-2026-11-18",
};

export function acceptanceFormFallback(label: string): FormChoice[] {
  return /acceptance/i.test(label) ? [ACCEPTANCE_FORM] : [];
}

export function claimDelivery(sent: Set<string>, fingerprint: string, tool: () => ToolResult): ToolResult & { delivered: boolean } {
  if (sent.has(fingerprint)) return { ok: false, error: "Already sent. I did not send it again.", delivered: false };
  const result = tool();
  if (!result.ok) return { ok: false, error: result.error || "The delivery tool failed.", delivered: false };
  sent.add(fingerprint);
  return { ok: true, detail: result.detail, delivered: true };
}

export type SavedLink = { label: string; url: string };
export type FormChoice = { title: string; href: string; purpose: string; jurisdiction: string; version: string };

/** Known Canadian insurers. Longer phrases are tried first. Needles identify that same company on a saved link or its address. */
const INSURER_ALIASES: Array<{ phrase: string; needles: string[] }> = [
  { phrase: "industrial alliance", needles: ["industrial alliance"] },
  { phrase: "canada life", needles: ["canada life", "canadalife"] },
  { phrase: "assumption life", needles: ["assumption"] },
  { phrase: "equitable life", needles: ["equitable"] },
  { phrase: "rbc insurance", needles: ["rbc insurance", "rbcinsurance", "rbc"] },
  { phrase: "empire life", needles: ["empire"] },
  { phrase: "bmo insurance", needles: ["bmo insurance", "bmoinsurance", "bmo"] },
  { phrase: "sun life", needles: ["sun life", "sunlife"] },
  { phrase: "rbc life", needles: ["rbc insurance", "rbcinsurance", "rbc"] },
  { phrase: "bmo life", needles: ["bmo insurance", "bmoinsurance", "bmo"] },
  { phrase: "manulife", needles: ["manulife"] },
  { phrase: "desjardins", needles: ["desjardins"] },
  { phrase: "equitable", needles: ["equitable"] },
  { phrase: "assumption", needles: ["assumption"] },
  { phrase: "empire", needles: ["empire"] },
  { phrase: "ivari", needles: ["ivari"] },
  { phrase: "bmo", needles: ["bmo insurance", "bmoinsurance", "bmo"] },
  { phrase: "rbc", needles: ["rbc insurance", "rbcinsurance", "rbc"] },
].sort((left, right) => right.phrase.length - left.phrase.length);

const GENERIC_COMPANY_WORDS = new Set(["life", "insurance", "financial", "assurance", "company", "mutual", "group", "the", "and"]);
const FROM_STOP = new Set(["form", "forms", "useful", "link", "links", "page", "library", "saved", "and", "then", "with", "please", "the", "a", "an"]);

function foldCompany(value: string) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[\u00ad\u200b-\u200d\ufeff]/g, "")
    .replace(/assomption/g, "assumption");
}

function hayHasNeedle(haystack: string, needle: string) {
  const hay = foldCompany(haystack);
  const escaped = foldCompany(needle).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return false;
  if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`).test(hay)) return true;
  const compact = escaped.replace(/[^a-z0-9]+/g, "");
  return compact.length >= 6 && hay.includes(compact);
}

function insurerMatch(text: string) {
  const folded = foldCompany(text);
  return INSURER_ALIASES.find((alias) => new RegExp(`\\b${alias.phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(folded)) || null;
}

function fromClause(request: string) {
  const match = foldCompany(request).match(/\bfrom\s+([a-z0-9]+(?:[ '&-][a-z0-9]+){0,5})/);
  if (!match) return "";
  const words: string[] = [];
  for (const word of match[1].split(/[^a-z0-9]+/).filter(Boolean)) {
    if (FROM_STOP.has(word)) break;
    words.push(word);
    if (words.length === 4) break;
  }
  return words.join(" ");
}

/** The company named in the request. "RBC life" is RBC Insurance. "from Useful Links" is not a company. */
export function requestedCompany(request: string) {
  const spoken = fromClause(request);
  const spokenKnown = spoken ? insurerMatch(spoken) : null;
  if (spokenKnown) return spokenKnown;
  const known = insurerMatch(request);
  if (known) return known;
  const words = spoken.split(/\s+/).filter((word) => word && word.length > 2 && !GENERIC_COMPANY_WORDS.has(word));
  if (!words.length) return null;
  return { phrase: words.join(" "), needles: [words.join(" ")] };
}

export function insurerIn(text: string) {
  return requestedCompany(text)?.phrase || "";
}

export function savedLinkMatchesRequest(request: string, link: SavedLink) {
  const company = requestedCompany(request);
  if (!company) return true;
  return company.needles.some((needle) => hayHasNeedle(`${link.label} ${link.url}`, needle));
}

export function linksForInsurer(links: SavedLink[], request: string) {
  if (!requestedCompany(request)) return [];
  return links.filter((link) => savedLinkMatchesRequest(request, link));
}

export function isAcceptanceFixture(label: string) {
  return /^acceptance\b/i.test(String(label || "").trim());
}

function linkHay(link: SavedLink) {
  try {
    return `${link.label} ${decodeURIComponent(link.url)}`.toLowerCase();
  } catch {
    return `${link.label} ${link.url}`.toLowerCase();
  }
}

function linkFormHits(link: SavedLink, terms: string[]) {
  const hay = linkHay(link);
  return terms.filter((term) => termSeen(term, hay)).length;
}

function linkNamesOtherCompany(link: SavedLink, request: string) {
  const company = requestedCompany(request);
  if (!company) return false;
  const hay = linkHay(link);
  return INSURER_ALIASES.some((alias) => {
    if (alias.phrase === company.phrase || alias.needles.some((needle) => company.needles.includes(needle))) return false;
    return hayHasNeedle(hay, alias.phrase);
  });
}

function preferNamedLabel(links: SavedLink[], request: string) {
  if (links.length <= 1) return links;
  const folded = request.toLowerCase();
  const named = links.filter((link) => {
    const label = link.label.trim().toLowerCase();
    return label.length > 3 && folded.includes(label);
  });
  return named.length === 1 ? named : links;
}

/** Prefer the saved form named in the request over a generic forms page for the same company. */
export function chooseSavedLink(links: SavedLink[], request: string) {
  const matched = linksForInsurer(links, request);
  const terms = requestFormTerms(request);
  const extras = terms.length
    ? links.filter((link) => !matched.includes(link) && linkFormHits(link, terms) === terms.length && !linkNamesOtherCompany(link, request))
    : [];
  const pool = [...matched, ...extras];
  if (terms.length && pool.length) {
    const best = Math.max(...pool.map((link) => linkFormHits(link, terms)));
    if (best > 0) return preferNamedLabel(pool.filter((link) => linkFormHits(link, terms) === best), request);
  }
  return preferNamedLabel(matched, request);
}

/** The live insurer page, without the labelled Acceptance fixture. */
export function insurerLinksForFill(links: SavedLink[], request: string) {
  return linksForInsurer(links, request).filter((link) => !isAcceptanceFixture(link.label));
}

export function audienceTag(tags: string[], request: string) {
  const folded = String(request || "").toLowerCase();
  const unique = [...new Set(tags.map((tag) => tag.trim()).filter((tag) => tag.length > 2))];
  const hits = unique.filter((tag) => {
    const needle = tag.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${needle}s?\\b`, "i").test(folded);
  });
  hits.sort((left, right) => right.length - left.length || left.localeCompare(right));
  return hits[0] || "";
}

function absoluteHref(href: string, pageUrl: string) {
  try {
    return new URL(href, pageUrl).href;
  } catch {
    return "";
  }
}

function nearby(text: string, index: number) {
  return text.slice(Math.max(0, index - 180), index + 180).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

function labeled(text: string, pattern: RegExp) {
  const found = text.match(pattern);
  return found?.[1]?.trim() || "unknown";
}

function decodeText(value: string) {
  return value
    .replace(/&#8217;|&#039;|&rsquo;/gi, "'")
    .replace(/&|&#038;/gi, "&")
    .replace(/"/gi, '"')
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const FORM_NOISE = new Set(["form", "forms", "from", "with", "that", "this", "your", "please", "find", "search", "need", "want", "show", "open", "look", "send", "file", "link", "links", "official", "canadian", "provider", "providers", "individual", "insurance", "useful", "page", "here", "pdf", "life", "policy", "request", "requested", "change", "online", "websites", "website", "saved", "canada", "only", "search", "websites"]);

const FORM_INSURER_NAMES = ["canada life", "canadalife", "sun life", "sunlife", "empire life", "assumption life", "equitable life", "industrial alliance", "rbc life", "rbc insurance", "rbcinsurance", "bmo life", "bmo insurance", "bmoinsurance", "manulife", "equitable", "ivari", "desjardins", "assumption", "empire", "bmo", "rbc"];

/** Words that name the form. Insurer, country, and generic words such as "change" do not count. */
export function requestFormTerms(request: string) {
  let text = String(request || "").toLowerCase();
  for (const name of FORM_INSURER_NAMES) text = text.replace(new RegExp(`\\b${name}\\b`, "g"), " ");
  const terms = text.split(/[^a-z0-9]+/).filter((word) => word.length > 3 && !FORM_NOISE.has(word) && !/^\d+$/.test(word));
  return [...new Set(terms)];
}

function termSeen(term: string, hay: string) {
  if (term === "owner" || term === "ownership") return /owner|ownership|policyowner/.test(hay);
  if (term === "beneficiary" || term === "beneficiaries" || term === "designation") return /benefici|designat/.test(hay);
  if (term === "withdrawal" || term === "withdraw") return /withdraw/.test(hay);
  return hay.includes(term);
}

function formLabel(title: string, href: string) {
  const label = String(title || "").trim();
  let file = "";
  try { file = decodeURIComponent(new URL(href).pathname.split("/").pop() || "").replace(/[-_]+/g, " "); } catch { file = ""; }
  const human = label && label !== href && !/^https?:/i.test(label) && !/^\d+$/.test(label) ? label : "";
  return `${human} ${file}`.trim().toLowerCase();
}

const WORD_PATTERN: Record<string, string> = {
  owner: "owner(?:ship)?|policyowner",
  ownership: "owner(?:ship)?|policyowner",
  beneficiary: "beneficiar(?:y|ies)?|designation",
  beneficiaries: "beneficiar(?:y|ies)?|designation",
  designation: "beneficiar(?:y|ies)?|designation",
  withdrawal: "withdraw(?:al)?",
  withdraw: "withdraw(?:al)?",
};

/** The company named in the request, from a known insurer or from "from …". */
export function requestedCompanyTokens(request: string) {
  const company = requestedCompany(request);
  if (!company) return [];
  return [...new Set(company.phrase.split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !GENERIC_COMPANY_WORDS.has(word)))];
}

function changeObject(request: string) {
  const match = String(request || "").toLowerCase().match(/\b(?:change|transfer)\s+of\s+(?:policy\s+|the\s+)?([a-z][a-z ]{0,40}?)(?:\s+form\b|\s+from\b|\s*$)/);
  if (!match) return "";
  const words = match[1].trim().split(/[^a-z]+/).filter((word) => word.length > 2 && !["policy", "the", "form"].includes(word));
  if (!words.length) return "";
  return words.map((word) => WORD_PATTERN[word] || word).join(".{0,20}");
}

/** The file title has to be the form that was asked for. A related form from the same company is not a match. */
export function formMatchesRequest(request: string, title: string, href = "") {
  const hay = formLabel(title, href);
  const object = changeObject(request);
  if (object) return new RegExp(`(?:change|transfer) of (?:policy |the )?(?:${object})|(?:${object}) change`, "i").test(hay);
  const terms = requestFormTerms(request);
  if (!terms.length) return false;
  if (terms.includes("usage") && terms.includes("drug")) {
    if (/expense|benefit|flyer|claim|authorization|prior/.test(hay)) return false;
    return terms.filter((term) => term !== "usage").every((term) => termSeen(term, hay));
  }
  return terms.every((term) => termSeen(term, hay));
}

/** Search wording that names the form, so a related file is not what gets cited. */
export function formSearchQuery(request: string) {
  const text = String(request || "").replace(/\s+/g, " ").trim();
  const object = text.match(/\b(?:change|transfer)\s+of\s+(?:policy\s+|the\s+)?([a-z][a-z ]{0,40}?)(?:\s+form\b|\s+from\b|\s*$)/i)?.[1]?.trim();
  if (object && /\bowner/.test(object)) return `${text} "change of policy ownership" OR "change of ownership" filetype:pdf`;
  if (object) return `${text} "change of ${object}" OR "transfer of ${object}" filetype:pdf`;
  if (/\bquestionnaire\b/i.test(text)) return `${text} official questionnaire`.slice(0, 180);
  return `${text} filetype:pdf`;
}

/** A file that names a different service than the one requested. */
export function formConflictsRequest(request: string, title: string, href = "") {
  const asked = requestFormTerms(request);
  if (!asked.length || formMatchesRequest(request, title, href)) return false;
  const extras = requestFormTerms(formLabel(title, href)).filter((word) => !/\d/.test(word) && !asked.some((term) => termSeen(term, word) || termSeen(word, term)));
  return extras.length > 0;
}

export function unclearFormAsk(request: string) {
  if (requestFormTerms(request).length) return "";
  return "I am not sure which form you want. Name the form itself, such as change of owner, beneficiary, address, loan, or withdrawal. I have not searched. Nothing was sent.";
}

export function formsFromPage(html: string, pageUrl: string): FormChoice[] {
  const forms: FormChoice[] = [];
  const seen = new Set<string>();
  const add = (form: FormChoice) => {
    if (!form.title || !/^https:\/\//i.test(form.href)) return;
    const key = `${form.title}|${form.href}`;
    if (seen.has(key)) return;
    seen.add(key);
    forms.push(form);
  };
  for (const rowMatch of html.matchAll(/<tr\b[^>]*class="[^"]*\bfg-card\b[^"]*"[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[1];
    const title = decodeText(row.match(/fg-card__title">([^<]+)/i)?.[1] || "");
    const code = decodeText(row.match(/fg-card__code">([^<]+)/i)?.[1] || "");
    const updated = decodeText(row.match(/fg-card__updated">([^<]+)/i)?.[1] || "");
    const href = absoluteHref(row.match(/href=["']([^"']+\.pdf[^"']*)["']/i)?.[1] || "", pageUrl);
    const purpose = decodeText(row.match(/data-desc="([^"]*)"/i)?.[1] || "").slice(0, 180);
    add({
      title: code ? `${title} (${code})` : title,
      href,
      purpose: purpose || "unknown",
      jurisdiction: "unknown",
      version: updated || "unknown",
    });
  }
  if (forms.length) return forms;
  for (const rowMatch of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[1];
    const link = row.match(/<a\b[^>]*class="[^"]*font-weight-bold[^"]*"[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i)
      || row.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*class="[^"]*font-weight-bold[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
    if (!link || /advisor-form-lang/i.test(link[0])) continue;
    const href = absoluteHref(link[1], pageUrl);
    const title = decodeText(link[2]).replace(/\bFile\b/g, " ").replace(/\s+/g, " ").trim();
    const code = decodeText(row.match(/<td\b[^>]*>\s*([0-9A-Z]{3,16})\s*<\/td>/i)?.[1] || "");
    const purpose = decodeText(row.match(/<span>([^<]{8,240})<\/span>/i)?.[1] || "").slice(0, 180);
    add({
      title: code && title ? `${title} (${code})` : title,
      href,
      purpose: purpose || "unknown",
      jurisdiction: "unknown",
      version: code || "unknown",
    });
  }
  if (forms.length) return forms;
  const pattern = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(pattern)) {
    const href = absoluteHref(match[1], pageUrl);
    const title = match[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (!href || !/^https:\/\//i.test(href) || !title) continue;
    if (!/\.pdf(?:$|\?)/i.test(href) && !/\bform\b/i.test(title)) continue;
    const context = nearby(html, match.index || 0);
    const stated = labeled(context, /\b(?:jurisdiction|province):\s*([^.<]{2,40})/i);
    add({
      title,
      href,
      purpose: labeled(context, /\bpurpose:\s*([^.<]{3,80})/i),
      jurisdiction: stated === "unknown" && /\bontario\b/i.test(context) ? "Ontario" : stated,
      version: labeled(context, /\bversion:\s*([^.<]{1,40})/i),
    });
  }
  return forms;
}

export function chooseForm(forms: FormChoice[], request: string): { kind: "one"; form: FormChoice } | { kind: "many"; forms: FormChoice[] } | { kind: "none" } {
  const named = requestFormTerms(request);
  if (!named.length) return forms.length ? { kind: "many", forms } : { kind: "none" };
  const eligible = forms.filter((form) => formMatchesRequest(request, form.title, form.href));
  if (eligible.length === 1) return { kind: "one", form: eligible[0] };
  if (eligible.length > 1) return { kind: "many", forms: eligible };
  return { kind: "none" };
}

export type ClientRecord = {
  path: string;
  name: string;
  modified: string;
  text: string;
  clientId: string;
  advisorId: string;
};

export function clientLookupQuery(text: string, advisorId: string) {
  const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || "";
  const clientId = text.match(/\bclient id\s*[:#]?\s*([A-Za-z0-9-]{3,40})/i)?.[1] || "";
  const policy = text.match(/\bpolicy(?:\s+number|#)?\s*[:#]?\s*([A-Za-z0-9-]{3,40})/i)?.[1] || "";
  if (!email && !clientId && !policy) return { advisorId, nameOnly: true as const, email: "", clientId: "", policy: "" };
  return { advisorId, nameOnly: false as const, email, clientId, policy };
}

export function clientFolder(records: ClientRecord[], query: { advisorId: string; clientId?: string; email?: string; policy?: string }) {
  const id = (query.clientId || "").trim().toLowerCase();
  const email = (query.email || "").trim().toLowerCase();
  const policy = (query.policy || "").trim().toLowerCase();
  if (!id && !email && !policy) return { kind: "name-only" as const };
  const mine = records.filter((record) => !record.advisorId || record.advisorId === query.advisorId);
  const hits = mine.filter((record) => {
    const haystack = `${record.path}\n${record.text}`.toLowerCase();
    if (id && (record.clientId.toLowerCase() === id || haystack.includes(id))) return true;
    if (email && haystack.includes(email)) return true;
    if (policy && haystack.includes(policy)) return true;
    return false;
  });
  const folders = [...new Set(hits.map((record) => record.path.split("/").slice(0, -1).join("/")))];
  if (!folders.length) return { kind: "missing" as const };
  if (folders.length > 1) return { kind: "conflict" as const, folders };
  return { kind: "one" as const, folder: folders[0], files: hits.filter((record) => record.path.startsWith(`${folders[0]}/`)) };
}

export function factsFromFolder(files: ClientRecord[], field: string) {
  const wanted = field.toLowerCase();
  const found = files.flatMap((file) => {
    const lines = file.text.split("\n").map((line) => line.trim()).filter((line) => line.toLowerCase().startsWith(`${wanted}:`));
    return lines.map((line) => ({
      value: line.slice(line.indexOf(":") + 1).trim(),
      file: file.name,
      modified: file.modified,
    }));
  });
  const values = [...new Set(found.map((item) => item.value).filter(Boolean))];
  const dates = found.map((item) => Date.parse(item.modified)).filter((time) => Number.isFinite(time));
  const newest = dates.length ? Math.max(...dates) : 0;
  const outdated = found.filter((item) => newest && Date.parse(item.modified) < newest);
  return {
    values,
    sources: found,
    missing: values.length === 0,
    conflict: values.length > 1,
    outdated: outdated.map((item) => item.file),
  };
}

export type DraftField = { name: string; value: string; status: "filled" | "blank" | "conflict" };

const BLANK_FIELDS = new Set(["signature", "signed", "advisor signature", "client signature"]);

export function fillFormDraft(fields: string[], facts: Record<string, { values: string[] }>): DraftField[] {
  return fields.map((name) => {
    if (BLANK_FIELDS.has(name.toLowerCase())) return { name, value: "", status: "blank" };
    const fact = facts[name.toLowerCase()];
    if (!fact || fact.values.length === 0) return { name, value: "", status: "blank" };
    if (fact.values.length > 1) return { name, value: "", status: "conflict" };
    return { name, value: fact.values[0], status: "filled" };
  });
}

export function draftPath(folder: string, title: string, existing: string[], stamp: string) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "form";
  const base = `${folder.replace(/\/$/, "")}/drafts/${slug}-${stamp}-draft.txt`;
  if (!existing.includes(base)) return base;
  return `${folder.replace(/\/$/, "")}/drafts/${slug}-${stamp}-${existing.length + 1}-draft.txt`;
}

export function previewFilled(fields: DraftField[]) {
  const lines = fields.map((field) => `- ${field.name}: ${field.status === "filled" ? field.value : field.status}`);
  return ["Filled draft preview. Nothing was submitted.", ...lines, "Signatures and unsupported answers are blank."].join("\n");
}

export const ASSISTANT_TEST_FOLDER = "/Unique Advisor/Assistant Test";

export function fictionalClients(advisorId: string): ClientRecord[] {
  const own = advisorId || "0";
  return [
    { path: `${ASSISTANT_TEST_FOLDER}/C-1001/profile.txt`, name: "profile.txt", modified: "2026-11-01", clientId: "C-1001", advisorId: own, text: "Client ID: C-1001\nName: Alex Example\nEmail: alex.example@test.invalid\nCity: Toronto\nProvince: Ontario\nPolicy number: POL-1001\nPolicy issued: 2019-04-12" },
    { path: `${ASSISTANT_TEST_FOLDER}/C-1001/address-old.txt`, name: "address-old.txt", modified: "2024-01-01", clientId: "C-1001", advisorId: own, text: "Client ID: C-1001\nCity: Hamilton\nEmail: alex.example@test.invalid" },
    { path: `${ASSISTANT_TEST_FOLDER}/C-1001/application-note.txt`, name: "application-note.txt", modified: "2026-10-02", clientId: "C-1001", advisorId: own, text: "Client ID: C-1001\nTitle: Application note\nThis is a fictional application note, not a client document." },
    { path: `${ASSISTANT_TEST_FOLDER}/C-1001/meeting-note.txt`, name: "meeting-note.txt", modified: "2026-08-01", clientId: "C-1001", advisorId: own, text: "Client ID: C-1001\nTitle: Meeting note\nMet to review a fictional policy." },
    { path: `${ASSISTANT_TEST_FOLDER}/C-2002/profile.txt`, name: "profile.txt", modified: "2026-11-02", clientId: "C-2002", advisorId: own, text: "Client ID: C-2002\nName: Sam Example\nEmail: sam.example@test.invalid\nPolicy number: POL-2002" },
    { path: `${ASSISTANT_TEST_FOLDER}/C-1001/secret.txt`, name: "secret.txt", modified: "2026-11-03", clientId: "C-1001", advisorId: "other-advisor", text: "Client ID: C-1001\nEmail: secret@test.invalid\nCity: Hidden" },
  ];
}

function sourceLine(file: string, modified: string, value: string) {
  return `${file} (${modified || "date unknown"}): ${value}`;
}

export function answerClientQuestion(records: ClientRecord[], advisorId: string, text: string) {
  const query = clientLookupQuery(text, advisorId);
  if (query.nameOnly) return "A name is not enough. Give the client ID, email, or policy number. I did not open a folder.";
  const found = clientFolder(records, query);
  if (found.kind === "missing") return `No file in ${ASSISTANT_TEST_FOLDER} matches that identifier. I did not open another client folder.`;
  if (found.kind === "conflict") return `More than one folder matches. I did not mix them:\n${found.folders.map((folder) => `- ${folder}`).join("\n")}`;
  if (found.kind !== "one") return "I could not open that client. I did not search other folders.";
  const field = /\b(city|email|province|occupation|name)\b/i.exec(text)?.[1] || "name";
  const fact = factsFromFolder(found.files, field);
  const lines = [
    `Source: fictional records in ${found.folder}. This was not read from a live client folder.`,
    `Files: ${found.files.map((file) => `${file.name} (${file.modified})`).join(", ")}`,
  ];
  if (fact.missing) lines.push(`${field}: missing. I did not invent it.`);
  else if (fact.conflict) lines.push(`${field} conflicts: ${fact.sources.map((item) => sourceLine(item.file, item.modified, item.value)).join("; ")}. I did not choose one.`);
  else lines.push(`${field}: ${fact.values[0]}. Source: ${fact.sources.map((item) => sourceLine(item.file, item.modified, item.value)).join("; ")}.`);
  if (fact.outdated.length) lines.push(`Older file not used as the only source: ${fact.outdated.join(", ")}.`);
  return lines.join("\n");
}

export function retrieveDocument(records: ClientRecord[], advisorId: string, text: string) {
  const query = clientLookupQuery(text, advisorId);
  if (query.nameOnly) return "Which client? Give the client ID, email, or policy number. I did not open a folder.";
  const found = clientFolder(records, query);
  if (found.kind !== "one") return answerClientQuestion(records, advisorId, text);
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3 && !["client", "send", "email", "document", "file", "please", "dropbox", "folder", "this"].includes(word));
  const ranked = found.files.map((file) => ({
    file,
    score: words.filter((word) => `${file.name} ${file.text}`.toLowerCase().includes(word)).length,
  })).filter((item) => item.score > 0);
  const best = ranked.reduce((highest, item) => Math.max(highest, item.score), 0);
  const matches = ranked.filter((item) => item.score === best).map((item) => item.file);
  if (matches.length === 0) return `No document in ${found.folder} matches that request. I did not open another folder.`;
  if (matches.length > 1) return `Which document?\n${matches.map((file) => `- ${file.name} (${file.modified})`).join("\n")}\nNothing was sent.`;
  const file = matches[0];
  const wantsDelivery = /\b(?:send|email|signature|sign)\b/i.test(text);
  return [
    `Document: ${file.name}`,
    `Date: ${file.modified}`,
    `Folder: ${found.folder}`,
    "Source: fictional Assistant Test record, not a live client file.",
    file.text,
    wantsDelivery ? "Tell me the recipient and whether to email it or prepare a Dropbox Sign preview. Nothing was sent." : "Nothing was emailed or sent for signature. Say if you want to email it or prepare a signature request.",
  ].join("\n");
}

export function prepareFormDraft(input: { advisorId: string; request: string; form: FormChoice; records: ClientRecord[]; sourceNote?: string }) {
  const query = clientLookupQuery(input.request, input.advisorId);
  if (query.nameOnly) return [`Form: ${input.form.title}`, `Purpose: ${input.form.purpose}`, `Jurisdiction: ${input.form.jurisdiction}`, `Version: ${input.form.version}`, `Official file: ${input.form.href}`, "Which client? Give the client ID, email, or policy number. I did not fill the form or send it."].join("\n");
  const found = clientFolder(input.records, query);
  if (found.kind !== "one") return answerClientQuestion(input.records, input.advisorId, input.request);
  const names = ["Name", "Email", "City", "Province", "Policy number", "Signature"];
  const facts = Object.fromEntries(names.map((name) => [name.toLowerCase(), factsFromFolder(found.files, name)]));
  const fields = fillFormDraft(names, facts);
  const sources = fields.flatMap((field) => {
    const fact = facts[field.name.toLowerCase()];
    if (!fact || field.status === "blank") return [`- ${field.name}: missing. Not invented.`];
    if (field.status === "conflict") return [`- ${field.name}: conflicting. ${fact.sources.map((item) => sourceLine(item.file, item.modified, item.value)).join("; ")}`];
    return [`- ${field.name}: ${field.value}. Source: ${fact.sources.map((item) => sourceLine(item.file, item.modified, item.value)).join("; ")}`];
  });
  const pdf = /\.pdf(?:$|\?)/i.test(input.form.href);
  const stamp = "2026-11-17";
  const path = draftPath(found.folder, input.form.title, [], stamp);
  return [
    `Form: ${input.form.title}`,
    `Purpose: ${input.form.purpose}`,
    `Jurisdiction: ${input.form.jurisdiction}`,
    `Version: ${input.form.version}`,
    `Official file: ${input.form.href}`,
    `Client folder: ${found.folder}`,
    input.sourceNote || "Source of facts: fictional Assistant Test records. No live client file was opened.",
    ...sources,
    pdf ? "This is a PDF. I cannot fill that file reliably, so this is a text preview only. The original was not changed." : "The original file was not changed.",
    `A new draft would be saved as ${path}. It was not saved.`,
    "You can ask me to save that new draft in Dropbox, email it to a named recipient, or prepare a Dropbox Sign preview. Nothing was sent. Signatures stay blank.",
  ].join("\n");
}
