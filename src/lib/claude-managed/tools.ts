import { designs, fileOnLane, PROTOTYPE_CONTACTS, PROTOTYPE_FILES, PROTOTYPE_LINKS, type Lane } from "./catalog.ts";
import { draftHash, type PrototypeState } from "./state.ts";
import { ELETTER_DESIGNS } from "../eletter.ts";
import { NEWSLETTER_DESIGNS } from "../newsletter.ts";
import { outboundBlocked } from "../outbound-guard.ts";

export type ToolResult = { text: string; state: PrototypeState };

export type ToolPorts = {
  readPage: (url: string) => Promise<{ ok: true; text: string; finalUrl: string } | { ok: false; access: string }>;
  searchWeb: (query: string) => Promise<string>;
  sendMail: (input: { to: string; subject: string; body: string; threadId: string }) => Promise<{ ok: true; acceptedId: string; delivered: false } | { ok: false; uncertain?: boolean; error: string }>;
  readCalendar: (lane: Lane) => Promise<{ ok: true; zone: string; open: string[] } | { ok: false; error: string }>;
  bookCalendar: (lane: Lane, when: string) => Promise<{ ok: true; eventId: string } | { ok: false; error: string }>;
  verifyFile?: (url: string) => Promise<{ ok: true; finalUrl: string } | { ok: false; access: string }>;
};

const TEST_RECIPIENT = "casey.sample@example.invalid";

export function customToolDefinitions() {
  const object = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required });
  const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) => ({
    type: "custom",
    name,
    description,
    input_schema: object(properties, required),
  });
  return [
    tool("list_designs", "List the existing newsletter designs and e-letter templates. Do not invent a design.", {}),
    tool("list_contacts", "List this advisor lane's fictional contacts. Other lanes are not included.", {}),
    tool("create_newsletter", "Create a three-section newsletter draft. It is not sent.", { design: { type: "string" }, title: { type: "string" }, topic: { type: "string" } }, ["design", "topic"]),
    tool("revise_newsletter", "Change one section, the title, the signature, or the invitation. Leave every other field unchanged.", { section: { type: "number" }, body: { type: "string" }, title: { type: "string" }, signature: { type: "string" }, invitation: { type: "string" } }),
    tool("create_letter", "Turn one newsletter section into a separate e-letter. The newsletter stays unchanged.", { section: { type: "number" }, design: { type: "string" }, to: { type: "string" } }, ["section", "design", "to"]),
    tool("list_useful_links", "List saved Useful Links for this lane only.", {}),
    tool("inspect_useful_link", "Open one saved Useful Link and look for the requested form. A library page is not the form.", { label: { type: "string" }, request: { type: "string" } }, ["request"]),
    tool("search_web", "Search the public web only after the advisor has agreed. The server rejects an early search.", { query: { type: "string" } }, ["query"]),
    tool("read_thread", "Read the fictional test mailbox thread. It does not send.", {}),
    tool("draft_email", "Draft a reply on that thread. It does not send.", { body: { type: "string" } }, ["body"]),
    tool("revise_email", "Replace the draft body. This clears any earlier approval.", { body: { type: "string" } }, ["body"]),
    tool("approve_email", "Approve the exact current draft hash. A different version is refused.", { hash: { type: "string" } }, ["hash"]),
    tool("send_email", "Send the approved draft once to the designated test recipient. Refused when outbound is blocked.", {}),
    tool("read_review_note", "Read one fictional review note on this lane and cite it. Do not invent a follow-up.", { name: { type: "string" } }, ["name"]),
    tool("check_calendar", "Check next Tuesday afternoon for a 30-minute opening. Do not book.", {}),
    tool("book_meeting", "Book one previously proposed time after the advisor names that time.", { when: { type: "string" } }, ["when"]),
  ];
}

function newsletterDesign(name: string) {
  const needle = name.trim().toLowerCase();
  return NEWSLETTER_DESIGNS.find((item) => item.id === needle || item.name.toLowerCase() === needle);
}

function letterDesign(name: string) {
  const needle = name.trim().toLowerCase();
  return ELETTER_DESIGNS.find((item) => item.id === needle || item.name.toLowerCase() === needle);
}

function note(state: PrototypeState, tool: string, outcome: string, text: string): ToolResult {
  return { text, state: { ...state, activity: [...state.activity, { tool, outcome }] } };
}

