import { configuredModelId, grokEnvKey, rejectedModelReason, XAI_BASE } from "./model-config.ts";
import { MODEL_OFF, modelTransportOpen } from "../outbound-guard.ts";
import {
  asksBirthdayAutomation,
  asksBirthdaySettings,
  asksBirthdayStatus,
  asksBirthdayTestRun,
  asksContactEligibilityTest,
  asksDeliverySimulation,
  asksManualBirthdaySend,
  asksNewsletterDesigns,
  asksSendRecord,
  asksTodaysBirthdayCards,
  agreesToSendCard,
  declinesCard,
  isBareRefusal,
  isNewsletterArticleRevision,
  tidyHeard,
} from "../advisor-intent.ts";
import { editsDraftWording } from "../delivery-audience.ts";
import { isTimeAgreement } from "../meeting-time.ts";

export type WrittenSection = { title: string; body: string };

export type WrittenDraft = {
  title: string;
  design: string;
  sections: WrittenSection[];
  letterId?: number;
};

export type WrittenDesign = { id: string; name: string; detail: string };

export type WrittenPreview = {
  id?: number;
  letterId?: number;
  kind: string;
  summary: string;
  preview: string;
  previewHtml: string;
};

export type CalendarSlot = { person: string; when: string; time: string; title: string };

export type WrittenPorts = {
  designs: WrittenDesign[];
  getDraft(): Promise<WrittenDraft | null>;
  saveDraft(draft: WrittenDraft): Promise<WrittenPreview>;
  listCards(): Promise<Array<{ title: string; message: string; image: string }>>;
  listContacts(query: string): Promise<Array<{ name: string; email: string; tags: string }>>;
  previewCard(cardTitle: string, recipient: string): Promise<{ ok: true; preview: WrittenPreview } | { ok: false; error: string }>;
  searchForms(query: string): Promise<string>;
  listAppointments(): Promise<CalendarSlot[]>;
};

export type ToolTrace = {
  name: string;
  arguments: Record<string, unknown>;
  result: string;
};

export type WrittenResult = {
  ok: boolean;
  keywordFallback: false;
  reply: string;
  actions: WrittenPreview[];
  calledModel: boolean;
  requestedModel: string;
  returnedModel: string;
  requestId: string;
  tools: ToolTrace[];
  inputTokens: number | null;
  outputTokens: number | null;
};

type ChatMessage = { role: string; content?: string | null; tool_calls?: unknown; tool_call_id?: string };

const TOOLS = [
  {
    type: "function",
    function: {
      name: "get_current_draft",
      description: "Read the newsletter draft already open for this advisor. Does not send.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "list_newsletter_designs",
      description: "List the newsletter designs this desk already has.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "save_newsletter",
      description: "Create the open newsletter draft. Use this only when starting a draft, not when editing one section. Nothing is sent.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string" },
          design: { type: "string", description: "A design id from list_newsletter_designs." },
          sections: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: { title: { type: "string" }, body: { type: "string" } },
              required: ["title", "body"],
            },
          },
        },
        required: ["title", "sections"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "revise_newsletter",
      description: "Rewrite the open newsletter. Use this for a tone change or for a title, signature, invitation, or closing edit. Keep the same number of sections. Do not book a meeting. Nothing is sent.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string" },
          sections: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: { title: { type: "string" }, body: { type: "string" } },
              required: ["title", "body"],
            },
          },
        },
        required: ["sections"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "revise_newsletter_section",
      description: "Replace only one section of the open draft. Other sections stay exactly as they are. Nothing is sent.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          section: { type: "integer", description: "1-based section number." },
          body: { type: "string", description: "The full new text of that section only." },
        },
        required: ["section", "body"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "apply_newsletter_design",
      description: "Apply one existing design to the open draft. The wording is not changed. Nothing is sent.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { design: { type: "string" } },
        required: ["design"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_cards",
      description: "List this advisor's existing card designs. Do not invent a card.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "list_contacts",
      description: "Look up contacts saved for this advisor only.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { query: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "preview_card",
      description: "Show one existing card for one saved contact. This does not send email.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          cardTitle: { type: "string" },
          recipient: { type: "string" },
        },
        required: ["cardTitle", "recipient"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_provider_forms",
      description: "Search this advisor's saved form links, then the public web only if the application allows it. Do not invent a URL.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_calendar",
      description: "Read upcoming appointments saved for this advisor only. Does not book and does not send.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_meeting",
      description: "Check a meeting time against this advisor's saved contacts and calendar. Does not book, does not contact a calendar provider, and does not send. Use this only when the advisor asked to schedule, not when a meeting is wording in a draft.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          person: { type: "string" },
          when: { type: "string", description: "The date the advisor stated." },
          time: { type: "string", description: "The start time the advisor stated." },
          minutes: { type: "integer" },
          place: { type: "string" },
          kind: { type: "string", description: "Zoom or in person, if they said which." },
        },
        required: ["person", "when", "time"],
      },
    },
  },
];

