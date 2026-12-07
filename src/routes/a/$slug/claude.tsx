import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useRef, useState } from "react";
import { speakAssistant, transcribeAssistant } from "@/lib/assistant.functions";
import { claudePrototypeEnabled } from "@/lib/claude-managed/client";

const readClaudePrototypeGate = createServerFn({ method: "GET" }).handler(async () => {
  return { enabled: claudePrototypeEnabled() };
});

export const Route = createFileRoute("/a/$slug/claude")({
  loader: () => readClaudePrototypeGate(),
  component: ClaudePrototypePage,
});

type Activity = { tool: string; outcome: string };
type Line = { role: "user" | "assistant"; text: string };
type Turn = {
  ok?: boolean;
  reply?: string;
  sessionId?: string;
  blocked?: string;
  loaded?: boolean;
  activity?: Activity[];
  messages?: Line[];
  usage?: { inputTokens: number | null; outputTokens: number | null; cost: string };
  newsletter?: { title: string; version: number; signature?: string; invitation?: string; sections: Array<{ title: string; body: string }> } | null;
  letter?: { title: string; to: string; design: string; body?: string; version?: number } | null;
  email?: { to: string; subject?: string; body?: string; version: number; threadId: string; hash?: string; approved: boolean; delivery: string } | null;
  speechCost?: string;
  allowanceNote?: string;
};

const VOICES = ["ash", "coral", "marin", "cedar"];

function ClaudePrototypePage() {
  const gate = Route.useLoaderData();
  if (!gate.enabled) {
    return (
      <main style={{ maxWidth: 640, margin: "0 auto", padding: 24 }}>
        <h1>This page is not available.</h1>
        <p>The Claude prototype is off. Nothing was requested.</p>
      </main>
    );
  }
  return <ClaudePrototypeDesk />;
}