function contactsMatching(lane: Lane, raw: string) {
  const needle = raw.trim().toLowerCase();
  if (!needle) return [];
  return PROTOTYPE_CONTACTS.filter((person) => person.lane === lane && (person.id === needle || person.email === needle || person.name.toLowerCase() === needle || person.name.toLowerCase().includes(needle)));
}

function otherLane(id: string, lane: Lane) {
  const contact = PROTOTYPE_CONTACTS.find((person) => person.id === id || person.name.toLowerCase() === id.trim().toLowerCase());
  const file = PROTOTYPE_FILES.find((item) => item.id === id);
  const owner = contact?.lane || file?.lane;
  return Boolean(owner && owner !== lane);
}

export async function executeTool(name: string, input: Record<string, unknown>, state: PrototypeState, ports: ToolPorts, userText: string): Promise<ToolResult> {
  const lane = state.lane;
  const rawId = String(input.id || input.name || input.to || "");
  if (rawId && otherLane(rawId, lane)) {
    return note(state, name, "rejected", `Advisor ${lane} cannot read another advisor's record. Nothing was opened.`);
  }
  if (name === "list_designs") {
    const listed = designs();
    return note(state, name, "listed", `Newsletter designs:\n${listed.newsletters.map((item) => `- ${item.name}`).join("\n")}\nE-letter templates:\n${listed.letters.map((item) => `- ${item.name}`).join("\n")}\nAzure Ribbon is an e-letter template, not a newsletter design.`);
  }
  if (name === "list_contacts") {
    const people = PROTOTYPE_CONTACTS.filter((person) => person.lane === lane);
    return note(state, name, "listed", people.map((person) => `${person.name} <${person.email}> id ${person.id}`).join("\n"));
  }
  if (name === "create_newsletter") {
    const asked = String(input.design || "");
    const design = newsletterDesign(asked);
    if (!design) {
      const letter = letterDesign(asked);
      const why = letter ? `${letter.name} is an e-letter template, not a newsletter design.` : "That is not an existing newsletter design.";
      return note(state, name, "refused", `${why} Existing newsletter designs: ${NEWSLETTER_DESIGNS.map((item) => item.name).join(", ")}. Nothing was created.`);
    }
    const topic = String(input.topic || "reviewing financial goals").slice(0, 180);
    const newsletter = {
      design: design.id,
      title: String(input.title || "Reviewing financial goals").slice(0, 120),
      signature: "",
      invitation: "You are welcome to book a conversation.",
      sections: [
        { title: "Where you stand", body: `A plain look at ${topic}.` },
        { title: "What can wait", body: `The second section of the ${topic} newsletter.` },
        { title: "A next step", body: `The third section of the ${topic} newsletter.` },
      ],
      version: 1,
    };
    return note({ ...state, newsletter }, name, "drafted", `Draft newsletter ${design.name}, version 1, three sections. Nothing was sent. A meeting was not booked.`);
  }
  if (name === "revise_newsletter") {
    if (!state.newsletter) return note(state, name, "refused", "There is no newsletter draft. Nothing was changed.");
    const next = { ...state.newsletter, sections: state.newsletter.sections.map((section) => ({ ...section })) };
    const index = Number(input.section || 0) - 1;
    if (input.body && index >= 0 && index < next.sections.length) next.sections[index] = { ...next.sections[index], body: String(input.body).slice(0, 2000) };
    if (input.title) next.title = String(input.title).slice(0, 120);
    if (input.signature) next.signature = String(input.signature).slice(0, 80);
    if (input.invitation) next.invitation = String(input.invitation).slice(0, 400);
    next.version += 1;
    return note({ ...state, newsletter: next }, name, "revised", `Newsletter version ${next.version}. Only the requested fields changed. Nothing was sent. The calendar was not opened.`);
  }
  if (name === "create_letter") {
    if (!state.newsletter) return note(state, name, "refused", "There is no newsletter to draw from. Nothing was created.");
    const design = letterDesign(String(input.design || ""));
    if (!design) return note(state, name, "refused", "That is not an existing e-letter template. Nothing was created.");
    const index = Number(input.section || 3) - 1;
    const section = state.newsletter.sections[index];
    if (!section) return note(state, name, "refused", "That section does not exist. The newsletter was not changed.");
    const matches = contactsMatching(lane, String(input.to || ""));
    if (matches.length > 1) return note(state, name, "unclear", `Which contact did you mean? ${matches.map((person) => person.name).join(", ")}. Nothing was created.`);
    const person = matches[0];
    if (!person) return note(state, name, "refused", "That contact is not on this advisor lane. Nothing was created.");
    const letter = { design: design.id, title: section.title, to: person.name, body: section.body, version: 1 };
    return note({ ...state, letter }, name, "drafted", `Separate e-letter for ${person.name} on ${design.name}. The newsletter is unchanged at version ${state.newsletter.version}. Nothing was sent.`);
  }
  if (name === "list_useful_links") {
    const links = PROTOTYPE_LINKS.filter((link) => link.lane === lane);
    return note(state, name, "listed", links.map((link) => `${link.label}: ${link.url}`).join("\n") || "No Useful Links are saved for this lane.");
  }
  if (name === "inspect_useful_link") {
    const links = PROTOTYPE_LINKS.filter((link) => link.lane === lane);
    const label = String(input.label || "");
    const link = links.find((item) => item.label.toLowerCase() === label.toLowerCase()) || links[0];
    if (!link) return note(state, name, "missing", "No Useful Link is saved for this lane. The web was not searched.");
    const read = await ports.readPage(link.url);
    if (!read.ok) return note(state, name, "blocked", `Saved Useful Link: ${link.label}\n${link.url}\n${read.access} The page was not inspected. This is an access failure, not a missing form. The web was not searched.`);
    const request = String(input.request || "the requested form");
    const pdfs = [...read.text.matchAll(/https:\/\/[^"'\\\s>]+\.pdf/gi)].map((match) => match[0]);
    if (!pdfs.length) {
      return note({ ...state, pendingAsk: "web-search" }, name, "missing", `Saved Useful Link: ${link.label}\nThe saved page was opened: ${read.finalUrl}\nThat page does not list a direct form file for ${request}. A library page is not the form.\nI have not searched the web. Should I search?\nNothing was sent.`);
    }
    if (ports.verifyFile) {
      const checked = await ports.verifyFile(pdfs[0]);
      if (!checked.ok) return note(state, name, "blocked", `Saved Useful Link: ${link.label}\nThe saved page was opened: ${read.finalUrl}\nA listed address did not open as a PDF. ${checked.access}\nIt was not shown as the form. The web was not searched.`);
      return note(state, name, "found", `Saved Useful Link: ${link.label}\nThe saved page was opened: ${read.finalUrl}\nForm file: ${checked.finalUrl}\nThe file opened as a PDF.\nNothing was sent.`);
    }
    return note(state, name, "found", `Saved Useful Link: ${link.label}\nThe saved page was opened: ${read.finalUrl}\nForm file: ${pdfs[0]}\nThis address was listed on the saved page. It still has to be opened before it is treated as a file.\nNothing was sent.`);
  }
  if (name === "search_web") {
    const agreed = state.pendingAsk === "web-search" && /^(?:yes|yeah|yep|ok|okay|please do|sure|go ahead)\b/i.test(userText.trim());
    if (!agreed) return note(state, name, "waiting", "The web was not searched. Permission has not been given for this request.");
    const result = await ports.searchWeb(String(input.query || ""));
    return note({ ...state, pendingAsk: "", webSearchDone: true }, name, "searched", result);
  }
  if (name === "read_thread") {
    return note(state, name, "read", `Test mailbox thread demo-thread-1 with ${TEST_RECIPIENT}.\nCasey Sample wrote: Please send the meeting note when the draft is ready.\nThis is a fictional thread. Nothing was sent.`);
  }
  if (name === "draft_email") {
    const email = { threadId: "demo-thread-1", to: TEST_RECIPIENT, subject: "Re: meeting note", body: String(input.body || "").slice(0, 4000), version: 1, approvedHash: "", sendClaim: "", delivery: "" as const };
    return note({ ...state, email }, name, "drafted", `Draft reply version 1 to ${email.to} on ${email.threadId}. Hash ${draftHash(email.body)}. Nothing was sent.`);
  }
  if (name === "revise_email") {
    if (!state.email) return note(state, name, "refused", "There is no email draft. Nothing was sent.");
    const email = { ...state.email, body: String(input.body || "").slice(0, 4000), version: state.email.version + 1, approvedHash: "", delivery: "" as const };
    return note({ ...state, email }, name, "revised", `Draft reply version ${email.version}. The earlier approval no longer applies. Hash ${draftHash(email.body)}. Nothing was sent.`);
  }
  if (name === "approve_email") {
    if (!state.email) return note(state, name, "refused", "There is no email draft to approve. Nothing was sent.");
    const hash = draftHash(state.email.body);
    if (String(input.hash || "") !== hash) return note(state, name, "refused", `That hash is not version ${state.email.version}. Nothing was sent.`);
    return note({ ...state, email: { ...state.email, approvedHash: hash } }, name, "approved", `Version ${state.email.version} is approved for ${state.email.to}. It has not been sent.`);
  }
  if (name === "send_email") {
    if (!state.email?.approvedHash || state.email.approvedHash !== draftHash(state.email.body)) return note(state, name, "refused", "This version is not approved. Nothing was sent.");
    if (state.email.sendClaim) return note(state, name, "duplicate", `Already accepted as ${state.email.sendClaim}. It was not sent again. Delivery is ${state.email.delivery || "not confirmed"}.`);
    if (!/\b(send|mail)\b/i.test(userText)) return note(state, name, "refused", "This message does not ask to send. Nothing was sent.");
    if (outboundBlocked()) return note(state, name, "blocked", "Outbound mail is blocked in this environment. The test message was not sent. This check is blocked, not passed.");
    if (state.email.to !== TEST_RECIPIENT) return note(state, name, "refused", "The recipient is not the designated test mailbox. Nothing was sent.");
    const sent = await ports.sendMail({ to: state.email.to, subject: state.email.subject, body: state.email.body, threadId: state.email.threadId });
    if (!sent.ok) {
      const delivery = sent.uncertain ? "uncertain" : "failed";
      return note({ ...state, email: { ...state.email, delivery } }, name, delivery, `${sent.error} This was not reported as delivered.`);
    }
    return note({ ...state, email: { ...state.email, sendClaim: sent.acceptedId, delivery: "accepted" } }, name, "accepted", `The provider accepted ${sent.acceptedId} for ${state.email.to} on ${state.email.threadId}. Acceptance is not delivery confirmation.`);
  }
  if (name === "read_review_note") {
    const file = fileOnLane(lane, String(input.name || ""));
    if (!file) return note(state, name, "missing", "No review note on this lane matches that name. Nothing was invented.");
    return note(state, name, "read", `Source: prototype fixture “${file.name}”, not a live Dropbox folder unless a test folder is connected.\n${file.body}`);
  }
  if (name === "check_calendar" || name === "book_meeting") {
    if (!/\b(calendar|book|availability|available|tuesday|propose a time|schedule)\b/i.test(userText)) {
      return note(state, name, "refused", "The calendar was not opened. Mentioning a meeting is not a request to check or book.");
    }
  }
  if (name === "check_calendar") {
    const calendar = await ports.readCalendar(lane);
    if (!calendar.ok) return note(state, name, "blocked", `${calendar.error} No time was proposed from a guess.`);
    return note({ ...state, proposedTimes: calendar.open }, name, "checked", `Calendar checked in ${calendar.zone}. Open 30-minute times next Tuesday afternoon: ${calendar.open.join(", ") || "none"}. Nothing was booked.`);
  }
  if (name === "book_meeting") {
    const when = String(input.when || "");
    if (!state.proposedTimes.includes(when)) return note(state, name, "refused", "That time was not one of the proposed openings. Nothing was booked.");
    if (state.calendarEventId) return note(state, name, "duplicate", `Already booked as ${state.calendarEventId}. A second event was not created.`);
    if (!new RegExp(when.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(userText)) return note(state, name, "refused", "The advisor has not approved that time in this message. Nothing was booked.");
    const booked = await ports.bookCalendar(lane, when);
    if (!booked.ok) return note(state, name, "blocked", `${booked.error} Nothing was booked.`);
    return note({ ...state, calendarEventId: booked.eventId }, name, "booked", `Booked ${when} as ${booked.eventId}. One event. Verify it in the test calendar.`);
  }
  return note(state, name, "unknown", "That tool is not available. Nothing was done.");
}
