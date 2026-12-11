import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assistantPieces, spokenReply } from "./assistant-reply.ts";
import { appendAskedTurn } from "./chat-previews.ts";

describe("assistant zoom link", () => {
  it("shows a labelled link and does not speak the address", () => {
    const raw = "Booked for Monday, Nov 9 at 2:00 PM Toronto time. Zoom join link: https://us06web.zoom.us/j/123?pwd=ab. It is on the calendar.";
    const visible = assistantPieces(raw).map((piece) => "text" in piece ? piece.text : piece.label).join("");
    const link = assistantPieces(raw).find((piece) => "href" in piece);
    assert.match(visible, /Join Zoom meeting/);
    assert.doesNotMatch(visible, /https?:\/\//);
    assert.equal(link && "href" in link ? link.href : "", "https://us06web.zoom.us/j/123?pwd=ab");
    const said = spokenReply(raw);
    assert.match(said, /the Zoom link is in the chat/);
    assert.doesNotMatch(said, /https?:\/\//);
    assert.doesNotMatch(said, /us06web/);
  });

  it("makes a form address clickable and leaves the surrounding words", () => {
    const raw = "Form file: https://www.manulife.com/content/dam/consumer-portal/documents/en/forms/retail/NN0283.pdf\nSource page: https://www.manulife.com/ca/en/personal/support/faq/how-to-change-a-beneficiary";
    const pieces = assistantPieces(raw);
    const links = pieces.filter((piece) => "href" in piece);
    assert.equal(links.length, 2);
    assert.equal("href" in links[0] ? links[0].href : "", "https://www.manulife.com/content/dam/consumer-portal/documents/en/forms/retail/NN0283.pdf");
    assert.equal("label" in links[0] ? links[0].label : "", links[0] && "href" in links[0] ? links[0].href : "");
    assert.match(pieces.map((piece) => "text" in piece ? piece.text : "").join(""), /Form file:/);
    assert.match(pieces.map((piece) => "text" in piece ? piece.text : "").join(""), /Source page:/);
  });

  it("does not show one submitted question twice", () => {
    const asked = appendAskedTurn([{ role: "user", content: "Preview the Birthday Wishes card." }], "Preview the Birthday Wishes card.", "Shown on the Birthday Wishes card template. Nothing was sent.", "2026-12-11T18:00:00.000Z");
    assert.equal(asked.filter((turn) => turn.role === "user").length, 1);
    assert.equal(asked.filter((turn) => turn.role === "assistant").length, 1);
    const stored = appendAskedTurn(
      [
        { role: "user", content: "Preview the Birthday Wishes card." },
        { role: "assistant", content: "Shown on the Birthday Wishes card template. Nothing was sent." },
      ],
      "Preview the Birthday Wishes card.",
      "Shown on the Birthday Wishes card template. Nothing was sent.",
      "2026-12-11T18:00:01.000Z",
    );
    assert.equal(stored.length, 2);
  });
});
