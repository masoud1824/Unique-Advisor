/** Advisor birthday settings. This module stores and previews only. It does not schedule or send. */

import { dropboxBirthdayReady } from "./birthday-dropbox.ts";
import {
  planBirthdayRun,
  previewBirthdayCard,
  personHasBirthday,
  yesterday,
  zonedParts,
  type BirthdaySettings,
  type BirthdayPerson,
} from "./birthday-job.ts";
import { outboundBlocked } from "./outbound-guard.ts";
import { CARDS } from "./catalog.ts";

export type BirthdaySql = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

export const BIRTHDAY_AUTOMATION_OFF =
  "Choose one of the saved cards and confirm it before the 9:00 check can be turned on. A new card was not created. Nothing was sent.";

export function birthdayReadiness() {
  const blocked = outboundBlocked();
  return {
    codeReady: true,
    schedulerReady: true,
    providerReady: false,
    automation: blocked ? "blocked" as const : "configured" as const,
    note: blocked
      ? "The 9:00 check can be turned on for this desk. Mail delivery is not configured in this environment, so the check does not call a provider and does not mark a card failed. Nothing is sent from this screen."
      : "The 9:00 check uses the confirmed saved card. This screen does not send. If the mailbox is not connected, the check says so and does not mark the card delivered.",
  };
}

const ZONES = ["America/Toronto", "America/Vancouver", "America/Winnipeg", "America/Halifax", "America/St_Johns", "UTC"];

export function cleanBirthdayZone(value: string) {
  return ZONES.includes(value) ? value : "America/Toronto";
}

export function cleanBirthdaySource(value: string): BirthdaySettings["source"] {
  return value === "desk" || value === "dropbox" ? value : "";
}

function sameAdvisor(left: number, right: number) {
  return Number(left) === Number(right) && Number(left) > 0;
}

async function ensureRow(sql: BirthdaySql, advisorId: number) {
  const rows = await sql.query("select advisor_id from birthday_settings where advisor_id = $1", [advisorId]);
  if (rows.length) return;
  await sql.query(
    `insert into birthday_settings (advisor_id, enabled, source, timezone, feb29, card_title, template_version, confirmed_version, last_run_date, source_ref)
     values ($1, false, '', 'America/Toronto', 'skip', '', 1, 0, '', '')`,
    [advisorId],
  );
}

async function matchingSavedCard(sql: BirthdaySql, advisorId: number, cardTitle: string) {
  const wanted = String(cardTitle || "").trim();
  if (!wanted) return "";
  const cards = await sql.query<Record<string, unknown>>(
    "select title, message from saved_cards where advisor_id = $1 order by id",
    [advisorId],
  );
  const match = cards.find((card) => String(card.message || "").trim() === wanted || String(card.title || "").trim() === wanted);
  return match ? String(match.message || "").trim() : "";
}

export async function readBirthdayDesk(sql: BirthdaySql, advisorId: number) {
  await ensureRow(sql, advisorId);
  const settings = await sql.query<Record<string, unknown>>("select * from birthday_settings where advisor_id = $1", [advisorId]);
  const row = settings[0] || {};
  const contacts = await sql.query<Record<string, unknown>>(
    "select id, full_name, email, birthday, tags from contacts where advisor_id = $1 order by full_name",
    [advisorId],
  );
  const cards = await sql.query<Record<string, unknown>>(
    "select id, title, message from saved_cards where advisor_id = $1 order by id",
    [advisorId],
  );
  const notices = await sql.query<Record<string, unknown>>(
    "select id, run_date, body, created_at from birthday_notices where advisor_id = $1 order by id desc limit 12",
    [advisorId],
  );
  const missing = contacts.filter((contact) => !String(contact.birthday || "").trim());
  const dropbox = dropboxBirthdayReady();
  const storedEnabled = birthdaySwitchOn(row.enabled);
  return {
    ok: true as const,
    advisorId,
    enabled: storedEnabled,
    storedEnabled,
    source: cleanBirthdaySource(String(row.source || "")),
    sourceRef: String(row.source_ref || ""),
    timezone: cleanBirthdayZone(String(row.timezone || "America/Toronto")),
    feb29: row.feb29 === "march1" ? "march1" as const : "skip" as const,
    cardTitle: String(row.card_title || ""),
    templateVersion: Number(row.template_version || 1),
    confirmedVersion: Number(row.confirmed_version || 0),
    needsConfirmation: Number(row.confirmed_version || 0) !== Number(row.template_version || 1),
    cards: cards.map((card) => ({ id: Number(card.id), title: String(card.title || ""), message: String(card.message || "") })),
    missingDates: missing.map((contact) => ({ id: Number(contact.id), name: String(contact.full_name || "") })),
    notices: notices.map((notice) => ({ id: Number(notice.id), runDate: String(notice.run_date || ""), body: String(notice.body || "") })),
    dropbox,
    readiness: birthdayReadiness(),
    zones: ZONES,
  };
}

