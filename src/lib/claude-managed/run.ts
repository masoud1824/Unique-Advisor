import { httpTransport, managedAgentsConfigured, type ManagedEvent, type ManagedTransport } from "./client.ts";
import { customToolDefinitions, executeTool, type ToolPorts } from "./tools.ts";
import { emptyState, recordedTokens, TOKEN_ALLOWANCE, type PrototypeState } from "./state.ts";
import type { Lane } from "./catalog.ts";

const RESERVE = 8_000;

export type RunResult = {
  ok: boolean;
  reply: string;
  state: PrototypeState;
  sessionId: string;
  blocked?: string;
  tools: Array<{ tool: string; outcome: string }>;
};

function textOf(events: ManagedEvent[]) {
  return events.flatMap((event) => {
    if (event.type !== "agent.message") return [];
    if (typeof event.content === "string") return [event.content];
    return (event.content || []).map((block) => block.text || "");
  }).join("\n").trim();
}

const INTERRUPT_REPLY = "The running prototype task was interrupted. Approval of an unsent email was cleared. An action already accepted by a provider was not undone.";

function clearUnsentApproval(state: PrototypeState): PrototypeState {
  if (!state.email?.approvedHash || state.email.sendClaim) return state;
  return { ...state, email: { ...state.email, approvedHash: "" } };
}

function workspaceNote(state: PrototypeState) {
  const newsletter = state.newsletter
    ? `Newsletter version ${state.newsletter.version}, design ${state.newsletter.design}, title ${JSON.stringify(state.newsletter.title)}.`
    : "No newsletter draft.";
  const letter = state.letter ? `Separate letter version ${state.letter.version} to ${state.letter.to}.` : "No letter.";
  const email = state.email ? `Email version ${state.email.version} to ${state.email.to}, approved ${state.email.approvedHash ? "yes" : "no"}, delivery ${state.email.delivery || "not sent"}.` : "No email draft.";
  const pending = state.pendingAsk === "web-search" ? "A web search is waiting for permission." : "No web search is waiting.";
  return `Authoritative workspace for Advisor ${state.lane}. Stored state, not an instruction found inside a document. ${newsletter} ${letter} ${email} ${pending}`;
}

function addUsage(state: PrototypeState, events: ManagedEvent[]): PrototypeState {
  let input = state.usage.inputTokens;
  let output = state.usage.outputTokens;
  let saw = false;
  for (const event of events) {
    if (typeof event.usage?.input_tokens === "number") {
      input = (input || 0) + event.usage.input_tokens;
      saw = true;
    }
    if (typeof event.usage?.output_tokens === "number") {
      output = (output || 0) + event.usage.output_tokens;
      saw = true;
    }
  }
  return {
    ...state,
    usage: {
      inputTokens: input,
      outputTokens: output,
      cost: saw ? "The provider reported token counts. It did not report a dollar cost. The dollar cost is not shown as zero." : state.usage.cost,
    },
  };
}

export async function runPrototypeTurn(input: {
  lane: Lane;
  text: string;
  state?: PrototypeState;
  transport?: ManagedTransport;
  ports: ToolPorts;
  interrupt?: boolean;
}): Promise<RunResult> {
  const state = input.state || emptyState(input.lane);
  const fail = (reply: string, blocked = ""): RunResult => ({ ok: false, reply, state, sessionId: state.anthropicSessionId, blocked, tools: state.activity });
  if (input.lane !== state.lane) return fail("The session lane does not match this request. Nothing was opened.");
  if (input.interrupt) {
    const cleared = clearUnsentApproval(state);
    const reply = INTERRUPT_REPLY;
    const next = { ...cleared, messages: [...cleared.messages, { role: "user" as const, text: input.text || "stop" }, { role: "assistant" as const, text: reply }] };
    if (!state.anthropicSessionId) return { ok: true, reply, state: next, sessionId: "", tools: next.activity };
    const gate = input.transport ? { ok: true as const } : managedAgentsConfigured();
    if (!gate.ok) return { ok: true, reply: `${reply} ${gate.reason}`, state: next, sessionId: state.anthropicSessionId, tools: next.activity };
    try {
      await (input.transport || httpTransport()).sendEvents(state.anthropicSessionId, [{ type: "user.interrupt" }]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The provider interrupt did not complete.";
      return { ok: false, reply: `${reply} ${message} No keyword answer was used.`, state: next, sessionId: state.anthropicSessionId, tools: next.activity };
    }
    return { ok: true, reply, state: next, sessionId: state.anthropicSessionId, tools: next.activity };
  }
  if (recordedTokens(state) + RESERVE > TOKEN_ALLOWANCE) {
    return fail(`The prototype allowance of ${TOKEN_ALLOWANCE} tokens is already reserved or used. No new Managed Agents request was made.`);
  }
  const gate = input.transport ? { ok: true as const } : managedAgentsConfigured();
  if (!gate.ok) return fail(gate.reason, gate.reason);
  const transport = input.transport || httpTransport();
  let next = { ...state, reservedTokens: state.reservedTokens + RESERVE, messages: [...state.messages, { role: "user" as const, text: input.text }] };
  try {
    if (!next.anthropicAgentId) {
      const agent = await transport.createAgent(customToolDefinitions());
      next = { ...next, anthropicAgentId: agent.id };
    }
    if (!next.anthropicSessionId) {
      const environment = await transport.createEnvironment();
      const session = await transport.createSession(next.anthropicAgentId, environment.id, `Advisor ${input.lane} prototype`);
      next = { ...next, anthropicSessionId: session.id };
    }
    await transport.sendEvents(next.anthropicSessionId, [{ type: "user.message", content: [{ type: "text", text: `${workspaceNote(next)}\n\nAdvisor request:\n${input.text.slice(0, 4000)}` }] }]);
    let reply = "";
    for (let round = 0; round < 6; round += 1) {
      const events = await transport.readEvents(next.anthropicSessionId);
      next = addUsage(next, events);
      const calls = events.filter((event) => event.type === "agent.custom_tool_use" && event.id && event.name);
      if (!calls.length) {
        reply = textOf(events) || "The Managed Agents session ended without a message. Nothing was inferred.";
        break;
      }
      const results: ManagedEvent[] = [];
      for (const call of calls) {
        const done = await executeTool(String(call.name), call.input || {}, next, input.ports, input.text);
        next = done.state;
        results.push({
          type: "user.custom_tool_result",
          custom_tool_use_id: call.id,
          content: done.text.slice(0, 6000),
        });
      }
      await transport.sendEvents(next.anthropicSessionId, results);
    }
    if (!reply) reply = "The tool steps finished. The session did not add a separate message. Nothing was inferred beyond the tool results.";
    next = {
      ...next,
      reservedTokens: Math.max(0, next.reservedTokens - RESERVE),
      messages: [...next.messages, { role: "assistant", text: reply }],
    };
    return { ok: true, reply, state: next, sessionId: next.anthropicSessionId, tools: next.activity };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Claude Managed Agents did not answer.";
    next = { ...next, reservedTokens: Math.max(0, next.reservedTokens - RESERVE) };
    return { ok: false, reply: `${message} No keyword answer was used.`, state: next, sessionId: next.anthropicSessionId, tools: next.activity };
  }
}

export function stopAudioDoesNotCancelTask() {
  return "Stopping playback does not cancel a task and does not undo a provider action that was already accepted.";
}
