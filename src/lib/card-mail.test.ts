import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cardDeliveryParts, stableCatalogImageUrl } from "./card-mail.ts";
import { graphFileAttachments, graphSendMailBody } from "./graph-mail.ts";

const PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const CARD = Buffer.from("%PDF-not-really-but-long-enough-card-bytes");

describe("outbound e-card images", () => {
  it("inlines the advisor photo and the card bytes with Graph content ids", () => {
    const parts = cardDeliveryParts({
      text: "Dear Avery,\n\nHappy birthday.",
      signature: "Masoud Zangeneh",
      cardBytes: CARD,
      cardUrl: "https://unique-advisor-pilot-unique-advisor.vercel.app/cards/birthday.jpg",
      photoDataUrl: PHOTO,
      photoOn: true,
    });
    assert.equal(parts.cardSrc, "cid:card");
    assert.equal(parts.photoSrc, "cid:advisor");
    assert.match(parts.html, /cid:card/);
    assert.match(parts.html, /cid:advisor/);
    assert.doesNotMatch(parts.html, /data:image/);
    assert.doesNotMatch(parts.html, /\/api\//);
    assert.doesNotMatch(parts.html, /vercel\.app/);
    const body = graphSendMailBody({
      to: "masoudz@outlook.com",
      subject: "Happy Birthday 2",
      html: parts.html,
      inline: parts.inline,
    });
    const files = body.message.attachments || [];
    const card = files.find((item) => item.contentId === "card");
    const photo = files.find((item) => item.contentId === "advisor");
    assert.equal(files.length, 2);
    assert.equal(card?.isInline, true);
    assert.equal(card?.contentType, "image/jpeg");
    assert.equal(photo?.isInline, true);
    assert.equal(photo?.contentType, "image/png");
    assert.equal(body.message.body.content.includes("cid:advisor"), true);
    assert.equal(graphFileAttachments({ inline: parts.inline }).every((item) => item.isInline), true);
  });

  it("uses a stable public catalog URL only when the file itself was not read", () => {
    assert.equal(stableCatalogImageUrl("https://unique-advisor-pilot-unique-advisor.vercel.app/cards/birthday.jpg"), "");
    assert.equal(stableCatalogImageUrl("https://cdn.example.com/cards/birthday.jpg"), "https://cdn.example.com/cards/birthday.jpg");
    assert.equal(stableCatalogImageUrl("/cards/birthday.jpg"), "");
    assert.equal(stableCatalogImageUrl("https://cdn.example.com/api/cards/3"), "");
    const parts = cardDeliveryParts({
      text: "Dear Avery,\n\nHappy birthday.",
      cardBytes: null,
      cardUrl: "https://cdn.example.com/cards/birthday.jpg",
      photoDataUrl: PHOTO,
      photoOn: false,
    });
    assert.equal(parts.cardSrc, "https://cdn.example.com/cards/birthday.jpg");
    assert.equal(parts.photoSrc, "");
    assert.equal(parts.inline.length, 0);
    assert.match(parts.html, /https:\/\/cdn\.example\.com\/cards\/birthday\.jpg/);
    assert.doesNotMatch(parts.html, /cid:advisor/);
    assert.doesNotMatch(parts.html, /data:image/);
  });

  it("does not publish a private photo when the card file is missing", () => {
    const hidden = cardDeliveryParts({
      text: "Hello",
      cardBytes: null,
      cardUrl: "https://unique-advisor-pilot-unique-advisor.vercel.app/api/cards/4",
      photoDataUrl: PHOTO,
      photoOn: true,
    });
    assert.equal(hidden.cardSrc, "");
    assert.equal(hidden.photoSrc, "cid:advisor");
    assert.equal(hidden.inline.length, 1);
    assert.equal(hidden.inline[0].contentId, "advisor");
    assert.doesNotMatch(hidden.html, /data:image|\/api\/|vercel\.app/);
  });
});
