/** Pure Microsoft Graph mail request shapes. No database and no network. */

export function graphConversationMessagesUrl(conversationId: string) {
  const filter = `conversationId eq '${String(conversationId || "").replace(/'/g, "''")}'`;
  return `https://graph.microsoft.com/v1.0/me/messages?$filter=${encodeURIComponent(filter)}&$select=id,conversationId,from`;
}

export type GraphInlineFile = { name: string; contentType: string; contentId: string; bytes: Buffer };
export type GraphFile = { name: string; contentType: string; bytes: Buffer };

/** Inline images use isInline and contentId. HTML refers to them as cid:contentId. */
export function graphFileAttachments(input: {
  image?: Buffer | null;
  inline?: GraphInlineFile[];
  files?: GraphFile[];
}) {
  return [
    ...(input.image
      ? [{
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: "e-card.jpg",
        contentType: "image/jpeg",
        contentBytes: input.image.toString("base64"),
        isInline: true,
        contentId: "card",
      }]
      : []),
    ...(input.inline ?? []).filter((item) => item.bytes?.length && item.contentId).map((item) => ({
      "@odata.type": "#microsoft.graph.fileAttachment",
      name: item.name || "image",
      contentType: item.contentType || "application/octet-stream",
      contentBytes: item.bytes.toString("base64"),
      isInline: true,
      contentId: item.contentId,
    })),
    ...(input.files ?? []).filter((item) => item.bytes?.length).map((item) => ({
      "@odata.type": "#microsoft.graph.fileAttachment",
      name: item.name,
      contentType: item.contentType,
      contentBytes: item.bytes.toString("base64"),
      isInline: false,
    })),
  ];
}

export function graphSendMailBody(input: {
  to: string;
  subject: string;
  html: string;
  image?: Buffer | null;
  inline?: GraphInlineFile[];
  files?: GraphFile[];
}) {
  const attachments = graphFileAttachments(input);
  const message: {
    subject: string;
    body: { contentType: "HTML"; content: string };
    toRecipients: { emailAddress: { address: string } }[];
    attachments?: ReturnType<typeof graphFileAttachments>;
  } = {
    subject: input.subject,
    body: { contentType: "HTML", content: input.html },
    toRecipients: [{ emailAddress: { address: input.to } }],
  };
  if (attachments.length > 0) message.attachments = attachments;
  return { message, saveToSentItems: true };
}