/**
 * Application locks that never reach the model.
 * Empty means the model decides, using the conversation and the open draft.
 * Calendar, search, and draft wording are not locks.
 */
export function writtenDeskBypass(text: string) {
  const tidy = tidyHeard(text);
  if (!tidy) return "empty";
  if (asksSendRecord(tidy) || asksBirthdayStatus(tidy) || asksBirthdaySettings(tidy) || asksBirthdayAutomation(tidy) || asksBirthdayTestRun(tidy) || asksManualBirthdaySend(tidy) || asksContactEligibilityTest(tidy) || asksDeliverySimulation(tidy) || asksTodaysBirthdayCards(tidy)) return "birthday-or-delivery-record";
  if (isBareRefusal(tidy) || declinesCard(tidy)) return "approval-cancel";
  if ((agreesToSendCard(tidy) || isTimeAgreement(tidy)) && tidy.split(/\s+/).length < 12) return "approval-yes";
  if (/\bcancel\b/i.test(tidy) && /\b(?:pending|approval|staged)\b/i.test(tidy) && tidy.split(/\s+/).length < 14) return "approval-cancel";
  return "";
}

/** Birthday records, send approvals, and cancellations stay in the application. Editing, search, and scheduling do not. */
export function modelWrittenTurn(text: string) {
  return writtenDeskBypass(text) === "";
}

/** Rewrite the open draft without adding or dropping a section. */
export function restylesOpenNewsletter(text: string) {
  const tidy = tidyHeard(text);
  if (/\b(?:new|another)\s+newsletters?\b/i.test(tidy)) return false;
  if (!/\bnewsletters?\b/i.test(tidy) && !/\b(?:sections?|articles?)\b/i.test(tidy)) return false;
  if (/\b(?:first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)?)\s+(?:section|article|part)\b/i.test(tidy) && !/\b(?:keep|all|every|three|whole)\b/i.test(tidy)) return false;
  return /\b(?:warm|professional|client-friendly|friendlier|tone|disclaimers?)\b/i.test(tidy)
    || (/\bkeep\b/i.test(tidy) && /\b(?:sections?|articles?|parts?)\b/i.test(tidy) && /\bnewsletters?\b/i.test(tidy));
}

/** A title, signature, invitation, closing, or tone edit of the draft already open. */
export function rewritesOpenDraft(text: string) {
  return restylesOpenNewsletter(text) || editsDraftWording(text);
}

