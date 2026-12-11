/** Outbound e-card images. Private photos stay inline. Catalog art is inline or a public https URL. */
import { cardHtml } from "./advisor-website.ts";
import type { GraphInlineFile } from "./graph-mail.ts";

const DATA_IMAGE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;

export function inlineImageFromDataUrl(value: string, contentId: string, name: string): GraphInlineFile | null {
  const match = String(value || "").trim().match(DATA_IMAGE);
  if (!match) return null;
  const bytes = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (bytes.length < 24 || bytes.length > 1_500_000) return null;
  const kind = match[1].toLowerCase() === "jpg" ? "jpeg" : match[1].toLowerCase();
  const extension = kind === "jpeg" ? "jpg" : kind;
  return { name: name.includes(".") ? name : `${name}.${extension}`, contentType: `image/${kind}`, contentId, bytes };
}

/** A catalog picture on a public https host. App hosts behind deployment protection are not used. */
export function stableCatalogImageUrl(url: string) {
  const text = String(url || "").trim();
  if (!/^https:\/\/[^/\s]+\/cards\/[a-z0-9-]+\.jpg(?:\?.*)?$/i.test(text)) return "";
  try {
    const host = new URL(text).hostname.toLowerCase();
    if (!host || host === "localhost" || host === "127.0.0.1") return "";
    if (host.endsWith(".vercel.app") || host.endsWith(".vercel.sh") || host.endsWith(".now.sh")) return "";
    if (host.includes("preview.grok")) return "";
    return text;
  } catch {
    return "";
  }
}

function escapeAttr(value: string) {
  return /^(?:cid:[A-Za-z0-9_-]+|https:\/\/[^\s"'<>]+)$/.test(value) ? value : "";
}

export function outboundCardHtml(input: { text: string; signature?: string; cardSrc?: string; photoSrc?: string }) {
  const cardSrc = String(input.cardSrc || "");
  const photoSrc = String(input.photoSrc || "");
  const base = cardHtml(input.text, cardSrc.startsWith("cid:") || cardSrc.startsWith("https://") ? cardSrc : "", input.signature || "");
  if (!photoSrc.startsWith("cid:")) return base;
  const photo = `<img src="${escapeAttr(photoSrc)}" alt="" width="96" height="96" style="display:block;width:96px;height:96px;object-fit:cover;border:0;border-radius:8px">`;
  const row = `<div style="margin-top:8px">${photo}</div>`;
  const end = base.lastIndexOf("</div>");
  return end >= 0 ? `${base.slice(0, end)}${row}${base.slice(end)}` : `${base}${row}`;
}

export function cardDeliveryParts(input: {
  text: string;
  signature?: string;
  cardBytes?: Buffer | null;
  cardUrl?: string;
  photoDataUrl?: string;
  photoOn?: boolean;
}) {
  const inline: GraphInlineFile[] = [];
  let cardSrc = "";
  const bytes = input.cardBytes;
  if (bytes && bytes.length >= 32) {
    inline.push({ name: "e-card.jpg", contentType: "image/jpeg", contentId: "card", bytes });
    cardSrc = "cid:card";
  } else {
    cardSrc = stableCatalogImageUrl(input.cardUrl || "");
  }
  let photoSrc = "";
  if (input.photoOn !== false && input.photoDataUrl) {
    const photo = inlineImageFromDataUrl(input.photoDataUrl, "advisor", "advisor-photo");
    if (photo) {
      inline.push(photo);
      photoSrc = "cid:advisor";
    }
  }
  const html = outboundCardHtml({ text: input.text, signature: input.signature, cardSrc, photoSrc });
  return { html, inline, cardSrc, photoSrc };
}
