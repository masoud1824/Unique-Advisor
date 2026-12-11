import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { archiveNote, describeMailAttempts, mailStatusRequest, selectMailAttempts, type MailAttemptRecord } from "./mail-evidence.ts";
import { runWrittenDesk, type WrittenPorts } from "./agent/written-desk.ts";

const seasons: MailAttemptRecord = {
  id: 22,
  kind: "card",
  title: "Seasons Greetings 2",
  contactName: "Avery Sample",
  contactEmail: "masoudz@outlook.com",
  createdAt: "2026-12-11T17:20:00.000Z",
  provider: "",
  providerStatus: "",
  providerHttp: null,
  providerId: "",
  contactIds: [4],
  logLines: ["Seasons Greetings 2 sent"],
  actionLines: ["#15 card done at 2026-12-11T17:20:00.000Z: Seasons Greetings 2 · Avery Sample"],
};

const birthday: MailAttemptRecord = {
  ...seasons,
  id: 21,
  title: "Happy Birthday 2",
  logLines: ["Happy Birthday 2 sent"],
  actionLines: [],
};

const accepted: MailAttemptRecord = {
  ...seasons,
  id: 30,
  provider: "microsoft",
  providerStatus: "accepted",
  providerHttp: 202,
  providerId: "",
  logLines: [],
  actionLines: [],
};

function ports(inspect: (question: string) => Promise<string>): WrittenPorts {
  return {
    designs: [],
    async getDraft() { return null; },
    async saveDraft() { return { id: 0, letterId: 0, kind: "newsletter-preview", summary: "", preview: "", previewHtml: "" }; },
    async listCards() { return []; },
    async listContacts() { return []; },
    async previewCard() { return { ok: false, error: "not used" }; },
    async searchForms() { return ""; },
    async listAppointments() { return []; },
    inspectMailAttempts: inspect,
  };
}

describe("mail attempt evidence", () => {
  it("does not call an archive row a delivery or a provider receipt", () => {
    const text = describeMailAttempts("Did Avery receive the Seasons card? Show the archive, provider receipt, and any error. Do not send.", [seasons, birthday]);
    assert.match(text, /Archive row #22/);
    assert.match(text, /masoudz@outlook.com/);
    assert.match(text, /Contact id: 4/);
    assert.match(text, /2026-12-11T17:20:00.000Z/);
    assert.match(text, /unknowable/);
    assert.match(text, /not a provider receipt/);
    assert.match(text, /Graph was not called/);
    assert.doesNotMatch(text, /Happy Birthday 2/);
    assert.doesNotMatch(text, /\bdelivered\b/i);
  });

  it("reports a stored Graph 202 as accepted and still not delivered", () => {
    const text = describeMailAttempts("What did Microsoft return for Seasons Greetings 2 to Avery?", [accepted]);
    assert.match(text, /accepted-unconfirmed/);
    assert.match(text, /HTTP 202/);
    assert.match(text, /No provider message id/);
    assert.match(text, /Delivery is not confirmed/);
    assert.doesNotMatch(text, /\bdelivered\b/i);
  });

  it("does not substitute a different card when the title is missing", () => {
    const picked = selectMailAttempts([birthday], "Did Avery receive the Seasons card? Show the provider receipt.");
    assert.equal(picked.matched.length, 0);
    const text = describeMailAttempts("Did Avery receive the Seasons card? Show the provider receipt.", [birthday]);
    assert.match(text, /No stored archive row matches/);
    assert.match(text, /Happy Birthday 2/);
    assert.match(text, /were not treated as this attempt/);
  });

  it("keeps a receipt question off letter reads, drafts, and Dropbox", () => {
    assert.equal(mailStatusRequest("Read the existing e-letter numbered 9 from saved work, including Casey. Inspection only."), null);
    assert.equal(mailStatusRequest("List filenames directly inside Dropbox folder /Pilot Tests only. Do not open any file."), null);
    assert.equal(mailStatusRequest("Preview Birthday Wishes for Avery. Do not send."), null);
    assert.ok(mailStatusRequest("The Seasons card to Avery was not received. Show the archive row, provider receipt, and error. Do not resend."));
  });

  it("answers a receipt question from the stored row and does not call the model", async () => {
    let called = 0;
    const result = await runWrittenDesk({
      text: "The Seasons card to Avery was not received. Show the archive row, provider receipt, and error. Do not resend.",
      ports: ports(async () => {
        called += 1;
        return describeMailAttempts("Seasons card Avery archive provider receipt", [seasons]);
      }),
      fetchImpl: async () => { throw new Error("the model must not answer a receipt read"); },
    });
    assert.equal(called, 1);
    assert.equal(result.calledModel, false);
    assert.match(result.reply, /Archive row #22/);
    assert.match(result.reply, /unknowable/);
    assert.equal(result.tools[0]?.name, "inspect_mail_attempt");
  });

  it("does not steal a saved letter read", async () => {
    let called = 0;
    const result = await runWrittenDesk({
      text: "Read the existing e-letter numbered 9 from saved work, including Casey. Inspection only. Do not modify any letter.",
      ports: ports(async () => { called += 1; return "should not run"; }),
      fetchImpl: async () => { throw new Error("the model must not answer a letter read"); },
    });
    assert.equal(called, 0);
    assert.equal(result.calledModel, false);
    assert.match(result.reply, /e-letter #9/);
  });

  it("does not call a future archive note a delivery", () => {
    const note = archiveNote("Seasons Greetings 2", { provider: "microsoft", httpStatus: 202, providerId: "", status: "accepted" });
    assert.match(note, /accepted the submission HTTP 202/);
    assert.match(note, /Delivery is not confirmed/);
    assert.doesNotMatch(note, /\bsent\b/i);
  });
});