function editsDraftFrame(text: string) {
  return editsDraftWording(text) && /\b(?:titles?|headings?|subjects?|sign\s+it|signatures?|sign-off)\b/i.test(text);
}
export function startsWrittenNewsletter(text: string) {
  const tidy = tidyHeard(text);
  if (!/\bnewsletters?\b/i.test(tidy)) return false;
  if (asksNewsletterDesigns(tidy) || isNewsletterArticleRevision(tidy) || restylesOpenNewsletter(tidy) || editsDraftWording(tidy)) return false;
  if (/\b(?:section|article)\b/i.test(tidy) && /\b(?:shorter|shorten|edit|change|rewrite|invitation)\b/i.test(tidy)) return false;
  if (/\bmake\b/i.test(tidy) && !/\bmake\s+(?:me\s+)?(?:a|an|another|new|short|brief)\b/i.test(tidy)) {
    return /\b(?:create|write|prepare|start|draft|build)\b/i.test(tidy);
  }
  return /\b(?:create|write|prepare|start|draft|make|build)\b/i.test(tidy);
}

function clip(value: string, max = 500) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function sanitizeEvidence(value: unknown) {
  return JSON.stringify(value, null, 2)
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [redacted]")
    .replace(/sk-[A-Za-z0-9_\-]+/g, "[redacted]")
    .replace(/xai-[A-Za-z0-9_\-]+/g, "[redacted]");
}

function draftText(draft: WrittenDraft | null) {
  if (!draft) return "No newsletter draft is open.";
  const sections = draft.sections.map((section, index) => `${index + 1}. ${section.title}\n${section.body}`).join("\n\n");
  return `Title: ${draft.title}\nDesign: ${draft.design}\n\n${sections}`;
}

function knownDesign(ports: WrittenPorts, id: string) {
  const wanted = String(id || "").trim().toLowerCase();
  return ports.designs.find((item) => item.id.toLowerCase() === wanted || item.name.toLowerCase() === wanted) || null;
}

export function matchWrittenCard(cards: Array<{ title: string }>, title: string) {
  const wanted = title.trim().toLowerCase();
  if (!wanted) return { ok: false as const, error: "Which card? Nothing was sent." };
  const exact = cards.filter((card) => card.title.toLowerCase() === wanted);
  const matches = exact.length ? exact : cards.filter((card) => card.title.toLowerCase().includes(wanted));
  if (matches.length !== 1) {
    return { ok: false as const, error: matches.length ? `Which card? ${[...new Set(matches.map((card) => card.title))].join(", ")}. Nothing was sent.` : "That card is not on this desk. Nothing was sent." };
  }
  return { ok: true as const, title: matches[0].title };
}

export function matchWrittenContact(people: Array<{ name: string }>, recipient: string) {
  const wanted = recipient.trim().toLowerCase();
  if (!wanted) return { ok: false as const, error: "Which contact? Nothing was sent." };
  const exact = people.filter((person) => person.name.toLowerCase() === wanted);
  const matches = exact.length ? exact : people.filter((person) => person.name.toLowerCase().includes(wanted));
  if (matches.length !== 1) {
    return { ok: false as const, error: matches.length ? `Which contact? ${matches.map((person) => person.name).join(", ")}. Nothing was sent.` : `${recipient.trim()} is not a saved contact for this advisor. Nothing was sent.` };
  }
  return { ok: true as const, name: matches[0].name };
}

export function sameAppointment(slot: CalendarSlot, person: string, when: string, time: string) {
  if (slot.person.trim().toLowerCase() !== person.trim().toLowerCase()) return false;
  const hay = `${slot.when} ${slot.time}`.toLowerCase();
  return hay.includes(when.trim().toLowerCase()) && hay.includes(time.trim().toLowerCase());
}

/** This advisor's appointments only. The list does not book. */
export function calendarListing(slots: CalendarSlot[]) {
  if (!slots.length) return "No upcoming appointments are saved for this advisor. Nothing was booked or sent.";
  return [
    "Appointments saved for this advisor only. Nothing was booked or sent.",
    ...slots.map((slot) => `${slot.when} ${slot.time} · ${slot.person} · ${slot.title}`),
  ].join("\n");
}

/**
 * Permission, missing facts, and a duplicate slot are checked here.
 * The tool never books and never contacts a calendar provider.
 */
