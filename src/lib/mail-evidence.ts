/** What a mailbox handoff actually proved. Delivery is never inferred from an archive row. */

export type MailHandoff = {
  provider: "microsoft" | "smtp";
  httpStatus: number | null;
  providerId: string;
  status: "accepted";
};

export type MailAttemptRecord = {
  id: number;
  kind: string;
  title: string;
  contactName: string;
  contactEmail: string;
  createdAt: string;
  provider: string;
  providerStatus: string;
  providerHttp: number | null;
  providerId: string;
  contactIds: number[];
  logLines: string[];
  actionLines: string[];
};

export function acceptedGraph(httpStatus: number): MailHandoff {
  return { provider: "microsoft", httpStatus, providerId: "", status: "accepted" };
}

export function acceptedSmtp(providerId: string): MailHandoff {
  return { provider: "smtp", httpStatus: null, providerId: String(providerId || "").slice(0, 180), status: "accepted" };
}

export function archiveNote(title: string, handoff: MailHandoff | null) {
  const name = String(title || "Message").trim().slice(0, 120);
  if (!handoff) return `${name} archived. No provider response was stored. Delivery is not confirmed.`;
  const http = handoff.httpStatus ? ` HTTP ${handoff.httpStatus}` : "";
  const id = handoff.providerId ? ` Provider id ${handoff.providerId}.` : " No provider message id was returned.";
  return `${name} archived. ${handoff.provider} accepted the submission${http}.${id} Delivery is not confirmed.`;
}

export async function ensureMailEvidenceColumns(sql: { query(text: string): Promise<unknown> }) {
  await sql.query("alter table messages add column if not exists provider text not null default ''");
  await sql.query("alter table messages add column if not exists provider_status text not null default ''");
  await sql.query("alter table messages add column if not exists provider_http integer");
  await sql.query("alter table messages add column if not exists provider_id text not null default ''");
}

function fold(value: string) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function tokens(value: string, min: number) {
  return fold(value).split(" ").filter((word) => word.length >= min);
}

/** A read-only question about an existing card or mail attempt. Not a letter read, draft, or send. */
export function mailStatusRequest(text: string): { text: string } | null {
  const open = String(text || "").replace(/\s+/g, " ").trim();
  if (!open) return null;
  if (/\b(?:dropbox|useful links|form number|beneficiary designation)\b/i.test(open) && !/\b(?:provider receipt|archive row)\b/i.test(open)) return null;
  if (/\be-?letter\b/i.test(open) && /\b(?:read|show|display|wording|template)\b/i.test(open) && !/\b(?:provider receipt|archive row|did not receive)\b/i.test(open)) return null;
  const evidence = /\b(?:provider receipt|send status|was it sent|did\b[^.]{0,48}\breceive|did not receive|not receive|delivery|archive row|provider error|submitted|submission|what did\b[^.]{0,40}\b(?:microsoft|graph|smtp)\b[^.]{0,20}\breturn)\b/i.test(open);
  const mail = /\b(?:e-?cards?|cards?|greetings|birthday|seasons|newsletter|emails?)\b/i.test(open);
  if (!evidence || !mail) return null;
  if (/\b(?:preview|rewrite|shorten)\b/i.test(open) && !/\b(?:receipt|archive|delivered|receive|submission)\b/i.test(open)) return null;
  return { text: open };
}

export function selectMailAttempts(rows: MailAttemptRecord[], question: string) {
  const asked = fold(question);
  const titleHits = rows.filter((row) => tokens(row.title, 6).some((word) => asked.includes(word)));
  if (titleHits.length) return { matched: titleHits, others: rows.filter((row) => !titleHits.includes(row)), titleNamed: true };
  const askedTitle = tokens(question, 6).filter((word) => !/^(?:receive|received|provider|receipt|archive|microsoft|delivery|confirmed|status|error|submission|submitted|return|stored|please|show|cards?|emails?|message|nothing|resend)$/.test(word));
  const namedMiss = askedTitle.some((word) => !rows.some((row) => fold(row.title).includes(word)));
  if (namedMiss) return { matched: [] as MailAttemptRecord[], others: rows.filter((row) => row.kind === "card"), titleNamed: true };
  const nameHits = rows.filter((row) => tokens(row.contactName, 4).some((word) => asked.includes(word)));
  if (nameHits.length) return { matched: nameHits, others: rows.filter((row) => !nameHits.includes(row)), titleNamed: false };
  return { matched: [] as MailAttemptRecord[], others: rows.filter((row) => row.kind === "card").slice(0, 6), titleNamed: false };
}

function outcomeLine(row: MailAttemptRecord) {
  if (row.providerStatus === "accepted") {
    const http = row.providerHttp ? ` HTTP ${row.providerHttp}` : "";
    const id = row.providerId ? `Provider id ${row.providerId}.` : "No provider message id was stored.";
    return `Submission: accepted-unconfirmed. ${row.provider || "mailbox"}${http} accepted the handoff. ${id} Delivery is not confirmed.`;
  }
  if (row.providerStatus === "failed") {
    return "Submission: failed. A stored error is shown below. Delivery is not confirmed.";
  }
  return "Submission: unknowable from stored evidence. The provider response was not saved on this row. An archive row is not a receipt and is not delivery. This check does not infer acceptance from the archive.";
}

export function describeMailAttempts(question: string, rows: MailAttemptRecord[]) {
  const picked = selectMailAttempts(rows, question);
  const lines = [
    "Mail attempt inspection. Read only. Microsoft Graph was not called. SMTP was not called. Nothing was resent, approved, or changed.",
  ];
  if (!picked.matched.length) {
    lines.push("No stored archive row matches that title.");
    if (!picked.others.length) lines.push("No card archive rows are stored. No provider receipt and no provider error are stored.");
    else lines.push(`Other card archive rows exist and were not treated as this attempt: ${picked.others.map((row) => `#${row.id} ${row.title} to ${row.contactName}`).join("; ")}.`);
    lines.push("Delivery is not confirmed.");
    return lines.join("\n");
  }
  if (!picked.titleNamed) lines.push("The question did not name a stored title, so these rows match the named person only. None was chosen as delivered.");
  for (const row of picked.matched) {
    const ids = row.contactIds.length ? row.contactIds.join(", ") : "no contact id stored on this row";
    lines.push(
      [
        `Archive row #${row.id}. Kind: ${row.kind}. Title: ${row.title}.`,
        `Stored at: ${row.createdAt || "timestamp not stored"}.`,
        `Name on the row: ${row.contactName || "not stored"}. Email on the row: ${row.contactEmail || "not stored"}. Contact id: ${ids}.`,
        outcomeLine(row),
        row.logLines.length ? `Contact log (not a provider receipt): ${row.logLines.join(" | ")}` : "Contact log: none stored for this row.",
        row.actionLines.length ? `Approval row (not a provider receipt): ${row.actionLines.join(" | ")}` : "Approval row: none stored for this title.",
      ].join(" "),
    );
  }
  lines.push("Sent Items were not read. Delivery is not confirmed.");
  return lines.join("\n");
}
