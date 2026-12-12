import { cardLabelKey } from "../advisor-intent.ts";
import { reportContactBirthdays } from "../birthday-desk.ts";
import { CARDS, personalize } from "../catalog.ts";
import { shownWebsite } from "../advisor-website.ts";
import { assembleWrittenCards, editorStationeryName, stationeryMismatchNote } from "./written-desk.ts";
import { getSql } from "../db.ts";
import { asksExplicitWebFormSearch } from "../delivery-audience.ts";
import { collapseSavedFormNotes, declinedSavedLink, fileFormInDropbox, formWebPrompt, inspectSavedFormPage, libraryKey, preferredSavedFormLinks, searchOpenWeb } from "../form-lookup.ts";
import { accessToken, listAdvisorLinkRows, readCalendars } from "../advisor-links.ts";
import { connectionSetupBlocked, ISOLATED_EXTERNAL_BLOCK } from "../isolated-test-desk.ts";
import { findMessagesBySubject, sameMailSubject } from "../mailbox-read.ts";
import { accessTokenForAdvisor } from "../microsoft-mail.ts";
import { requestFormTerms, unclearFormAsk } from "../desk-workflows.ts";
import { readConnectedPreview } from "../provider-read.ts";
import { campaignNameKey } from "../drips.ts";
import { unpackEletter, packEletter, letterOnTemplate, ELETTER_DESIGNS, type EletterDesign } from "../eletter.ts";
import { NEWSLETTER_DESIGNS, emptySocial, packNewsletter, renderNewsletter, unpackNewsletter, type NewsletterIssue } from "../newsletter.ts";
import { listUpcomingMeetings } from "../zoom-bookings.ts";
import { OUTBOUND_BLOCKED, outboundBlocked } from "../outbound-guard.ts";
import { pilotMailRefusal } from "../pilot-env.ts";
import { draftFingerprint, type CardProposal, type WrittenDraft, type WrittenPorts, type WrittenPreview } from "./written-desk.ts";
import { describeMailAttempts, ensureMailEvidenceColumns, type MailAttemptRecord } from "../mail-evidence.ts";
import { sqlMeetingDesk } from "./meeting-store.ts";
import { createApprovedOutlook, createApprovedZoom, currentMeetingGrants, meetingCapabilities, readOutlookEventById, readZoomMeetingById } from "./meeting-booking.ts";

function cardProposalFromRow(row: { id: number; payload: string; status?: string } | undefined): CardProposal | null {
  if (!row) return null;
  try {
    const parsed = JSON.parse(String(row.payload || "{}")) as Partial<CardProposal>;
    const status = row.status === "running" || row.status === "withdrawn" || row.status === "handed-off" ? row.status : "pending";
    const outcome = parsed.outcome && ["accepted", "uncertain", "failed", "not-released", "blocked"].includes(parsed.outcome) ? parsed.outcome : "";
    return {
      id: Number(row.id),
      title: String(parsed.title || ""),
      recipient: String(parsed.recipient || ""),
      email: String(parsed.email || ""),
      version: String(parsed.version || ""),
      status,
      outcome,
      detail: String(parsed.detail || ""),
    };
  } catch {
    return null;
  }
}

function replyDraftFromRow(row: { id: number; payload: string } | undefined) {
  if (!row) return null;
  try {
    const parsed = (typeof row.payload === "object" && row.payload) ? row.payload as { to?: string; subject?: string; body?: string; preview?: string } : JSON.parse(String(row.payload || "{}")) as { to?: string; subject?: string; body?: string; preview?: string };
    return { id: Number(row.id), to: String(parsed.to || ""), subject: String(parsed.subject || ""), body: String(parsed.body || parsed.preview || "") };
  } catch {
    return null;
  }
}

function savedLetterFields(row: { id: number; title: string; body: string }, keepUnreadable = false) {
  const letter = unpackEletter(String(row.body || ""));
  if (!letter) return keepUnreadable ? [{ id: Number(row.id), title: String(row.title || ""), recipient: "", design: "", body: "" }] : [];
  const recipient = String(letter.body || "").match(/^dear\s+([^,\n]+)/i)?.[1]?.trim() || "";
  return [{ id: Number(row.id), title: letter.title || String(row.title || ""), recipient, design: letter.design, body: letter.body }];
}

function previewText(draft: WrittenDraft) {
  return draft.sections.map((section, index) => `${index + 1}. ${section.title}\n${section.body}`).join("\n\n");
}

function asIssue(draft: WrittenDraft): NewsletterIssue {
  const design = NEWSLETTER_DESIGNS.some((item) => item.id === draft.design) ? draft.design as NewsletterIssue["design"] : "pine";
  return {
    design,
    kicker: "Newsletter",
    title: draft.title,
    subject: draft.title,
    articles: draft.sections,
    social: emptySocial(),
  };
}

function unpackRow(row: { id: number; body: string } | undefined): WrittenDraft | null {
  if (!row) return null;
  const issue = unpackNewsletter(String(row.body || ""));
  if (!issue || issue.articles.length < 1) return null;
  return {
    title: issue.title,
    design: issue.design,
    letterId: Number(row.id),
    sections: issue.articles.map((article) => ({ title: article.title, body: article.body })),
  };
}