export function proposeMeetingCheck(input: {
  person?: string;
  when?: string;
  time?: string;
  minutes?: number;
  place?: string;
  kind?: string;
  contacts: Array<{ name: string }>;
  slots: CalendarSlot[];
}) {
  const person = matchWrittenContact(input.contacts, String(input.person || ""));
  if (!person.ok) return person.error.replace("Nothing was sent.", "Nothing was booked or sent.");
  const when = String(input.when || "").trim();
  const time = String(input.time || "").trim();
  if (!when || !time) return "The date and start time are still required. I did not guess them. Nothing was booked or sent.";
  if (input.slots.some((slot) => sameAppointment(slot, person.name, when, time))) {
    return `${person.name} already has an appointment on ${when} at ${time.replace(/[.]+$/g, "")}. I did not book it again. Nothing was sent.`;
  }
  const minutes = Number(input.minutes);
  return [
    "Meeting proposal only. Nothing was booked.",
    `With: ${person.name}`,
    `Date: ${when}`,
    `Time: ${time}`,
    Number.isFinite(minutes) && minutes > 0 ? `Length: ${minutes} minutes` : "",
    String(input.place || "").trim() ? `Place: ${String(input.place).trim()}` : "",
    String(input.kind || "").trim() ? `Kind: ${String(input.kind).trim()}` : "",
    "This advisor's calendar was checked for the same person, date, and time. Approval is still required. No calendar provider was contacted. Nothing was sent.",
  ].filter(Boolean).join("\n");
}

function sameSection(left: WrittenSection, right: WrittenSection) {
  return left.title === right.title && left.body === right.body;
}

function readSections(value: unknown) {
  return Array.isArray(value) ? value.flatMap((item) => {
    const row = item && typeof item === "object" ? item as { title?: unknown; body?: unknown } : null;
    if (!row) return [];
    const title = String(row.title || "").trim().slice(0, 140);
    const body = String(row.body || "").trim().slice(0, 4000);
    return title && body ? [{ title, body }] : [];
  }).slice(0, 6) : [];
}

