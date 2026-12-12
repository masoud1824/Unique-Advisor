import { getSql } from "../db.ts";
import type { MeetingClaim, MeetingDesk, MeetingPayload, MeetingReceipts, MeetingStatus, StoredMeeting } from "./meeting-approval.ts";

const KIND = "meeting-approval";

type Row = { id: number; advisor_id: number; status: string; payload: string };

function stored(row: Row): StoredMeeting | null {
  try {
    const parsed = JSON.parse(String(row.payload || "{}")) as MeetingPayload & { version?: number; receipts?: MeetingReceipts };
    const version = Number(parsed.version);
    if (!parsed.title || !parsed.recipient || !parsed.startLocal || !Number.isInteger(version)) return null;
    return {
      id: Number(row.id),
      advisorId: Number(row.advisor_id),
      version,
      status: String(row.status || "pending") as MeetingStatus,
      payload: {
        title: parsed.title,
        startLocal: parsed.startLocal,
        endLocal: parsed.endLocal,
        timeZone: parsed.timeZone,
        recipient: parsed.recipient,
        minutes: Number(parsed.minutes) || 0,
        kind: "zoom",
      },
      receipts: parsed.receipts || {},
    };
  } catch {
    return null;
  }
}

function pack(version: number, payload: MeetingPayload, receipts: MeetingReceipts = {}) {
  return JSON.stringify({ version, ...payload, receipts });
}

function summary(version: number, payload: MeetingPayload) {
  return `v${version} · ${payload.title} · ${payload.recipient} · ${payload.startLocal} ${payload.timeZone}`.slice(0, 180);
}

/** Pending Zoom meeting for one advisor. Every statement is bound to that advisor id. */
export function sqlMeetingDesk(
  advisorId: number,
  providers: Pick<MeetingDesk, "capabilities" | "createZoom" | "createOutlook">,
): MeetingDesk {
  return {
    advisorId,
    async save(payload) {
      const sql = await getSql();
      const existing = await sql<Row>`select id, advisor_id, status, payload from assistant_actions where advisor_id = ${advisorId} and kind = ${KIND} and status = 'pending' order by id desc limit 1`;
      const pending = existing[0] ? stored(existing[0]) : null;
      if (pending && pending.payload.title.toLowerCase() === payload.title.toLowerCase() && pending.payload.startLocal === payload.startLocal && pending.payload.endLocal === payload.endLocal && pending.payload.recipient.toLowerCase() === payload.recipient.toLowerCase() && pending.payload.timeZone === payload.timeZone) {
        return pending;
      }
      const prior = await sql<Row>`select id, advisor_id, status, payload from assistant_actions where advisor_id = ${advisorId} and kind = ${KIND} order by id desc limit 1`;
      const previous = prior[0] ? stored(prior[0]) : null;
      const version = (previous?.version || 0) + 1;
      await sql`update assistant_actions set status = 'withdrawn' where advisor_id = ${advisorId} and kind = ${KIND} and status = 'pending'`;
      const inserted = await sql<Row>`insert into assistant_actions (advisor_id, kind, summary, payload, status) values (${advisorId}, ${KIND}, ${summary(version, payload)}, ${pack(version, payload)}, 'pending') returning id, advisor_id, status, payload`;
      const saved = inserted[0] ? stored(inserted[0]) : null;
      if (!saved || saved.advisorId !== advisorId) throw new Error("The pending meeting could not be saved for this advisor.");
      return saved;
    },
    async latest() {
      const sql = await getSql();
      const rows = await sql<Row>`select id, advisor_id, status, payload from assistant_actions where advisor_id = ${advisorId} and kind = ${KIND} order by id desc limit 1`;
      const row = rows[0] ? stored(rows[0]) : null;
      return row && row.advisorId === advisorId ? row : null;
    },
    async withdraw() {
      const sql = await getSql();
      const rows = await sql<{ id: number }>`update assistant_actions set status = 'withdrawn' where advisor_id = ${advisorId} and kind = ${KIND} and status = 'pending' returning id`;
      return rows.length;
    },
    async claim(id, version) {
      const sql = await getSql();
      const claimed = await sql<Row>`update assistant_actions set status = 'running' where id = ${id} and advisor_id = ${advisorId} and kind = ${KIND} and status = 'pending' and payload like ${`%"version":${Number(version)},%`} returning id, advisor_id, status, payload`;
      const row = claimed[0] ? stored(claimed[0]) : null;
      if (row && row.version === version) return { ok: true, row } satisfies MeetingClaim;
      const currentRows = await sql<Row>`select id, advisor_id, status, payload from assistant_actions where id = ${id} and advisor_id = ${advisorId} and kind = ${KIND} limit 1`;
      const current = currentRows[0] ? stored(currentRows[0]) : null;
      if (!current) return { ok: false, reason: "missing" };
      if (current.status === "running") return { ok: false, reason: "busy", row: current };
      if (current.version !== version) return { ok: false, reason: "stale", row: current };
      if (current.status === "done" || current.status === "partial" || current.status === "uncertain" || current.status === "failed") {
        return { ok: false, reason: "done", row: current };
      }
      return { ok: false, reason: "missing", row: current };
    },
    async saveReceipts(id, status, receipts) {
      const sql = await getSql();
      const rows = await sql<Row>`select id, advisor_id, status, payload from assistant_actions where id = ${id} and advisor_id = ${advisorId} and kind = ${KIND} limit 1`;
      const current = rows[0] ? stored(rows[0]) : null;
      if (!current) throw new Error("That meeting is not saved for this advisor.");
      const next = pack(current.version, current.payload, { ...current.receipts, ...receipts });
      const saved = await sql<Row>`update assistant_actions set status = ${status}, payload = ${next}, summary = ${summary(current.version, current.payload)} where id = ${id} and advisor_id = ${advisorId} and kind = ${KIND} and status = 'running' returning id, advisor_id, status, payload`;
      const row = saved[0] ? stored(saved[0]) : null;
      if (!row) throw new Error("That meeting receipt could not be saved for this advisor.");
      return row;
    },
    async release(id) {
      const sql = await getSql();
      await sql`update assistant_actions set status = 'pending' where id = ${id} and advisor_id = ${advisorId} and kind = ${KIND} and status = 'running' and payload not like '%"zoomId":"%'`;
    },
    capabilities: providers.capabilities,
    createZoom: providers.createZoom,
    createOutlook: providers.createOutlook,
  };
}