/** Contacts whose birthday is today or yesterday. This does not send a card. */
export async function reportContactBirthdays(sql: BirthdaySql, advisorId: number, when: "today" | "yesterday" = "today", now = new Date()) {
  const desk = await readBirthdayDesk(sql, advisorId);
  const rows = await sql.query<Record<string, unknown>>("select id, full_name, email, birthday, tags from contacts where advisor_id = $1 order by full_name", [advisorId]);
  const people: BirthdayPerson[] = rows.map((row) => ({
    contactId: String(row.id),
    name: String(row.full_name || ""),
    email: String(row.email || "").match(/[^\s@]+@[^\s@]+\.[^\s@]+/)?.[0] || "",
    birthday: String(row.birthday || ""),
    unsubscribed: /unsubscribed/i.test(String(row.tags || "")),
  }));
  const local = zonedParts(now, desk.timezone || "America/Toronto");
  const date = when === "yesterday" ? yesterday(local.date) : local.date;
  const [year, month, day] = date.split("-");
  const due = people.filter((person) => personHasBirthday(person, { year, month, day, hour: "12", minute: "00", date }, desk.feb29));
  const label = when === "yesterday" ? "Yesterday's birthdays" : "Today's birthdays";
  const control = `\n\n${birthdayControlReport({ preference: desk.storedEnabled, execution: "unknown" })}`;
  if (!due.length) return `${when === "yesterday" ? "Nobody in your contacts had a birthday yesterday. Nothing was sent." : "Nobody in your contacts has a birthday today. Nothing was sent."}${control}`;
  const birthdayTitles = new Set(birthdayCardPool(desk.cards).map((card) => card.title.trim().toLowerCase()).filter(Boolean));
  let mailed: Array<Record<string, unknown>> = [];
  try {
    mailed = await sql.query<Record<string, unknown>>("select title, contact_name, contact_email from messages where advisor_id = $1 and kind = 'card'", [advisorId]);
  } catch {
    mailed = [];
  }
  const lines = due.map((person) => {
    const sent = [...new Set(mailed.flatMap((row) => {
      const name = String(row.contact_name || "").trim().toLowerCase();
      const email = String(row.contact_email || "").trim().toLowerCase();
      const title = String(row.title || "").trim();
      const theirs = name === person.name.trim().toLowerCase() || (email && person.email.toLowerCase() === email);
      const birthday = birthdayTitles.has(title.toLowerCase()) || /\bbirthday\b/i.test(title);
      return theirs && birthday && title ? [title] : [];
    }))];
    return sent.length ? `${person.name}: ${sent.join(", ")} sent` : `${person.name}: not sent`;
  });
  return `${label}, ${date}:\n\n${lines.join("\n")}${control}`;
}

export async function saveBirthdaySettings(
  sql: BirthdaySql,
  advisorId: number,
  input: { advisorId?: number; source?: string; sourceRef?: string; timezone?: string; feb29?: string; cardTitle?: string; enabled?: boolean },
) {
  if (input.advisorId && !sameAdvisor(input.advisorId, advisorId)) {
    return { ok: false as const, error: "That birthday setup belongs to another advisor." };
  }
  await ensureRow(sql, advisorId);
  const current = await readBirthdayDesk(sql, advisorId);
  const source = input.source === undefined ? current.source : cleanBirthdaySource(input.source);
  const sourceRef = input.sourceRef === undefined ? current.sourceRef : String(input.sourceRef || "").slice(0, 300);
  const timezone = input.timezone === undefined ? current.timezone : cleanBirthdayZone(input.timezone);
  const feb29 = input.feb29 === undefined ? current.feb29 : input.feb29 === "march1" ? "march1" : "skip";
  let cardTitle = input.cardTitle === undefined ? current.cardTitle : String(input.cardTitle || "").slice(0, 500);
  if (input.cardTitle !== undefined && String(input.cardTitle || "").trim()) {
    const saved = await matchingSavedCard(sql, advisorId, cardTitle);
    if (!saved) return { ok: false as const, error: BIRTHDAY_AUTOMATION_OFF };
    cardTitle = saved;
  }
  const changed = source !== current.source || sourceRef !== current.sourceRef || timezone !== current.timezone || feb29 !== current.feb29 || cardTitle !== current.cardTitle;
  const version = changed ? current.templateVersion + 1 : current.templateVersion;
  let enabled = current.storedEnabled && !changed;
  if (input.enabled === false) enabled = false;
  if (input.enabled === true) {
    if (!cardTitle.trim() || changed || current.confirmedVersion !== current.templateVersion || version !== current.confirmedVersion) {
      return { ok: false as const, error: BIRTHDAY_AUTOMATION_OFF };
    }
    if (source !== "desk" && source !== "dropbox") return { ok: false as const, error: BIRTHDAY_AUTOMATION_OFF };
    enabled = true;
  }
  await sql.query(
    `update birthday_settings
     set source = $2, source_ref = $3, timezone = $4, feb29 = $5, card_title = $6,
         template_version = $7, enabled = $8, updated_at = now()
     where advisor_id = $1`,
    [advisorId, source, sourceRef, timezone, feb29, cardTitle, version, enabled],
  );
  const saved = await readBirthdayDesk(sql, advisorId);
  const { ok: _savedOk, ...desk } = saved;
  return { ok: true as const, ...desk, reconfirm: changed, sent: false as const };
}