export async function executeWrittenTool(ports: WrittenPorts, name: string, args: Record<string, unknown>, userText: string): Promise<{ text: string; preview?: WrittenPreview }> {
  if (name === "get_current_draft") {
    return { text: draftText(await ports.getDraft()) };
  }
  if (name === "list_newsletter_designs") {
    return { text: ports.designs.map((item) => `${item.id}: ${item.name} — ${item.detail}`).join("\n") };
  }
  if (name === "save_newsletter") {
    const current = await ports.getDraft();
    const sections = Array.isArray(args.sections) ? args.sections.flatMap((item) => {
      const row = item && typeof item === "object" ? item as { title?: unknown; body?: unknown } : null;
      if (!row) return [];
      const title = String(row.title || "").trim().slice(0, 140);
      const body = String(row.body || "").trim().slice(0, 4000);
      return title && body ? [{ title, body }] : [];
    }).slice(0, 6) : [];
    if (sections.length < 1) return { text: "A newsletter needs at least one section with a title and body. Nothing was saved or sent." };
    const creating = startsWrittenNewsletter(userText);
    const rewriting = rewritesOpenDraft(userText);
    if (current && !creating) {
      if (sections.length !== current.sections.length) return { text: `Keep all ${current.sections.length} sections. Nothing was replaced or sent.` };
      const changed = sections.filter((section, index) => !sameSection(section, current.sections[index])).length;
      if (changed > 1 && !rewriting) return { text: "A draft is already open. Change one section with revise_newsletter_section, or rewrite the whole draft with revise_newsletter. Nothing was replaced or sent." };
    }
    const design = knownDesign(ports, String(args.design || current?.design || "pine"));
    const draft: WrittenDraft = {
      title: String(args.title || current?.title || "Newsletter").trim().slice(0, 120),
      design: design?.id || "pine",
      sections,
      letterId: creating ? undefined : current?.letterId,
    };
    const preview = await ports.saveDraft(draft);
    return { text: `Saved the draft. Nothing was sent.\n\n${draftText(draft)}`, preview };
  }
  if (name === "revise_newsletter") {
    if (!rewritesOpenDraft(userText)) return { text: "That request does not rewrite the whole newsletter. Nothing was changed or sent." };
    const current = await ports.getDraft();
    if (!current) return { text: "No newsletter draft is open. Nothing was changed or sent." };
    const sections = readSections(args.sections);
    if (sections.length !== current.sections.length) return { text: `Keep all ${current.sections.length} sections. Nothing was changed or sent.` };
    const draft = { ...current, title: String(args.title || current.title).trim().slice(0, 120) || current.title, sections };
    const preview = await ports.saveDraft(draft);
    return { text: `Rewrote the open newsletter. All ${sections.length} sections remain. Nothing was sent.\n\n${draftText(draft)}`, preview };
  }
  if (name === "revise_newsletter_section") {
    if (restylesOpenNewsletter(userText) || editsDraftFrame(userText)) return { text: "This request changes the open draft as a whole. Call revise_newsletter with the title and all sections. Nothing was changed or sent." };
    if (startsWrittenNewsletter(userText)) return { text: "The advisor asked for a new newsletter. Call save_newsletter. Nothing was changed or sent." };
    const current = await ports.getDraft();
    if (!current) return { text: "No newsletter draft is open. Nothing was changed or sent." };
    const index = Number(args.section) - 1;
    const body = String(args.body || "").trim().slice(0, 4000);
    if (!Number.isInteger(index) || index < 0 || index >= current.sections.length) return { text: `That section is not in the open draft. It has ${current.sections.length} sections. Nothing was changed or sent.` };
    if (!body) return { text: "The replacement section was empty. Nothing was changed or sent." };
    const sections = current.sections.map((section, item) => item === index ? { title: section.title, body } : { title: section.title, body: section.body });
    const untouched = sections.every((section, item) => item === index || sameSection(section, current.sections[item]));
    if (!untouched || sections.length !== current.sections.length) return { text: "The other sections were not left as they were. Nothing was changed or sent." };
    const draft = { ...current, sections };
    const preview = await ports.saveDraft(draft);
    return { text: `Updated only section ${index + 1}. The other sections are unchanged. Nothing was sent.\n\n${draftText(draft)}`, preview };
  }
  if (name === "apply_newsletter_design") {
    const current = await ports.getDraft();
    if (!current) return { text: "No newsletter draft is open. Nothing was changed or sent." };
    const design = knownDesign(ports, String(args.design || ""));
    if (!design) return { text: `That design is not on this desk. Available designs: ${ports.designs.map((item) => item.name).join(", ")}. Nothing was changed or sent.` };
    const draft = { ...current, design: design.id, sections: current.sections.map((section) => ({ ...section })) };
    if (draft.sections.some((section, index) => !sameSection(section, current.sections[index]))) return { text: "The wording was not left as it was. Nothing was changed or sent." };
    const preview = await ports.saveDraft(draft);
    return { text: `Applied ${design.name}. The wording is unchanged. Nothing was sent.\n\nAvailable designs:\n${ports.designs.map((item) => `${item.name} — ${item.detail}`).join("\n")}\n\n${draftText(draft)}`, preview };
  }
  if (name === "list_cards") {
    const cards = await ports.listCards();
    return { text: cards.length ? cards.map((card) => card.title).join("\n") : "No cards are saved." };
  }
  if (name === "list_contacts") {
    const rows = await ports.listContacts(String(args.query || ""));
    return { text: rows.length ? rows.map((row) => `${row.name} <${row.email || "no email"}> ${row.tags}`.trim()).join("\n") : "No matching contact is saved for this advisor." };
  }
  if (name === "preview_card") {
    const cards = await ports.listCards();
    const picked = matchWrittenCard(cards, String(args.cardTitle || ""));
    if (!picked.ok) return { text: picked.error };
    const people = await ports.listContacts(String(args.recipient || ""));
    const person = matchWrittenContact(people, String(args.recipient || ""));
    if (!person.ok) return { text: person.error };
    const shown = await ports.previewCard(picked.title, person.name);
    if (!shown.ok) return { text: shown.error };
    return { text: `${shown.preview.summary}\n\n${shown.preview.preview}\n\nNothing was sent.`, preview: shown.preview };
  }
  if (name === "search_provider_forms") {
    const query = String(args.query || "").trim();
    if (!query) return { text: "Say which provider form to look for. Nothing was searched or sent." };
    return { text: await ports.searchForms(query) };
  }
  if (name === "list_calendar") {
    return { text: calendarListing(await ports.listAppointments()) };
  }
  if (name === "propose_meeting") {
    const people = await ports.listContacts(String(args.person || ""));
    const slots = await ports.listAppointments();
    return {
      text: proposeMeetingCheck({
        person: String(args.person || ""),
        when: String(args.when || ""),
        time: String(args.time || ""),
        minutes: Number(args.minutes || 0),
        place: String(args.place || ""),
        kind: String(args.kind || ""),
        contacts: people,
        slots,
      }),
    };
  }
  return { text: "That action is not available. Nothing was sent." };
}