export function createWrittenPorts(advisorId: number, slug: string, code: string, preferredLetterId = 0): WrittenPorts {
  const meetingDesk = sqlMeetingDesk(advisorId, {
    capabilities: (payload) => meetingCapabilities(advisorId, payload),
    createZoom: (payload) => createApprovedZoom(advisorId, payload),
    createOutlook: (payload, zoom) => createApprovedOutlook(advisorId, payload, zoom),
  });
  return {
    meetingDesk,
    designs: NEWSLETTER_DESIGNS.map((item) => ({ id: item.id, name: item.name, detail: item.detail })),
    async getDraft() {
      const sql = await getSql();
      const preferred = Number(preferredLetterId) || 0;
      if (preferred > 0) {
        const chosen = await sql<{ id: number; body: string }>`select id, body from saved_letters where advisor_id = ${advisorId} and id = ${preferred} limit 1`;
        const draft = unpackRow(chosen[0]);
        if (draft) return draft;
      }
      const rows = await sql<{ id: number; body: string }>`select id, body from saved_letters where advisor_id = ${advisorId} order by id desc limit 12`;
      for (const row of rows) {
        const draft = unpackRow(row);
        if (draft) return draft;
      }
      return null;
    },
    async saveDraft(draft) {
      const sql = await getSql();
      const issue = asIssue(draft);
      const body = packNewsletter(issue);
      let letterId = Number(draft.letterId || 0);
      if (letterId > 0) {
        await sql`update saved_letters set title = ${issue.title}, subject = ${issue.subject}, body = ${body} where id = ${letterId} and advisor_id = ${advisorId}`;
      } else {
        const inserted = await sql<{ id: number }>`insert into saved_letters (advisor_id, title, subject, body) values (${advisorId}, ${issue.title}, ${issue.subject}, ${body}) returning id`;
        letterId = Number(inserted[0]?.id || 0);
      }
      const preview = previewText({ ...draft, design: issue.design });
      const brand = await this.brand();
      const signAs = editorStationeryName(brand);
      const note = stationeryMismatchNote(brand);
      const html = renderNewsletter({
        issue,
        contact: {
          name: signAs,
          phone: brand.phone,
          email: brand.email,
          place: brand.company,
          website: brand.website,
        },
        logoSrc: brand.photoOnNewsletter ? brand.photo : "",
        logoFlip: brand.photoOnNewsletter && (Boolean(brand.flipNewsletter) !== Boolean(brand.flipWebsite)),
        mode: "preview",
      });
      let actionId = 0;
      try {
        await sql`update assistant_actions set status = 'discarded' where advisor_id = ${advisorId} and status = 'pending' and kind = 'newsletter-preview'`;
        const stored = await sql<{ id: number }>`insert into assistant_actions (advisor_id, kind, summary, payload) values (${advisorId}, 'newsletter-preview', ${`${issue.title} · not for sending`}, ${JSON.stringify({ ...issue, letterId, preview, previewHtml: html })}) returning id`;
        actionId = Number(stored[0]?.id || 0);
      } catch {
        actionId = 0;
      }
      void slug;
      void code;
      return { id: actionId, letterId, kind: "newsletter-preview", summary: `${issue.title} · ${issue.design} · not for sending`, preview: note ? `${preview}\n\n${note}` : preview, previewHtml: html };
    },
    async listCards() {
      try {
        const sql = await getSql();
        const saved = await sql<{ id: number; title: string; message: string }>`select id, title, message from saved_cards where advisor_id = ${advisorId} order by id desc limit 40`.catch(() => []);
        const shared = await sql<{ id: number; name: string; body: string }>`select id, name, body from platform_templates where kind = 'card' order by id desc limit 40`.catch(() => []);
        const edits = await sql<{ card_id: string; message: string }>`select card_id, message from platform_card_edits`.catch(() => []);
        return assembleWrittenCards({ saved, shared, edits });
      } catch {
        return CARDS.map((card) => ({ title: card.title, message: card.message, image: card.image || "", saved: false }));
      }
    },
    async listContactFacts() {
      const sql = await getSql();
      const rows = await sql<{ full_name: string; email: string; tags: string; birthday: string; kyc_on: string }>`select full_name, email, tags, coalesce(birthday, '') as birthday, coalesce(kyc_on, '') as kyc_on from contacts where advisor_id = ${advisorId} order by full_name, id`;
      return rows.map((row) => ({
        name: String(row.full_name || ""),
        email: String(row.email || ""),
        tags: String(row.tags || ""),
        birthday: String(row.birthday || ""),
        kycOn: String(row.kyc_on || ""),
      }));
    },
    async listContacts(query) {
      const sql = await getSql();
      const needle = query.trim().toLowerCase();
      const rows = await sql<{ full_name: string; email: string; tags: string }>`
        select full_name, email, tags from contacts where advisor_id = ${advisorId}
        and strpos(lower(coalesce(full_name, '') || ' ' || coalesce(email, '') || ' ' || coalesce(tags, '')), ${needle}) > 0
        order by full_name, id`;
      return rows.map(row => ({ name: String(row.full_name || ""), email: String(row.email || ""), tags: String(row.tags || "") }));
    },
    async previewCard(cardTitle, recipient) {
      const cards = await this.listCards();
      const wanted = cardTitle.trim().toLowerCase();
      const matches = cards.filter((card) => card.title.toLowerCase() === wanted || card.title.toLowerCase().includes(wanted));
      if (matches.length !== 1) {
        return { ok: false as const, error: matches.length ? `Which card? ${matches.map((card) => card.title).join(", ")}. Nothing was sent.` : "That card is not on this desk. Nothing was sent." };
      }
      const people = await this.listContacts(recipient);
      const person = people.find((row) => row.name.toLowerCase() === recipient.trim().toLowerCase()) || (people.length === 1 ? people[0] : null);
      if (!person) return { ok: false as const, error: `${recipient.trim() || "That person"} is not a saved contact for this advisor. Nothing was sent.` };
      const message = personalize(matches[0].message, person.name).replace(/^(?:[^\n]*@[^\n]*\n+)+/, "");
      const preview: WrittenPreview = {
        kind: "card-preview",
        summary: `${matches[0].title} · ${person.name} · not for sending`,
        preview: message,
        previewHtml: `<article><h1>${matches[0].title}</h1><p>${message.replace(/\n/g, "<br>")}</p></article>`,
      };
      return { ok: true as const, preview };
    },
    async saveCardMessage(title, message) {
      const wording = message.trim().slice(0, 800);
      if (wording.length < 2) return { ok: false as const, error: "Write the card wording to save." };
      try {
        const sql = await getSql();
        const rows = await sql<{ id: number; title: string }>`select id, title from saved_cards where advisor_id = ${advisorId} order by id desc limit 40`;
        const key = cardLabelKey(title);
        const row = rows.find((item) => cardLabelKey(item.title) === key) || rows.find((item) => item.title.trim().toLowerCase() === title.trim().toLowerCase());
        if (row) {
          await sql`update saved_cards set message = ${wording} where id = ${row.id} and advisor_id = ${advisorId}`;
          return { ok: true as const, title: String(row.title || title) };
        }
        await sql`insert into saved_cards (advisor_id, title, message, image_data) values (${advisorId}, ${title.trim().slice(0, 60)}, ${wording}, ${""})`;
        return { ok: true as const, title: title.trim() };
      } catch {
        return { ok: false as const, error: "The card wording was not saved." };
      }
    },
    async searchForms(query) {
      const unclear = unclearFormAsk(query);
      if (unclear) return unclear;
      if (asksExplicitWebFormSearch(query)) return searchOpenWeb(query);
      const sql = await getSql();
      const links = await sql<{ label: string; url: string }>`select label, url from useful_links where advisor_id = ${advisorId} order by id`;
      const saved = links.map((link) => ({ label: String(link.label || ""), url: String(link.url || "") })).filter((link) => !declinedSavedLink(query, link.label));
      if (!saved.length) return `The Useful Links library is empty.\n${formWebPrompt(query)}`;
      const matched = preferredSavedFormLinks(saved, query);
      const unique: typeof matched = [];
      const seenUrls = new Set<string>();
      for (const link of matched) {
        const key = libraryKey(link.url);
        if (seenUrls.has(key)) continue;
        seenUrls.add(key);
        unique.push(link);
      }
      if (unique.length > 1) {
        const notes: string[] = [];
        for (const link of unique.slice(0, 4)) notes.push(await inspectSavedFormPage(query, link));
        const found = notes.filter((note) => /Form file:/i.test(note));
        if (found.length === 1) return found[0];
        if (found.length > 1) {
          const files = new Set(found.map((note) => note.match(/Form file:\s*(https:\/\/\S+)/i)?.[1] || note));
          if (files.size === 1) return found[0];
          return `${found.join("\n\n")}\nWhich of these files do you want? Nothing was saved or sent.`;
        }
        const terms = requestFormTerms(query);
        const namedNotes = terms.length
          ? notes.filter((note) => terms.every((term) => note.toLowerCase().includes(term)))
          : [];
        if (namedNotes.length) return namedNotes.join("\n\n");
        const opened = notes.filter((note) => /saved page was opened|which of these is it/i.test(note));
        if (opened.length) return opened.join("\n\n");
        const blocked = notes.filter((note) => /access failure|was not inspected|did not open/i.test(note));
        if (blocked.length) return collapseSavedFormNotes(blocked) || blocked[0];
        return formWebPrompt(query);
      }
      if (unique.length === 1) return inspectSavedFormPage(query, unique[0]);
      return formWebPrompt(query);
    },
    async listAppointments() {
      const listed = await listUpcomingMeetings(advisorId);
      return listed.meetings.map((meeting) => ({
        person: String(meeting.client || ""),
        when: String(meeting.when || ""),
        time: String(meeting.time || ""),
        title: String(meeting.title || "Appointment"),
      }));
    },
    async deskContext() {
      const draft = await this.getDraft();
      const sql = await getSql();
      const pending = await sql<{ id: number; status: string; summary: string }>`select id, status, summary from assistant_actions where advisor_id = ${advisorId} and kind = 'written-approval' and status = 'pending' order by id desc limit 1`.catch(() => []);
      const meeting = await sql<{ id: number; summary: string }>`select id, summary from assistant_actions where advisor_id = ${advisorId} and kind = 'meeting-approval' and status = 'pending' order by id desc limit 1`.catch(() => []);
      const connections = await this.listConnections();
      return {
        task: draft?.letterId ? `newsletter #${draft.letterId}` : "none",
        pending: meeting[0] ? `meeting #${meeting[0].id} ${meeting[0].summary}` : pending[0] ? `#${pending[0].id} ${pending[0].summary}` : "none",
        mailbox: /Mailbox: connected/i.test(connections),
        dropbox: /Dropbox: connected/i.test(connections),
      };
    },
    async invalidateApproval() {
      const sql = await getSql();
      await sql`update assistant_actions set status = 'withdrawn' where advisor_id = ${advisorId} and kind = 'written-approval' and status = 'pending'`.catch(() => undefined);
    },
    async cancelScoped(target, id) {
      const sql = await getSql();
      const candidates = await sql<{ id: number; kind: string; payload: string }>`
        select id, kind, payload from assistant_actions where advisor_id = ${advisorId}
        and status = 'pending' and kind in ('meeting-approval', 'written-approval')
        and (${target} = 'either' or kind = ${target})
        and (${id} = 0 or id = ${id}) order by id desc limit 2`;
      if (!candidates.length) return "No matching pending approval was found. Nothing was cancelled.";
      if (candidates.length !== 1) return "Which pending approval should I cancel? Give its number. Nothing was cancelled.";
      const row = candidates[0];
      const changed = await sql`update assistant_actions set status = 'withdrawn'
        where advisor_id = ${advisorId} and id = ${row.id} and kind = ${row.kind}
        and payload = ${row.payload} and status = 'pending' returning id`;
      if (!changed.length) return "That approval changed. I did not cancel it.";
      return `Cancelled the pending ${row.kind === "meeting-approval" ? "meeting" : "email"} approval #${row.id}. It will not run. Nothing was sent.`;
    },
    async approvePending() {
      const sql = await getSql();
      const rows = await sql<{ id: number; payload: string }>`select id, payload from assistant_actions where advisor_id = ${advisorId} and kind = 'written-approval' and status = 'pending' order by id desc limit 1`.catch(() => []);
      const row = rows[0];
      if (!row) return "Nothing is waiting for approval. Nothing was sent.";
      const draft = await this.getDraft();
      let fingerprint = "";
      try { fingerprint = String(JSON.parse(String(row.payload || "{}")).fingerprint || ""); } catch { fingerprint = ""; }
      if (fingerprint && fingerprint !== draftFingerprint(draft)) {
        await sql`update assistant_actions set status = 'withdrawn' where id = ${row.id} and advisor_id = ${advisorId}`;
        return "The draft changed after that approval was prepared. The approval is withdrawn. Nothing was sent.";
      }
      return `Approval #${row.id} still matches this draft. Outbound mail is blocked, so it was not sent.`;
    },
    async recordExactCardApproval(input) {
      const sql = await getSql();
      const title = String(input.title || "").trim().slice(0, 120);
      const recipient = String(input.recipient || "").trim().slice(0, 120);
      const email = String(input.email || "").trim().toLowerCase().slice(0, 180);
      const rows = await sql<{ id: number; payload: string }>`select id, payload from assistant_actions where advisor_id = ${advisorId} and kind = 'card-approval' and status = 'approved' order by id desc limit 30`.catch(() => []);
      for (const row of rows) {
        try {
          const payload = JSON.parse(String(row.payload || "{}")) as { title?: string; email?: string };
          if (String(payload.title || "").trim().toLowerCase() === title.toLowerCase() && String(payload.email || "").trim().toLowerCase() === email) {
            return { id: Number(row.id), already: true };
          }
        } catch {
          continue;
        }
      }
      const summary = `${title} · ${recipient} · exact approval · not sent`.slice(0, 180);
      const payload = JSON.stringify({ title, recipient, email, exact: true, sent: false });
      const inserted = await sql<{ id: number }>`insert into assistant_actions (advisor_id, kind, summary, payload, status) values (${advisorId}, 'card-approval', ${summary}, ${payload}, 'approved') returning id`.catch(() => []);
      return { id: Number(inserted[0]?.id || 0), already: false };
    },
    async listCardProposals() {
      const sql = await getSql();
      const rows = await sql<{ id: number; payload: string; status: string }>`select id, payload, status from assistant_actions where advisor_id = ${advisorId} and kind = 'card-proposal' order by id desc limit 20`.catch(() => []);
      return rows.flatMap((row) => {
        const proposal = cardProposalFromRow(row);
        return proposal ? [proposal] : [];
      });
    },
    async saveCardProposal(input) {
      const sql = await getSql();
      const title = String(input.title || "").trim().slice(0, 120);
      const recipient = String(input.recipient || "").trim().slice(0, 120);
      const email = String(input.email || "").trim().toLowerCase().slice(0, 180);
      const version = String(input.version || "").trim().slice(0, 32);
      const summary = `${title} · ${recipient} · proposal · not sent`.slice(0, 180);
      const payload = JSON.stringify({ title, recipient, email, version, outcome: "", detail: "", sent: false });
      const inserted = await sql<{ id: number }>`insert into assistant_actions (advisor_id, kind, summary, payload, status) values (${advisorId}, 'card-proposal', ${summary}, ${payload}, 'pending') returning id`.catch(() => []);
      return { id: Number(inserted[0]?.id || 0) };
    },
    async claimCardProposal(id) {
      const sql = await getSql();
      const rows = await sql`update assistant_actions set status = 'running'
        where id = ${id} and advisor_id = ${advisorId} and kind = 'card-proposal' and status = 'pending' returning id`;
      return rows.length === 1;
    },
    async settleCardProposal(id, patch) {
      const sql = await getSql();
      const rows = await sql<{ id: number; payload: string; status: string }>`select id, payload, status from assistant_actions where id = ${Number(id)} and advisor_id = ${advisorId} and kind = 'card-proposal' limit 1`.catch(() => []);
      const current = cardProposalFromRow(rows[0]);
      if (!current) return null;
      const next = { ...current, status: patch.status, outcome: patch.outcome, detail: String(patch.detail || "").slice(0, 400) };
      const payload = JSON.stringify({ title: next.title, recipient: next.recipient, email: next.email, version: next.version, outcome: next.outcome, detail: next.detail, sent: false });
      const updated = await sql<{ id: number }>`update assistant_actions set status = ${patch.status}, payload = ${payload} where id = ${current.id} and advisor_id = ${advisorId} and kind = 'card-proposal' and status = ${patch.status === "handed-off" ? "running" : "pending"} returning id`.catch(() => []);
      return updated[0] ? next : null;
    },
    async handoffCard(input) {
      const refusal = pilotMailRefusal(input.email);
      if (refusal) return { outcome: "blocked" as const, detail: refusal };
      if (outboundBlocked()) return { outcome: "blocked" as const, detail: OUTBOUND_BLOCKED };
      return { outcome: "not-released" as const, detail: "Card provider handoff is not released on this pilot. No provider was called. Nothing was sent. It was not retried." };
    },
    async saveEmail(subject, body) {
      const saved = await this.insertReplyDraft({ to: "", subject, body });
      return `Draft email “${saved.subject}” is saved. Draft record #${saved.id}. The mailbox is not required for a draft. Nothing was sent.\n\n${saved.body}`;
    },
    async getReplyDraft() {
      const sql = await getSql();
      const rows = await sql<{ id: number; payload: string }>`select id, payload from assistant_actions where advisor_id = ${advisorId} and kind = 'email-reply-preview' and status = 'pending' order by id desc limit 1`.catch(() => []);
      const row = rows[0];
      if (!row) return null;
      try {
        const parsed = JSON.parse(String(row.payload || "{}")) as { to?: string; subject?: string; body?: string; preview?: string };
        return { id: Number(row.id), to: String(parsed.to || ""), subject: String(parsed.subject || ""), body: String(parsed.body || parsed.preview || "") };
      } catch {
        return null;
      }
    },
    async readReplyDraft(id) {
      const sql = await getSql();
      const rows = await sql<{ id: number; payload: string }>`select id, payload from assistant_actions where id = ${Number(id)} and advisor_id = ${advisorId} and kind = 'email-reply-preview' and status = 'pending' limit 1`.catch(() => []);
      return replyDraftFromRow(rows[0]);
    },
    async findReplyDrafts(subject) {
      const sql = await getSql();
      const rows = await sql<{ id: number; payload: string }>`select id, payload from assistant_actions where advisor_id = ${advisorId} and kind = 'email-reply-preview' and status = 'pending' order by id desc limit 40`.catch(() => []);
      return rows.flatMap((row) => {
        const draft = replyDraftFromRow(row);
        return draft && sameMailSubject(draft.subject, subject) ? [draft] : [];
      });
    },
    async insertReplyDraft(next) {
      const sql = await getSql();
      const to = String(next.to || "").slice(0, 240);
      const subject = String(next.subject || "Draft").slice(0, 180);
      const body = String(next.body || "").slice(0, 4000);
      const summary = `To ${to} · ${subject} · not sent`.slice(0, 180);
      const payload = JSON.stringify({ to, subject, body, preview: body, sourceSubject: subject });
      const inserted = await sql<{ id: number }>`insert into assistant_actions (advisor_id, kind, summary, payload, status) values (${advisorId}, 'email-reply-preview', ${summary}, ${payload}, 'pending') returning id`.catch(() => []);
      return { id: Number(inserted[0]?.id || 0), to, subject, body };
    },
    async reviseReplyDraft(next) {
      const sql = await getSql();
      const to = String(next.to || "").slice(0, 240);
      const subject = String(next.subject || "").slice(0, 180);
      const body = String(next.body || "").slice(0, 4000);
      if (!next.id) return this.insertReplyDraft({ to, subject: subject || "Draft", body });
      const rows = await sql<{ id: number; payload: string }>`select id, payload from assistant_actions where id = ${Number(next.id)} and advisor_id = ${advisorId} and kind = 'email-reply-preview' and status = 'pending' limit 1`.catch(() => []);
      const row = rows[0];
      if (!row) return { id: 0, to, subject, body };
      let current = { id: Number(row.id), to: "", subject: "", body: "" };
      try {
        const parsed = JSON.parse(String(row.payload || "{}")) as { to?: string; subject?: string; body?: string; preview?: string };
        current = { id: Number(row.id), to: String(parsed.to || ""), subject: String(parsed.subject || ""), body: String(parsed.body || parsed.preview || "") };
      } catch {
        return { id: 0, to, subject, body };
      }
      const storedTo = String(next.to || current.to || "").slice(0, 240);
      const storedSubject = String(next.subject || current.subject || "Reply").slice(0, 180);
      const storedBody = String(next.body || current.body || "").slice(0, 4000);
      const summary = `To ${storedTo} · ${storedSubject} · not sent`.slice(0, 180);
      const payload = JSON.stringify({ to: storedTo, subject: storedSubject, body: storedBody, preview: storedBody, sourceSubject: storedSubject });
      const updated = await sql<{ id: number }>`update assistant_actions set summary = ${summary}, payload = ${payload} where id = ${current.id} and advisor_id = ${advisorId} and kind = 'email-reply-preview' and status = 'pending' returning id`.catch(() => []);
      if (!updated[0]) return { id: 0, to: current.to, subject: current.subject, body: current.body };
      const stored = await this.readReplyDraft(current.id);
      if (!stored || stored.body !== storedBody) return { id: 0, to: current.to, subject: current.subject, body: current.body };
      return stored;
    },
    async withdrawSendApprovals() {
      const sql = await getSql();
      const rows = await sql<{ id: number }>`update assistant_actions set status = 'withdrawn' where advisor_id = ${advisorId} and status = 'pending' and kind in ('email-draft', 'written-approval') returning id`.catch(() => []);
      return rows.length;
    },
    async pendingSendApproval() {
      const sql = await getSql();
      const rows = await sql<{ id: number; summary: string }>`select id, summary from assistant_actions where advisor_id = ${advisorId} and status = 'pending' and kind in ('written-approval', 'email-draft') order by id desc limit 1`.catch(() => []);
      const row = rows[0];
      return row ? { id: Number(row.id), summary: String(row.summary || "") } : null;
    },
    async getLetter() {
      const sql = await getSql();
      const rows = await sql<{ id: number; payload: string }>`select id, payload from assistant_actions where advisor_id = ${advisorId} and kind = 'eletter-preview' and status = 'pending' order by id desc limit 1`.catch(() => []);
      const row = rows[0];
      if (!row) return null;
      try {
        const parsed = JSON.parse(String(row.payload || "{}")) as { recipient?: string; title?: string; body?: string; design?: string };
        return {
          id: Number(row.id),
          recipient: String(parsed.recipient || ""),
          title: String(parsed.title || ""),
          body: String(parsed.body || ""),
          design: String(parsed.design || ""),
        };
      } catch {
        return null;
      }
    },
    async saveLetter(letter) {
      const sql = await getSql();
      const design = (ELETTER_DESIGNS.some((item) => item.id === letter.design) ? letter.design : "plum") as EletterDesign;
      const packed = letterOnTemplate({ template: null, design, title: letter.title || "A letter", body: letter.body, who: letter.recipient });
      const body = packEletter({ ...packed, social: emptySocial() });
      const inserted = await sql<{ id: number }>`insert into saved_letters (advisor_id, title, subject, body) values (${advisorId}, ${packed.title}, ${packed.subject}, ${body}) returning id`.catch(() => []);
      const id = Number(inserted[0]?.id || 0);
      if (!id) return { id: 0, letterId: 0, kind: "eletter-preview", summary: "not saved", preview: letter.body, previewHtml: "" };
      await sql`insert into assistant_actions (advisor_id, kind, summary, payload, status) values (${advisorId}, 'eletter-preview', ${`Saved e-letter #${id}`}, ${JSON.stringify({ ...letter, letterId: id, design })}, 'pending')`.catch(() => undefined);
      return { id, letterId: id, kind: "eletter-preview", summary: `Saved e-letter #${id}`, preview: packed.body, previewHtml: "" };
    },
    async listSavedLetters() {
      const sql = await getSql();
      const rows = await sql<{ id: number; title: string; body: string }>`select id, title, body from saved_letters where advisor_id = ${advisorId} order by id asc limit 80`.catch(() => []);
      return rows.flatMap((row) => savedLetterFields(row));
    },
    async readSavedLetter(id) {
      const wanted = Number(id);
      if (!(wanted > 0)) return null;
      const sql = await getSql();
      const rows = await sql<{ id: number; title: string; body: string }>`select id, title, body from saved_letters where id = ${wanted} and advisor_id = ${advisorId} limit 1`.catch(() => []);
      const row = rows[0];
      return row ? savedLetterFields(row, true)[0] || null : null;
    },
    async inspectMailAttempts(question) {
      const sql = await getSql();
      await ensureMailEvidenceColumns(sql).catch(() => undefined);
      const messages = await sql<{
        id: number;
        kind: string;
        title: string;
        contact_name: string;
        contact_email: string;
        created_at: string;
        provider: string;
        provider_status: string;
        provider_http: number | null;
        provider_id: string;
      }>`
        select id, kind, title, contact_name, contact_email, created_at,
          coalesce(provider, '') as provider,
          coalesce(provider_status, '') as provider_status,
          provider_http,
          coalesce(provider_id, '') as provider_id
        from messages
        where advisor_id = ${advisorId}
        order by id desc
        limit 40
      `.catch(() => []);
      const contacts = await sql<{ id: number; full_name: string; email: string }>`
        select id, full_name, email from contacts where advisor_id = ${advisorId} order by id asc limit 500
      `.catch(() => []);
      const logs = await sql<{ contact_id: number; summary: string; created_at: string }>`
        select contact_id, summary, created_at from contact_logs
        where advisor_id = ${advisorId} and kind in ('card', 'eletter', 'newsletter')
        order by id desc limit 40
      `.catch(() => []);
      const actions = await sql<{ id: number; kind: string; status: string; summary: string; created_at: string }>`
        select id, kind, status, summary, created_at from assistant_actions
        where advisor_id = ${advisorId} and kind in ('card', 'card-preview')
        order by id desc limit 20
      `.catch(() => []);
      const records: MailAttemptRecord[] = messages.map((row) => {
        const email = String(row.contact_email || "").trim().toLowerCase();
        const name = String(row.contact_name || "").trim().toLowerCase();
        const contactIds = contacts
          .filter((person) => (email && String(person.email || "").trim().toLowerCase() === email) || (name && String(person.full_name || "").trim().toLowerCase() === name))
          .map((person) => Number(person.id));
        const logLines = logs
          .filter((item) => contactIds.includes(Number(item.contact_id)) && String(item.summary || "").toLowerCase().includes(String(row.title || "").toLowerCase()))
          .map((item) => `#${item.created_at}: ${item.summary}`);
        const actionLines = actions
          .filter((item) => String(item.summary || "").toLowerCase().includes(String(row.title || "").toLowerCase()))
          .map((item) => `#${item.id} ${item.kind} ${item.status} at ${item.created_at}: ${item.summary}`);
        return {
          id: Number(row.id),
          kind: String(row.kind || ""),
          title: String(row.title || ""),
          contactName: String(row.contact_name || ""),
          contactEmail: String(row.contact_email || ""),
          createdAt: row.created_at ? new Date(row.created_at).toISOString() : "",
          provider: String(row.provider || ""),
          providerStatus: String(row.provider_status || ""),
          providerHttp: row.provider_http == null ? null : Number(row.provider_http),
          providerId: String(row.provider_id || ""),
          contactIds,
          logLines,
          actionLines,
        };
      });
      return describeMailAttempts(question, records);
    },
    async readSavedNewsletter(id) {
      const wanted = Number(id);
      if (!(wanted > 0)) return null;
      const sql = await getSql();
      const rows = await sql<{ id: number; body: string }>`select id, body from saved_letters where id = ${wanted} and advisor_id = ${advisorId} limit 1`.catch(() => []);
      return unpackRow(rows[0]);
    },
    async listSavedNewsletters() {
      const sql = await getSql();
      const rows = await sql<{ id: number; body: string }>`select id, title, body from saved_letters where advisor_id = ${advisorId} order by id asc limit 80`.catch(() => []);
      return rows.flatMap((row) => {
        const draft = unpackRow(row);
        if (!draft) return [];
        return [{ id: Number(row.id), title: draft.title, design: draft.design, sections: draft.sections }];
      });
    },
    async updateLetter(letter) {
      const sql = await getSql();
      const id = Number(letter.id || 0);
      if (!id) return { id: 0, letterId: 0, kind: "eletter-preview", summary: "not saved", preview: letter.body, previewHtml: "" };
      const rows = await sql<{ body: string }>`select body from saved_letters where id = ${id} and advisor_id = ${advisorId} limit 1`.catch(() => []);
      const current = unpackEletter(String(rows[0]?.body || ""));
      if (!current) return { id: 0, letterId: 0, kind: "eletter-preview", summary: "not saved", preview: letter.body, previewHtml: "" };
      const design = (ELETTER_DESIGNS.some((item) => item.id === (letter.design || current.design)) ? (letter.design || current.design) : current.design) as EletterDesign;
      const title = String(letter.title || current.title).slice(0, 120);
      const next = { ...current, design, title, subject: title, body: String(letter.body || current.body).slice(0, 8000), social: emptySocial() };
      const packed = packEletter(next);
      const updated = await sql<{ id: number }>`update saved_letters set title = ${title}, subject = ${title}, body = ${packed} where id = ${id} and advisor_id = ${advisorId} returning id`.catch(() => []);
      if (!updated[0]) return { id: 0, letterId: 0, kind: "eletter-preview", summary: "not saved", preview: next.body, previewHtml: "" };
      return { id, letterId: id, kind: "eletter-preview", summary: `Updated e-letter #${id}`, preview: next.body, previewHtml: "" };
    },
    async listLetterTemplates() {
      const sql = await getSql();
      const rows = await sql<{ name: string; body: string }>`select name, body from platform_templates where kind = 'eletter' order by id desc limit 20`.catch(() => []);
      return rows.flatMap((row) => {
        const letter = unpackEletter(String(row.body || ""));
        const name = String(row.name || letter?.title || "").trim();
        return letter && name ? [{ id: letter.design, name, detail: "Saved e-letter template" }] : [];
      });
    },
    async listCampaigns() {
      const sql = await getSql();
      const rows = await sql<{ name: string; steps: string; every_days: number | null; design: string | null }>`select name, steps, every_days, design from drip_campaigns where advisor_id = ${advisorId} order by id desc limit 20`.catch(() => []);
      return rows.map((row) => {
        let steps = 0;
        try { steps = Array.isArray(JSON.parse(String(row.steps || "[]"))) ? JSON.parse(String(row.steps || "[]")).length : 0; } catch { steps = 0; }
        return { name: String(row.name || "Campaign"), steps, everyDays: Number(row.every_days) || 0, design: String(row.design || "") };
      });
    },
    async listConnections() {
      try {
        const rows = await listAdvisorLinkRows(advisorId);
        const sql = await getSql();
        const mail = await sql<{ stored: boolean; provider: string }>`select (length(coalesce(ms_refresh, '')) > 0) as stored, coalesce(mail_provider, '') as provider from advisors where id = ${advisorId} limit 1`.catch(() => []);
        const mailbox = Boolean(mail[0]?.stored) || Boolean(String(mail[0]?.provider || "").trim());
        const lines = [
          `Mailbox: ${mailbox ? "connected" : "not connected"}`,
          ...rows.map((row) => `${row.label}: ${row.connected ? "connected" : "not connected"}`),
        ];
        return `${lines.join("\n")}\nNothing was sent, booked, or uploaded.`;
      } catch (error) {
        const message = error instanceof Error ? error.message : "unreadable";
        return `Connections could not be read (${message}). Nothing was guessed, sent, booked, or uploaded.`;
      }
    },
    async listUsefulLinks() {
      const sql = await getSql();
      const rows = await sql<{ label: string; url: string }>`select label, url from useful_links where advisor_id = ${advisorId} order by id`.catch(() => []);
      if (!rows.length) return "No Useful Links are saved for this advisor. Nothing was invented.";
      return `Saved Useful Links:\n${rows.map((row) => `- ${row.label}: ${row.url}`).join("\n")}\nNothing was sent.`;
    },
    async searchWeb(query) {
      return searchOpenWeb(query);
    },
    async fileForm(folder, href) {
      let token = "";
      try { token = await accessToken(advisorId, "dropbox") || ""; } catch { token = ""; }
      return fileFormInDropbox({ token, folderName: folder, href });
    },
    async birthdayStatus(when: "today" | "yesterday" = "today") {
      const sql = await getSql();
      const query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => sql.query<T>(text, params);
      return reportContactBirthdays({ query }, advisorId, when);
    },
    async readInboxSubject(subject) {
      const wanted = String(subject || "").trim();
      if (connectionSetupBlocked()) return { ok: false as const, subject: wanted, requestUrl: "", limitation: ISOLATED_EXTERNAL_BLOCK };
      try {
        const token = await accessTokenForAdvisor(advisorId);
        return await findMessagesBySubject(fetch, token, wanted);
      } catch (error) {
        const message = error instanceof Error ? error.message : "The mailbox could not be searched.";
        const limitation = /connect microsoft/i.test(message)
          ? "The mailbox is not connected. Connect Microsoft Email in Settings, then I can search it."
          : message.slice(0, 240);
        return { ok: false as const, subject: wanted, requestUrl: "", limitation };
      }
    },
    async readService(kind, request) {
      if (kind === "calendar") {
        try {
          const calendar = await readCalendars(advisorId);
          if (!calendar.connected && !calendar.events?.length) return `${calendar.error || "The calendar is not connected."}\nNothing was booked.`;
          const lines = (calendar.events || []).slice(0, 12).map((item) => `- ${item.source || "Calendar"}: ${item.title || "Busy"}${item.start ? ` — ${item.start}` : ""}`);
          return `Calendar events:\n${lines.join("\n") || "No events were returned."}\n${calendar.error || ""}\nNothing was booked.`.replace(/\n{2,}/g, "\n");
        } catch (error) {
          const message = error instanceof Error ? error.message : "The calendar could not be read.";
          return `${message}\nNothing was booked.`;
        }
      }
      if (kind === "inbox" || kind === "zoom" || kind === "dropbox") return readConnectedPreview(advisorId, kind, request || "");
      return "Say inbox, calendar, zoom, or dropbox. Nothing was read or sent.";
    },
    async readCalendarWindow(input) {
      const calendar = await readCalendars(advisorId, { start: input.startUtc, end: input.endUtc });
      const events = (calendar.events || []).filter((item) => String(item.source || "") === "Outlook").map((item) => ({
        title: item.title || "Busy",
        start: item.start || "",
        end: item.end || "",
        source: item.source || "",
        id: item.id || "",
        join: item.join || "",
        attendees: item.attendees || [],
      }));
      const truncated = Boolean(calendar.outlookTruncated);
      const error = calendar.error || "";
      const connected = Boolean(calendar.outlookConnected);
      return { connected, covered: connected && !error && !truncated, truncated, error, events };
    },
    async readZoomMeeting(id) {
      return readZoomMeetingById(advisorId, id);
    },
    async readOutlookEvent(id) {
      return readOutlookEventById(advisorId, id);
    },
    async readCapabilities() {
      return currentMeetingGrants(advisorId);
    },
    async brand() {
      try {
        const sql = await getSql();
        const rows = await sql<{
          photo: string;
          social: string;
          name: string;
          editor_name: string;
          title: string;
          phone: string;
          email: string;
          company: string;
          website: string;
          site_mode: string;
          site_url: string;
          slug: string;
          practice: string;
        }>`select coalesce(public_photo, '') as photo, coalesce(public_social, '') as social, coalesce(public_name, advisor_name, '') as name, coalesce(advisor_name, '') as editor_name, coalesce(public_title, '') as title, coalesce(public_phone, '') as phone, coalesce(public_card_email, email, '') as email, coalesce(nullif(public_company, ''), practice_name, '') as company, coalesce(public_website, '') as website, coalesce(site_mode, '') as site_mode, coalesce(site_url, '') as site_url, coalesce(slug, '') as slug, coalesce(practice_name, '') as practice from advisors where id = ${advisorId} limit 1`;
        const row = rows[0];
        const photo = String(row?.photo || "");
        const usable = photo.startsWith("data:image/") || photo.startsWith("/") || photo.startsWith("https://") ? photo : "";
        let newsletter = false;
        let letter = false;
        let card = true;
        let flipNewsletter = false;
        let flipWebsite = false;
        let flipCard = false;
        try {
          const parsed = JSON.parse(String(row?.social || "{}")) as { photoOnNewsletter?: boolean; photoOnEletter?: boolean; photoOnCard?: boolean; flipNewsletter?: boolean; flipWebsite?: boolean; flipCard?: boolean };
          newsletter = Boolean(parsed.photoOnNewsletter);
          letter = parsed.photoOnEletter === undefined ? newsletter : Boolean(parsed.photoOnEletter);
          card = parsed.photoOnCard === undefined ? true : Boolean(parsed.photoOnCard);
          flipNewsletter = Boolean(parsed.flipNewsletter);
          flipWebsite = Boolean(parsed.flipWebsite);
          flipCard = Boolean(parsed.flipCard);
        } catch {
          newsletter = false;
        }
        const name = String(row?.name || "");
        const company = String(row?.company || "");
        return {
          photo: usable,
          photoOnCard: card,
          photoOnNewsletter: newsletter,
          photoOnLetter: letter,
          flipNewsletter,
          flipWebsite,
          flipCard,
          name,
          editorName: String(row?.editor_name || ""),
          title: String(row?.title || ""),
          phone: String(row?.phone || ""),
          email: String(row?.email || ""),
          company: company.toLowerCase() === name.toLowerCase() ? "" : company,
          website: shownWebsite({ siteMode: row?.site_mode, siteUrl: row?.site_url, publicWebsite: row?.website, slug: row?.slug }),
        };
      } catch {
        return { photo: "", photoOnCard: false, photoOnNewsletter: false, photoOnLetter: false, name: "", title: "", phone: "", email: "", company: "", website: "" };
      }
    },
    async getCampaign(name) {
      const sql = await getSql();
      const rows = await sql<{ name: string; steps: string; every_days: number; design: string }>`select name, steps, every_days, design from drip_campaigns where advisor_id = ${advisorId} order by id desc limit 20`.catch(() => []);
      const wanted = campaignNameKey(name);
      if (wanted.length < 2) return null;
      const scored = rows.flatMap((item) => {
        const key = campaignNameKey(String(item.name || ""));
        if (key.length < 2) return [];
        if (key === wanted) return [{ item, score: 3, key }];
        if (wanted.split(" ").length >= 2 && key.includes(wanted)) return [{ item, score: 2, key }];
        if (key.split(" ").length >= 2 && wanted.includes(key)) return [{ item, score: 1, key }];
        return [];
      }).sort((left, right) => right.score - left.score || right.key.length - left.key.length);
      const best = scored[0];
      if (!best) return null;
      const tied = scored.filter((item) => item.score === best.score);
      if (new Set(tied.map((item) => item.key)).size > 1) return null;
      const row = best.item;
      let steps: Array<{ title: string; body: string }> = [];
      try {
        const parsed = JSON.parse(String(row.steps || "[]")) as Array<{ title?: string; body?: string }>;
        steps = Array.isArray(parsed) ? parsed.map((step) => ({ title: String(step.title || ""), body: String(step.body || "") })).filter((step) => step.title || step.body) : [];
      } catch {
        steps = [];
      }
      return { name: String(row.name || name), steps, everyDays: Number(row.every_days) || 7, design: String(row.design || "plum") };
    },
    async recordPreview(preview, payload) {
      const sql = await getSql();
      const stored = await sql<{ id: number }>`insert into assistant_actions (advisor_id, kind, summary, payload, status) values (${advisorId}, ${preview.kind}, ${preview.summary.slice(0, 180)}, ${JSON.stringify({ ...payload, preview: preview.preview, previewHtml: preview.previewHtml, image: preview.previewImage || "" })}, 'pending') returning id`.catch(() => []);
      return Number(stored[0]?.id || 0);
    },
  };
}