export async function confirmBirthdayCard(sql: BirthdaySql, advisorId: number, input: { advisorId?: number } = {}) {
  if (input.advisorId && !sameAdvisor(input.advisorId, advisorId)) {
    return { ok: false as const, error: "That birthday setup belongs to another advisor." };
  }
  const current = await readBirthdayDesk(sql, advisorId);
  if (!current.cardTitle.trim()) return { ok: false as const, error: "Choose the birthday card before confirming it." };
  const saved = await matchingSavedCard(sql, advisorId, current.cardTitle);
  if (!saved) return { ok: false as const, error: BIRTHDAY_AUTOMATION_OFF };
  if (current.source !== "desk" && current.source !== "dropbox") {
    return { ok: false as const, error: "Choose Unique Advisor contacts or one Dropbox file before confirming." };
  }
  await sql.query(
    "update birthday_settings set confirmed_version = template_version, card_title = $2, updated_at = now() where advisor_id = $1",
    [advisorId, saved],
  );
  const next = await readBirthdayDesk(sql, advisorId);
  const { ok: _savedOk, ...desk } = next;
  return { ok: true as const, ...desk, sent: false as const };
}

export async function pauseBirthdayCheck(sql: BirthdaySql, advisorId: number) {
  await ensureRow(sql, advisorId);
  await sql.query("update birthday_settings set enabled = false, updated_at = now() where advisor_id = $1", [advisorId]);
  const saved = await readBirthdayDesk(sql, advisorId);
  const { ok: _savedOk, ...desk } = saved;
  return { ok: true as const, ...desk, sent: false as const };
}

export function birthdayControlReport(input: { preference: boolean | null; execution?: "armed" | "not-armed" | "unknown" | null }) {
  const preference = input.preference === null
    ? "Advisor preference: unknown. The dashboard switch was not read."
    : input.preference
      ? "Advisor preference: on. This is the stored dashboard switch, not a running job."
      : "Advisor preference: off. This is the stored dashboard switch, not a running job.";
  const execution = input.execution === "armed"
    ? "Effective server-job status: armed. No job was run from this reply."
    : input.execution === "not-armed"
      ? "Effective server-job status: not armed. No job was run from this reply."
      : "Effective server-job status: unknown. No server-job status was read. The preference was not treated as execution. No job was run and the setting was not changed.";
  return `${preference}\n${execution}`;
}

export function birthdayTodayDeskReply(input: { names: string[]; daily: "on" | "off"; mailBlocked: boolean }) {
  const people = input.names.length === 0
    ? "Nobody in your contacts has a birthday today."
    : input.names.length === 1
      ? `${input.names[0]} has a birthday today.`
      : `${input.names.join(", ")} have a birthday today.`;
  const control = birthdayControlReport({ preference: input.daily === "on", execution: "unknown" });
  const mail = input.mailBlocked ? "This desk does not send mail, so no card was emailed." : "Nothing was sent from this message.";
  return `${people}\n${control}\n${mail}`;
}

export function birthdaySwitchOn(value: unknown) {
  return value === true || value === 1 || value === "1" || value === "t" || value === "true";
}

function isBirthdayCard(card: { title: string; message?: string }) {
  const title = String(card.title || "");
  const message = String(card.message || "");
  if (!message.trim()) return false;
  const otherOccasion = /\b(?:anniversary|holiday|welcome|thank(?:\s*|-)?you|thanks)\b/i.test(title);
  if (/\bbirthday\b/i.test(title)) return !otherOccasion;
  return /\bbirthday\b/i.test(message) && !otherOccasion;
}

