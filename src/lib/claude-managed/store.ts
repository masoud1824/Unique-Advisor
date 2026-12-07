import { getSql } from "../db.ts";
import type { Lane } from "./catalog.ts";
import { emptyState, type PrototypeState } from "./state.ts";

async function ready() {
  const sql = await getSql();
  await sql`create table if not exists claude_prototype_sessions (
    owner_advisor_id integer not null,
    lane text not null,
    state text not null,
    primary key (owner_advisor_id, lane)
  )`;
  return sql;
}

export async function loadPrototype(ownerId: number, lane: Lane): Promise<PrototypeState> {
  const sql = await ready();
  const rows = await sql<{ state: string }>`select state from claude_prototype_sessions where owner_advisor_id = ${ownerId} and lane = ${lane}`;
  if (!rows[0]?.state) return emptyState(lane);
  try {
    const parsed = JSON.parse(rows[0].state) as PrototypeState;
    return parsed.lane === lane ? parsed : emptyState(lane);
  } catch {
    return emptyState(lane);
  }
}

export async function savePrototype(ownerId: number, state: PrototypeState) {
  const sql = await ready();
  const body = JSON.stringify(state);
  await sql`insert into claude_prototype_sessions (owner_advisor_id, lane, state)
    values (${ownerId}, ${state.lane}, ${body})
    on conflict (owner_advisor_id, lane) do update set state = ${body}`;
}