function ClaudePrototypeDesk() {
  const { slug } = Route.useParams();
  const [code, setCode] = useState(() => (typeof sessionStorage === "undefined" ? "" : sessionStorage.getItem("ua-claude-code") || ""));
  const [lane, setLane] = useState<"A" | "B">("A");
  const [text, setText] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [phase, setPhase] = useState("Idle");
  const [error, setError] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [activity, setActivity] = useState<Activity[]>([]);
  const [usage, setUsage] = useState<Turn["usage"]>();
  const [preview, setPreview] = useState<Turn>({});
  const [voice, setVoice] = useState(() => (typeof localStorage === "undefined" ? "ash" : localStorage.getItem("ua-claude-voice") || "ash"));
  const [heard, setHeard] = useState("");
  const [notes, setNotes] = useState("");
  const audio = useRef<HTMLAudioElement | null>(null);
  const recording = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const holding = useRef(false);

  function apply(result: Turn, addUser = "") {
    setSessionId(result.sessionId || "");
    setActivity(result.activity || []);
    setUsage(result.usage);
    setPreview(result);
    setNotes([result.speechCost, result.allowanceNote, result.blocked].filter(Boolean).join(" "));
    if (result.loaded && result.messages) {
      setLines(result.messages);
      return;
    }
    setLines((current) => {
      const next = addUser ? [...current, { role: "user" as const, text: addUser }] : current;
      return [...next, { role: "assistant" as const, text: result.reply || "The prototype did not answer." }];
    });
  }

  async function send(message: string, interrupt = false) {
    const content = message.trim();
    if (!interrupt && !content) return;
    if (phase === "Speaking") audio.current?.pause();
    setPhase("Processing");
    setError("");
    setText("");
    setHeard("");
    try {
      const response = await fetch("/api/claude-agent/turn", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug, code, lane, text: content, interrupt }),
      });
      const result = await response.json() as Turn;
      apply(result, interrupt ? "" : content);
      if (!result.ok) {
        setPhase("Error");
        setError(result.reply || "The prototype did not answer.");
        return;
      }
      setPhase("Idle");
    } catch (reason) {
      setPhase("Error");
      setError(reason instanceof Error ? reason.message : "The prototype did not answer. The draft was not changed by this failure.");
    }
  }

  async function openSaved() {
    setPhase("Processing");
    setError("");
    try {
      const response = await fetch("/api/claude-agent/turn", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug, code, lane, load: true }),
      });
      const result = await response.json() as Turn;
      apply(result);
      if (!result.ok) {
        setPhase("Error");
        setError(result.reply || "Saved work did not open.");
        return;
      }
      setPhase("Idle");
    } catch {
      setPhase("Error");
      setError("Saved work did not open. Nothing was changed.");
    }
  }

  async function play(full: boolean) {
    const last = [...lines].reverse().find((line) => line.role === "assistant")?.text || "";
    if (!last) return;
    audio.current?.pause();
    const limited = last.length > 3500;
    const script = full
      ? (limited ? last.slice(0, 3500) : last)
      : `Spoken summary, not the full reply. ${last.split(/\n\n/)[0]?.slice(0, 500) || last.slice(0, 500)}`;
    if (full && limited) setError("Playback covers the first 3500 characters. The written reply above is complete.");
    setPhase("Speaking");
    const spoken = await speakAssistant({ data: { slug, code, text: script, voice } }).catch(() => ({ ok: false as const, error: "Playback failed. The draft was not changed." }));
    if (!spoken.ok || !("audio" in spoken) || !spoken.audio) {
      setPhase("Error");
      setError("error" in spoken ? spoken.error || "Playback failed. The draft was not changed." : "Playback failed. The draft was not changed.");
      return;
    }
    const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(spoken.audio), (char) => char.charCodeAt(0))], { type: "audio/mpeg" }));
    const element = new Audio(url);
    audio.current = element;
    element.onended = () => setPhase("Idle");
    element.onerror = () => { setPhase("Error"); setError("Playback failed. The draft was not changed."); };
    await element.play().catch(() => { setPhase("Error"); setError("The browser blocked playback. Press Play full reply. The draft was not changed."); });
  }

  async function finishRecording(submit: boolean) {
    holding.current = false;
    const recorder = recording.current;
    if (!recorder || recorder.state !== "recording") return;
    const blob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        recorder.stream.getTracks().forEach((track) => track.stop());
        resolve(new Blob(chunks.current, { type: recorder.mimeType || "audio/webm" }));
      };
      recorder.stop();
    });
    recording.current = null;
    if (blob.size < 200) {
      setPhase("Error");
      setError("No speech was captured. Nothing was submitted.");
      return;
    }
    setPhase("Processing");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    bytes.forEach((value) => { binary += String.fromCharCode(value); });
    const result = await transcribeAssistant({ data: { slug, code, audio: btoa(binary), mime: blob.type, language: "en" } }).catch(() => ({ ok: false as const, error: "Transcription failed. Nothing was submitted." }));
    if (!result.ok || !("text" in result) || !result.text) {
      setPhase("Error");
      setError("error" in result ? result.error || "Transcription failed. Nothing was submitted." : "Transcription failed. Nothing was submitted.");
      return;
    }
    const recognized = String(result.text);
    setHeard(submit ? "Push to talk recognized this. Correct it, then press Send. It was not sent yet." : "Microphone test. This was not sent.");
    setText(recognized);
    setPhase("Idle");
  }

  async function beginRecording() {
    if (recording.current || holding.current) return;
    holding.current = true;
    if (audio.current) audio.current.pause();
    setError("");
    setHeard("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!holding.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const recorder = new MediaRecorder(stream);
      chunks.current = [];
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.current.push(event.data); };
      recording.current = recorder;
      recorder.start();
      setPhase("Listening");
    } catch {
      holding.current = false;
      setPhase("Error");
      setError("The microphone was denied. Nothing was submitted.");
    }
  }

  return (
    <main style={{ maxWidth: 920, margin: "0 auto", minHeight: "100vh", display: "flex", flexDirection: "column", background: "#f7f4ee", color: "#1d1b16" }}>
      <header style={{ padding: "12px 16px 0" }}>
        <p style={{ margin: 0 }}>Claude Managed Agents prototype. The existing assistant is unchanged. Fictional lanes only.</p>
        <h1 style={{ margin: "4px 0 8px", fontSize: 28 }}>Advisor {lane}</h1>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "end" }}>
          <label>Access code <input aria-label="Access code" value={code} onChange={(event) => { setCode(event.target.value); sessionStorage.setItem("ua-claude-code", event.target.value); }} style={{ display: "block", minHeight: 44, minWidth: 160 }} /></label>
          <label>Lane <select aria-label="Advisor lane" value={lane} onChange={(event) => { setLane(event.target.value === "B" ? "B" : "A"); setLines([]); setPreview({}); setHeard(""); }} style={{ display: "block", minHeight: 44 }}><option>A</option><option>B</option></select></label>
          <label>Voice <select aria-label="Voice" value={voice} onChange={(event) => { setVoice(event.target.value); localStorage.setItem("ua-claude-voice", event.target.value); }} style={{ display: "block", minHeight: 44 }}>{VOICES.map((item) => <option key={item}>{item}</option>)}</select></label>
          <button type="button" onClick={() => void openSaved()} style={{ minHeight: 44 }}>Open saved work</button>
        </div>
        <p style={{ margin: "8px 0" }}>ash is the neutral North American English choice. Hold a microphone button, release, correct the text, then press Send. Playback does not start by itself.</p>
      </header>
      <section aria-label="Conversation" style={{ flex: 1, overflow: "auto", margin: 16, padding: 12, background: "#fff", border: "1px solid #d9d2c5" }}>
        {lines.map((line, index) => <p key={index}><strong>{line.role === "user" ? "You" : "Claude"}:</strong> {line.text}</p>)}
        {preview.newsletter && (
          <article>
            <h2>Newsletter draft, version {preview.newsletter.version}. Not sent.</h2>
            <p><strong>{preview.newsletter.title}</strong></p>
            {preview.newsletter.sections?.map((section, index) => <p key={index}><strong>Section {index + 1}. {section.title}</strong> {section.body}</p>)}
            {preview.newsletter.signature && <p>Signed {preview.newsletter.signature}</p>}
            {preview.newsletter.invitation && <p>Invitation: {preview.newsletter.invitation}</p>}
          </article>
        )}
        {preview.letter && (
          <article>
            <h2>Separate letter to {preview.letter.to} on {preview.letter.design}. The newsletter was not replaced.</h2>
            <p>{preview.letter.body}</p>
          </article>
        )}
        {preview.email && (
          <article>
            <h2>Email version {preview.email.version}. Approved: {preview.email.approved ? "yes" : "no"}. Delivery: {preview.email.delivery || "not sent"}.</h2>
            <p>To {preview.email.to}. Thread {preview.email.threadId}. Subject {preview.email.subject}</p>
            <p>{preview.email.body}</p>
            <p>Hash {preview.email.hash}</p>
          </article>
        )}
        <aside aria-label="Development activity">
          <p>State: {phase}. Session: {sessionId || "none yet"}</p>
          <p>Tokens in {usage?.inputTokens ?? "not reported"} / out {usage?.outputTokens ?? "not reported"}. {usage?.cost || "No model cost has been reported. This is not zero."}</p>
          <p>{notes}</p>
          <ul>{activity.map((item, index) => <li key={index}>{item.tool}: {item.outcome}</li>)}</ul>
        </aside>
      </section>
      <form onSubmit={(event) => { event.preventDefault(); void send(text); }} style={{ position: "sticky", bottom: 0, background: "#fff", borderTop: "1px solid #d9d2c5", padding: 12 }}>
        <label htmlFor="claude-command">Command</label>
        <textarea id="claude-command" aria-label="Command" value={text} onChange={(event) => setText(event.target.value)} style={{ width: "100%", minHeight: 72, font: "inherit" }} />
        {heard && <p>{heard}</p>}
        {error && <p role="status">{error}</p>}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button type="submit" style={{ minHeight: 44 }}>Send</button>
          <button type="button" style={{ minHeight: 44 }} onPointerDown={() => void beginRecording()} onPointerUp={() => void finishRecording(false)} onPointerCancel={() => void finishRecording(false)}>Hold to test microphone</button>
          <button type="button" style={{ minHeight: 44 }} onPointerDown={() => void beginRecording()} onPointerUp={() => void finishRecording(true)} onPointerCancel={() => void finishRecording(true)}>Push to talk</button>
          <button type="button" style={{ minHeight: 44 }} onClick={() => { audio.current?.pause(); if (phase === "Speaking") setPhase("Idle"); }}>Stop playback</button>
          <button type="button" style={{ minHeight: 44 }} onClick={() => void send("stop", true)}>Stop task</button>
          <button type="button" style={{ minHeight: 44 }} onClick={() => void play(false)}>Replay summary</button>
          <button type="button" style={{ minHeight: 44 }} onClick={() => void play(true)}>Play full reply</button>
          {preview.email?.hash && <button type="button" style={{ minHeight: 44 }} onClick={() => void send(`Approve email version ${preview.email?.version} hash ${preview.email?.hash}. Do not send yet.`)}>Approve this email</button>}
          {preview.email?.approved && <button type="button" style={{ minHeight: 44 }} onClick={() => void send(`Send the approved email version ${preview.email?.version} hash ${preview.email?.hash} to ${preview.email?.to}.`)}>Send approved email</button>}
        </div>
      </form>
    </main>
  );
}
