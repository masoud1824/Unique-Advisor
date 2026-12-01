import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  executeWrittenTool,
  matchWrittenCard,
  matchWrittenContact,
  modelWrittenTurn,
  runWrittenDesk,
  startsWrittenNewsletter,
  type WrittenDraft,
  type WrittenPorts,
} from "./written-desk.ts";

const DESIGNS = [
  { id: "pine", name: "Pine", detail: "Cream page" },
  { id: "ink", name: "Ink Sidebar", detail: "Dark rail" },
];

const OPEN: WrittenDraft = {
  title: "Reviewing financial goals",
  design: "pine",
  letterId: 41,
  sections: [
    { title: "Where things stand", body: "The plan still matches the goals you set. The accounts are in place." },
    { title: "What has changed", body: "A few assumptions are older than they should be. The next conversation is the useful part. Leave the rest for the meeting." },
    { title: "The next step", body: "Pick one goal and check it against the current plan." },
  ],
};

function ports(draft: WrittenDraft | null = OPEN): WrittenPorts & { saved: WrittenDraft | null } {
  const state = { saved: draft };
  return {
    saved: state.saved,
    designs: DESIGNS,
    async getDraft() {
      return state.saved;
    },
    async saveDraft(next) {
      state.saved = { ...next, letterId: next.letterId || 77 };
      return {
        id: 9,
        letterId: state.saved.letterId,
        kind: "newsletter-preview",
        summary: `${state.saved.title} · not for sending`,
        preview: state.saved.sections.map((section, index) => `${index + 1}. ${section.title}\n${section.body}`).join("\n\n"),
        previewHtml: "<article>draft</article>",
      };
    },
    async listCards() {
      return [
        { title: "Birthday Wishes", message: "Dear [Contact Name],\n\nWishing you a good year ahead.", image: "/cards/birthday.jpg" },
        { title: "Birthday Note", message: "Dear [Contact Name],\n\nHappy birthday.", image: "/cards/birthday.jpg" },
      ];
    },
    async listContacts(query) {
      const rows = [{ name: "Avery Sample", email: "", tags: "" }, { name: "Quinn Sample", email: "quinn@example.invalid", tags: "Unsubscribed" }];
      const needle = query.trim().toLowerCase();
      return rows.filter((row) => !needle || row.name.toLowerCase().includes(needle));
    },
    async previewCard(cardTitle, recipient) {
      const cards = await this.listCards();
      const card = cards.find((item) => item.title === cardTitle);
      const people = await this.listContacts(recipient);
      const person = people.find((item) => item.name === recipient);
      if (!card || !person) return { ok: false as const, error: "That card or contact is not saved. Nothing was sent." };
      return {
        ok: true as const,
        preview: {
          kind: "card-preview",
          summary: `${card.title} · ${person.name} · not for sending`,
          preview: card.message.replaceAll("[Contact Name]", person.name),
          previewHtml: "<article>card</article>",
        },
      };
    },
    async searchForms(query) {
      return `Web search is unavailable for “${query}”. Nothing was sent.`;
    },
    get savedDraft() {
      return state.saved;
    },
  };
}