export function birthdayCardPool<T extends { title: string; message: string; image?: string }>(cards: T[]) {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const card of cards) {
    if (!isBirthdayCard(card)) continue;
    const key = `${card.title.trim().toLowerCase()}|${String(card.image || "")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(card);
  }
  const rank = (card: T) => /birthday wishes/i.test(card.title) && !String(card.image || "").startsWith("/api/") ? 0 : 1;
  return unique.sort((left, right) => rank(left) - rank(right) || left.title.localeCompare(right.title));
}

/** A different birthday card means a different picture, not another title on the same image. */
export function differentBirthdayCard<T extends { title: string; message: string; image?: string }>(cards: T[], avoid: { title?: string; image?: string }) {
  const pool = birthdayCardPool(cards);
  const title = String(avoid.title || "").trim().toLowerCase();
  const image = String(avoid.image || "").trim();
  const different = pool.filter((card) => {
    const cardTitle = card.title.trim().toLowerCase();
    const cardImage = String(card.image || "").trim();
    if (title && cardTitle === title) return false;
    if (image && cardImage && cardImage === image) return false;
    return true;
  });
  return different.find((card) => String(card.image || "").startsWith("/api/")) || different[0] || null;
}

function cardTitle(card: { title: string }) {
  return card.title.trim().toLowerCase();
}

function cardImage(card: { image?: string }) {
  return String(card.image || "").trim().toLowerCase();
}

/** The next birthday card this person has not already been sent. The same picture is the same card. */
export function nextBirthdayCard<T extends { title: string; message: string; image?: string }>(cards: T[], usedTitles: string[]) {
  const pool = birthdayCardPool(cards);
  const used = new Set(usedTitles.map((item) => item.trim().toLowerCase()).filter(Boolean));
  const usedImages = new Set<string>();
  for (const item of used) {
    const mark = item.lastIndexOf("|");
    if (mark > 0) usedImages.add(item.slice(mark + 1));
  }
  for (const card of pool) {
    const title = cardTitle(card);
    const image = cardImage(card);
    if (used.has(title) || (image && used.has(`${title}|${image}`)) || (image && used.has(image))) {
      if (image) usedImages.add(image);
    }
  }
  const unused = pool.filter((card) => {
    const title = cardTitle(card);
    const image = cardImage(card);
    if (!title || used.has(title)) return false;
    if (image && (usedImages.has(image) || used.has(image) || used.has(`${title}|${image}`))) return false;
    return true;
  });
  return unused[0] || null;
}

export function birthdayCardFromList(cards: Array<{ title: string; message: string }>) {
  return birthdayCardPool(cards)[0] || null;
}

export async function setDailyBirthdayCards(sql: BirthdaySql, advisorId: number, enabled: boolean) {
  if (!enabled) return pauseBirthdayCheck(sql, advisorId);
  await ensureRow(sql, advisorId);
  const cards = await sql.query<{ title: string; message: string }>(
    "select title, message from saved_cards where advisor_id = $1 order by id",
    [advisorId],
  );
  const card = birthdayCardFromList(cards) || birthdayCardFromList(CARDS.map((item) => ({ title: item.title, message: item.message })));
  if (!card) return { ok: false as const, error: "There is no birthday card in the saved cards. Nothing was sent." };
  const current = await readBirthdayDesk(sql, advisorId);
  const source = current.source === "dropbox" && current.sourceRef ? "dropbox" : "desk";
  await sql.query(
    `update birthday_settings
     set source = $2, card_title = $3, enabled = true, confirmed_version = template_version, updated_at = now()
     where advisor_id = $1`,
    [advisorId, source, String(card.message).trim().slice(0, 500)],
  );
  const saved = await readBirthdayDesk(sql, advisorId);
  const { ok: _savedOk, ...desk } = saved;
  return { ok: true as const, ...desk, reconfirm: false, sent: false as const };
}

export function previewBirthdayDesk(input: {
  advisorId: number;
  settings: BirthdaySettings;
  people: BirthdayPerson[];
  now: Date;
  lastRunDate?: string;
}) {
  const plan = planBirthdayRun({
    advisorId: input.advisorId,
    settings: { ...input.settings, enabled: input.settings.enabled },
    people: input.people,
    claims: [],
    now: input.now,
    lastRunDate: input.lastRunDate || "",
  });
  const samples = input.people.slice(0, 3).map((person) => previewBirthdayCard(input.settings.cardTitle, person));
  return {
    ok: true as const,
    live: false as const,
    providerCalled: false as const,
    schedulerRan: false as const,
    plan,
    samples,
    notice: plan.notice,
  };
}