function systemPrompt(ports: WrittenPorts, draft: WrittenDraft | null) {
  return [
    "You are the written assistant for one signed-in advisor.",
    "Decide from the conversation and the open draft whether this is an edit, a search, or a schedule. Do not treat a keyword as the decision.",
    "If the advisor is changing the open draft, edit that draft even when the new wording mentions a meeting, Zoom, a phone call, or an invitation. That is not a booking. Call revise_newsletter or revise_newsletter_section. Do not call propose_meeting or list_calendar for a wording change.",
    "If the advisor is looking for a form, a card, or a contact, use the search tools. Do not invent a record.",
    "If the advisor asks what is on the calendar, or asks to schedule a time, use list_calendar or propose_meeting. propose_meeting does not book. The application checks that the person is this advisor's contact and that the same slot is not already saved.",
    "Ask only for a fact the request left out. Do not guess a date, a time, or a person.",
    "You cannot send mail, change another advisor's records, or approve a send.",
    "Several tool calls are allowed before the final reply.",
    `Designs: ${ports.designs.map((item) => `${item.id} (${item.name})`).join("; ")}`,
    `Open draft:\n${draftText(draft)}`,
  ].join("\n\n");
}

function shownReply(message: string, preview?: WrittenPreview) {
  let reply = String(message || "").split(/(?<=[.!\n])\s+/).filter((sentence) => {
    if (/\bnothing was (?:sent|booked)\b/i.test(sentence)) return true;
    if (/\b(?:i booked|was booked|i have booked|i've booked)\b/i.test(sentence)) return false;
    return !(/\b(?:was sent|i sent|i've sent|i have sent|email sent|has been emailed)\b/i.test(sentence) && !/\b(?:not|nothing|wasn't|cannot|can't)\b/i.test(sentence));
  }).join(" ").trim();
  if (!preview) return reply || "I could not complete that. Nothing was sent.";
  const body = String(preview.preview || "").trim();
  if (body && !reply.includes(body.slice(0, Math.min(48, body.length)))) reply = [reply, body].filter(Boolean).join("\n\n");
  if (preview.letterId && !new RegExp(`saved copy #${preview.letterId}\\b`, "i").test(reply)) reply = `${reply}\n\nSaved copy #${preview.letterId}`;
  if (!/nothing was sent/i.test(reply)) reply = `${reply}\n\nNothing was sent.`;
  return reply;
}

type Completion = {
  id?: string;
  model?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  choices?: Array<{ message?: ChatMessage }>;
};

export async function runWrittenDesk(input: {
  text: string;
  history?: Array<{ role?: string; content?: string }>;
  ports: WrittenPorts;
  fetchImpl?: typeof fetch;
  apiKey?: string;
  model?: string;
}): Promise<WrittenResult> {
  const requestedModel = input.model || configuredModelId();
  const transport = modelTransportOpen();
  const empty = (reply: string, calledModel: boolean): WrittenResult => ({
    ok: false,
    keywordFallback: false,
    reply,
    actions: [],
    calledModel,
    requestedModel,
    returnedModel: "",
    requestId: "",
    tools: [],
    inputTokens: null,
    outputTokens: null,
  });
  if (!transport.ok) return empty(`${transport.reason} No keyword reply was used.`, false);
  const apiKey = String(input.apiKey || grokEnvKey()).trim();
  if (!apiKey) return empty(`${MODEL_OFF} The Grok key is not configured. No keyword reply was used.`, false);
  const fetchImpl = input.fetchImpl || fetch;
  const creating = startsWrittenNewsletter(input.text);
  const stored = await input.ports.getDraft();
  const draft = creating ? null : stored;
  const history = (input.history || []).slice(-8).flatMap((turn) => {
    const role = turn.role === "assistant" ? "assistant" : turn.role === "user" ? "user" : "";
    const content = String(turn.content || "").slice(0, 2000);
    return role && content ? [{ role, content }] : [];
  });
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(input.ports, draft) },
    ...history,
    { role: "user", content: input.text.slice(0, 2000) },
  ];
  const tools: ToolTrace[] = [];
  let preview: WrittenPreview | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let returnedModel = "";
  const requestIds: string[] = [];
  for (let step = 0; step < 5; step += 1) {
    let response: Response;
    try {
      response = await fetchImpl(`${XAI_BASE}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: requestedModel, max_tokens: 1800, messages, tools: TOOLS }),
        signal: AbortSignal.timeout(45000),
      });
    } catch {
      return { ...empty(`${requestedModel} could not be reached. No keyword reply was used.`, true), tools, inputTokens, outputTokens, returnedModel, requestId: requestIds.join(",") };
    }
    if (!response.ok) return { ...empty(`${requestedModel} did not answer (${response.status}). No keyword reply was used.`, true), tools, inputTokens, outputTokens, returnedModel, requestId: requestIds.join(",") };
    const json = await response.json() as Completion;
    returnedModel = String(json.model || "");
    if (json.id) requestIds.push(String(json.id));
    const wrong = rejectedModelReason(requestedModel, returnedModel);
    if (wrong) return { ...empty(`${wrong} No keyword reply was used.`, true), tools, inputTokens, outputTokens, returnedModel, requestId: requestIds.join(",") };
    inputTokens += Number(json.usage?.prompt_tokens || 0);
    outputTokens += Number(json.usage?.completion_tokens || 0);
    const message = json.choices?.[0]?.message || {};
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls as Array<{ id?: string; function?: { name?: string; arguments?: string } }> : [];
    if (!calls.length) {
      return {
        ok: true,
        keywordFallback: false,
        reply: shownReply(String(message.content || ""), preview),
        actions: preview ? [preview] : [],
        calledModel: true,
        requestedModel,
        returnedModel,
        requestId: requestIds.join(","),
        tools,
        inputTokens,
        outputTokens,
      };
    }
    messages.push({ role: "assistant", content: message.content || "", tool_calls: calls });
    for (const call of calls) {
      const name = String(call.function?.name || "");
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(String(call.function?.arguments || "{}")) as Record<string, unknown>; } catch { args = {}; }
      const done = await executeWrittenTool(input.ports, name, args, input.text);
      if (done.preview) preview = done.preview;
      const result = clip(done.text, 1200);
      tools.push({ name, arguments: args, result });
      messages.push({ role: "tool", tool_call_id: String(call.id || name), content: done.text.slice(0, 4000) });
    }
  }
  return { ...empty(`${requestedModel} stopped before a final reply. No keyword reply was used.`, true), tools, inputTokens, outputTokens, returnedModel, requestId: requestIds.join(",") };
}
