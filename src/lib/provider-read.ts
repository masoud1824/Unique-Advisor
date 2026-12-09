import { accessToken, readZoom } from "./advisor-links.ts";
import { answerDropboxRead } from "./dropbox-read.ts";
import { connectionSetupBlocked } from "./isolated-test-desk.ts";
import { accessTokenForAdvisor, graphInbox } from "./microsoft-mail.ts";

export type ProviderReadKind = "inbox" | "dropbox" | "zoom";

/** The isolated test copy stays closed. Staging may list mail, files, and meetings. */
export function providerReadBlocked() {
  return connectionSetupBlocked();
}

const CLOSED = "This isolated test copy did not contact the provider. Nothing was sent, booked, or uploaded.";

export async function readConnectedPreview(advisorId: number, kind: ProviderReadKind, request = "") {
  if (providerReadBlocked()) return CLOSED;
  if (kind === "inbox") return readInbox(advisorId);
  if (kind === "dropbox") return readFiles(advisorId, request);
  return readMeetings(advisorId);
}

async function readInbox(advisorId: number) {
  try {
    const token = await accessTokenForAdvisor(advisorId);
    const box = await graphInbox(token);
    if (!box.ok) return `${box.error}\nNothing was sent.`;
    const lines = box.messages.map((item) => `- ${item.from}: ${item.subject}${item.preview ? ` — ${item.preview}` : ""}`);
    return `Latest inbox mail:\n${lines.join("\n") || "The inbox is empty."}\nNothing was sent.`;
  } catch (error) {
    const message = error instanceof Error ? error.message : "The mailbox could not be read.";
    return `${message}\nNothing was sent.`;
  }
}

async function readFiles(advisorId: number, request = "") {
  try {
    const token = await accessToken(advisorId, "dropbox");
    if (!token) return "Dropbox is not connected.\nNothing was uploaded.";
    return answerDropboxRead(token, request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Dropbox could not be read.";
    return `${message}\nNothing was uploaded.`;
  }
}

async function readMeetings(advisorId: number) {
  try {
    const zoom = await readZoom(advisorId);
    if (!zoom.connected) return `${zoom.error || "Zoom is not signed in."}\nNothing was booked.`;
    if (zoom.error) return `${zoom.error}\nNothing was booked.`;
    const lines = (zoom.meetings || []).map((meeting: { topic?: string; start?: string }) => `- ${meeting.topic || "Meeting"}${meeting.start ? ` — ${meeting.start}` : ""}`);
    return `Upcoming Zoom meetings:\n${lines.join("\n") || "Zoom did not return any upcoming meetings."}\nNothing was booked.`;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Zoom could not be read.";
    return `${message}\nNothing was booked.`;
  }
}