describe("written desk", { concurrency: 1 }, () => {
  it("keeps operational commands on the application and sends ordinary wording to the model", () => {
    assert.equal(modelWrittenTurn("How are my automatic birthday-card settings?"), false);
    assert.equal(modelWrittenTurn("Test a contact without an email or with an applicable opt-out."), false);
    assert.equal(modelWrittenTurn("yes"), false);
    assert.equal(modelWrittenTurn("please send it"), false);
    assert.equal(modelWrittenTurn("cancel the pending approval"), false);
    assert.equal(modelWrittenTurn("Show my calendar"), false);
    assert.equal(modelWrittenTurn("Book a zoom meeting with Avery tomorrow"), false);
    assert.equal(modelWrittenTurn("Create a short newsletter with three sections about reviewing financial goals. Show me a draft. Do not send."), true);
    assert.equal(modelWrittenTurn("Make the second section shorter and add an invitation to book a review."), true);
    assert.equal(modelWrittenTurn("Show available newsletter designs and apply one to this draft."), true);
    assert.equal(modelWrittenTurn("Show me the existing birthday cards. Select one for Avery Sample and show me the card and recipient. Do not send it."), true);
    assert.equal(modelWrittenTurn("I need the Equitable beneficiary paperwork."), true);
    assert.equal(startsWrittenNewsletter("Show available newsletter designs and apply one to this draft."), false);
    assert.equal(startsWrittenNewsletter("Make the second section shorter and add an invitation to book a review."), false);
    assert.equal(startsWrittenNewsletter("Create a short newsletter with three sections about reviewing financial goals. Show me a draft. Do not send."), true);
  });

  it("does not call the model or a keyword reply when the model is off", async () => {
    const previous = process.env.UA_AI_ENABLED;
    delete process.env.UA_AI_ENABLED;
    let called = 0;
    try {
      const result = await runWrittenDesk({
        text: "Create a short newsletter about reviewing financial goals. Do not send.",
        ports: ports(null),
        apiKey: "test-key",
        fetchImpl: () => {
          called += 1;
          throw new Error("fetch should not run");
        },
      });
      assert.equal(called, 0);
      assert.equal(result.ok, false);
      assert.equal(result.keywordFallback, false);
      assert.equal(result.calledModel, false);
      assert.match(result.reply, /No keyword reply was used/);
    } finally {
      if (previous === undefined) delete process.env.UA_AI_ENABLED;
      else process.env.UA_AI_ENABLED = previous;
    }
  });

  it("rejects a full rewrite of an open draft and revises only one section", async () => {
    const open = ports();
    const rejected = await executeWrittenTool(open, "save_newsletter", {
      title: "Something else",
      sections: [
        { title: "A", body: "Changed completely." },
        { title: "B", body: "Also changed." },
        { title: "C", body: "And this too." },
      ],
    }, "Make the second section shorter and add an invitation to book a review.");
    assert.match(rejected.text, /Nothing was replaced or sent/);
    assert.equal(open.getDraft && (await open.getDraft())?.sections[0].body, OPEN.sections[0].body);
    const revised = await executeWrittenTool(open, "revise_newsletter_section", {
      section: 2,
      body: "A few assumptions are older than they should be. Please reply if you would like to book a review.",
    }, "Make the second section shorter and add an invitation to book a review.");
    assert.match(revised.text, /Updated only section 2/);
    const saved = await open.getDraft();
    assert.equal(saved?.sections[0].body, OPEN.sections[0].body);
    assert.equal(saved?.sections[2].body, OPEN.sections[2].body);
    assert.match(saved?.sections[1].body || "", /book a review/);
    assert.equal(saved?.sections[1].title, "What has changed");
  });

  it("refuses an unknown card or contact", async () => {
    assert.equal(matchWrittenCard([{ title: "Birthday Wishes" }, { title: "Birthday Note" }], "Birthday Wishes").ok, true);
    assert.match(matchWrittenCard([{ title: "Birthday Wishes" }, { title: "Birthday Note" }], "birthday").error || "", /Which card/);
    assert.match(matchWrittenContact([{ name: "Avery Sample" }], "Jordan Example").error || "", /not a saved contact/);
    const missing = await executeWrittenTool(ports(), "preview_card", { cardTitle: "Not A Card", recipient: "Avery Sample" }, "Show that card.");
    assert.match(missing.text, /not on this desk/);
    assert.equal(missing.preview, undefined);
    const stranger = await executeWrittenTool(ports(), "preview_card", { cardTitle: "Birthday Wishes", recipient: "Jordan Example" }, "Show that card.");
    assert.match(stranger.text, /not a saved contact/);
  });

  it("shows the tool result from a mocked model round trip and does not fall back", async () => {
    const previous = process.env.UA_AI_ENABLED;
    process.env.UA_AI_ENABLED = "1";
    const seen: string[] = [];
    try {
      const result = await runWrittenDesk({
        text: "Show Birthday Wishes for Avery Sample. Do not send it.",
        ports: ports(null),
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body || "{}")) as { messages?: Array<{ role?: string }> };
          seen.push(String(body.messages?.at(-1)?.role || ""));
          if (seen.length === 1) {
            return new Response(JSON.stringify({
              id: "req-tool",
              model: "grok-4.7",
              usage: { prompt_tokens: 20, completion_tokens: 8 },
              choices: [{ message: { content: "", tool_calls: [{ id: "call-1", type: "function", function: { name: "preview_card", arguments: JSON.stringify({ cardTitle: "Birthday Wishes", recipient: "Avery Sample" }) } }] } }],
            }));
          }
          return new Response(JSON.stringify({
            id: "req-final",
            model: "grok-4.7",
            usage: { prompt_tokens: 30, completion_tokens: 12 },
            choices: [{ message: { content: "Birthday Wishes for Avery Sample is below. I sent the card." } }],
          }));
        },
      });
      assert.equal(result.ok, true);
      assert.equal(result.keywordFallback, false);
      assert.equal(result.returnedModel, "grok-4.7");
      assert.equal(result.requestId, "req-tool,req-final");
      assert.equal(result.tools[0]?.name, "preview_card");
      assert.match(result.tools[0]?.result || "", /Avery Sample/);
      assert.match(result.reply, /Avery Sample/);
      assert.match(result.reply, /Nothing was sent/);
      assert.doesNotMatch(result.reply, /\bI sent the card\b/);
      assert.equal(result.actions[0]?.kind, "card-preview");
    } finally {
      if (previous === undefined) delete process.env.UA_AI_ENABLED;
      else process.env.UA_AI_ENABLED = previous;
    }
  });

  it("answers ordinary typed requests before the keyword rewriter", () => {
    const source = readFileSync(new URL("../assistant.functions.ts", import.meta.url), "utf8");
    const answer = source.slice(source.indexOf("export async function answerAdvisor"), source.indexOf("export const askAssistant"));
    const written = answer.indexOf("runWrittenDesk");
    const rewriter = answer.indexOf("hearWithGrok");
    assert.ok(written > 0);
    assert.ok(rewriter > written);
    assert.match(answer, /source !== "voice"/);
    assert.match(answer, /model-unavailable/);
    assert.match(answer, /No keyword reply was used/);
  });
});
