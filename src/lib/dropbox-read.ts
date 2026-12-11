import { inflateRawSync } from "node:zlib";
import { deskTraceLine } from "./desk-trace.ts";
import { isPilot, pilotDropboxAllowed } from "./pilot-env.ts";
import { textOutsideNegation } from "./workspace-policy.ts";

const ACCOUNT_URL = "https://api.dropboxapi.com/2/users/get_current_account";
const LIST_URL = "https://api.dropboxapi.com/2/files/list_folder";
const CONTINUE_URL = "https://api.dropboxapi.com/2/files/list_folder/continue";
const META_URL = "https://api.dropboxapi.com/2/files/get_metadata";
const SEARCH_URL = "https://api.dropboxapi.com/2/files/search_v2";
const DOWNLOAD_URL = "https://content.dropboxapi.com/2/files/download";

export type DropboxEntry = { tag: "file" | "folder" | "other"; name: string; path: string };

type AccountRoots = { root: string; home: string };

function pilotFolder() {
  const prefix = (String(process.env.UA_PILOT_DROPBOX_PREFIX || "/Pilot Tests").trim() || "/Pilot Tests").replace(/\/$/, "");
  return prefix.startsWith("/") ? prefix : `/${prefix}`;
}

export function dropboxReadPath() {
  return isPilot() ? pilotFolder() : "";
}

function pathRootHeader(root: string) {
  return root ? { "Dropbox-API-Path-Root": JSON.stringify({ ".tag": "root", root }) } : {};
}

const FILE_EXT = "(?:docx|pdf|txt|csv)";
const LEAD_WORD = "please|read|open|show|get|download|display|quote|look|only|inside|within|for|the|file|document|contents|of|in|from|dropbox|and|it|a|an|folder|named|called|find|search";

export type DropboxArgs = { folder: string; file: string; path: string };

function leadPattern() {
  return new RegExp(`^(?:${LEAD_WORD})\\s+`, "i");
}

function stripLead(raw: string) {
  let name = raw.trim().replace(/^[`"'\s]+|[`"'\s.,);:]+$/g, "");
  const lead = leadPattern();
  while (lead.test(name)) name = name.replace(lead, "").trim();
  return name;
}

function isPlainFile(name: string) {
  return new RegExp(`^[A-Za-z0-9][^/]{0,120}\\.${FILE_EXT}$`, "i").test(name);
}

function folderBase(folder: string) {
  return folder.split("/").filter(Boolean).pop()?.toLowerCase() || "";
}

function relevantBase(folder: string) {
  return folderBase(folder) || (isPilot() ? folderBase(pilotFolder()) : "");
}

function instructionOnly(value: string) {
  const words = value.replace(/[.,);:]+$/g, "").replace(/\s+folder$/i, "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const word = new RegExp(`^(?:${LEAD_WORD})$`, "i");
  return words.every((item) => word.test(item));
}

function contaminatedFile(file: string, folder: string) {
  if (/\b(?:only|inside|look|within)\b/i.test(file)) return true;
  const glue = file.match(new RegExp(`^(.*?)\\s+\\bfor\\b\\s+(.+\\.${FILE_EXT})$`, "i"));
  if (!glue) return false;
  const left = glue[1].replace(/\s+folder$/i, "").trim();
  const base = relevantBase(folder);
  return !left || instructionOnly(left) || (Boolean(base) && left.toLowerCase() === base);
}

function cleanFileName(raw: string, folder = "") {
  let name = stripLead(raw.replace(/[.,);:]+$/g, ""));
  for (let guard = 0; name && guard < 6; guard += 1) {
    const glue = name.match(new RegExp(`^(.*?)\\s+\\bfor\\b\\s+(.+\\.${FILE_EXT})$`, "i"));
    if (glue && contaminatedFile(name, folder)) {
      const next = stripLead(glue[2]);
      if (!next || next === name) break;
      name = next;
      continue;
    }
    const comma = name.match(new RegExp(`^(.+),\\s*([A-Za-z0-9][^,]+\\.${FILE_EXT})$`, "i"));
    if (comma) {
      const next = stripLead(comma[2]);
      if (next && next !== name && isPlainFile(next)) {
        name = next;
        continue;
      }
    }
    const sentence = name.match(/^(.*[.?!])\s+([A-Za-z0-9].+)$/);
    if (sentence) {
      const next = stripLead(sentence[2]);
      if (next && next !== name && isPlainFile(next)) {
        name = next;
        continue;
      }
    }
    const peeled = stripLead(name);
    if (peeled !== name) {
      name = peeled;
      continue;
    }
    break;
  }
  if (!isPlainFile(name)) return "";
  if (/\b(?:only|inside|look|within)\b/i.test(name)) return "";
  const base = relevantBase(folder);
  if (base && name.toLowerCase() === base) return "";
  return name;
}

function normalizeFolder(raw: string) {
  let folder = raw.trim().replace(/^[`"']+|[`"']+$/g, "").trim();
  folder = folder.replace(/\s+folder$/i, "").trim().replace(/[.,);:]+$/g, "");
  if (!folder || /^(?:the|that|this|a|an|same|requested|dropbox)$/i.test(folder)) return "";
  if (!folder.startsWith("/")) folder = `/${folder}`;
  folder = folder.replace(/\/{2,}/g, "/").replace(/\/$/, "");
  return folder === "/" ? "" : folder;
}

function usable(row: DropboxArgs | null): DropboxArgs | null {
  if (!row?.path?.startsWith("/")) return null;
  return row;
}

function joinDropbox(folder: string, file: string): DropboxArgs {
  let dir = normalizeFolder(folder);
  let name = file.trim().replace(/^[`"']+|[`"']+$/g, "");
  if (name.startsWith("/")) {
    const slash = name.lastIndexOf("/");
    return slash > 0 ? splitSuppliedPath(name.slice(0, slash), name.slice(slash + 1)) : { folder: "", file: name, path: name };
  }
  if (!dir && name && isPilot()) dir = pilotFolder();
  const cleaned = name ? cleanFileName(name, dir) : "";
  if (cleaned) name = cleaned;
  else if (name) name = "";
  const base = folderBase(dir);
  if (base && name.toLowerCase().startsWith(`${base.toLowerCase()}/`)) name = name.slice(base.length + 1);
  if (dir && name) return { folder: dir, file: name, path: `${dir}/${name}` };
  if (dir) return { folder: dir, file: "", path: dir };
  return { folder: "", file: "", path: "" };
}

function splitSuppliedPath(folder: string, file: string): DropboxArgs {
  const dir = normalizeFolder(folder);
  const name = file.trim().replace(/[.,);]+$/g, "");
  const cleaned = cleanFileName(name, dir);
  if (cleaned && cleaned !== name && contaminatedFile(name, dir)) return joinDropbox(dir, cleaned);
  if (!dir) return { folder: "", file: name, path: name };
  return { folder: dir, file: name, path: `${dir}/${name}` };
}

function exactFilePaths(text: string) {
  const found: DropboxArgs[] = [];
  const re = /(?:^|[\s`"'(])(\/(?:[^/\n`"']+\/)+)([^/\n`"']+\.(?:docx|pdf|txt|csv))/gi;
  for (const match of text.matchAll(re)) {
    const row = splitSuppliedPath(match[1].replace(/\/$/, ""), match[2].replace(/[.,);]+$/g, ""));
    if (row.path.startsWith("/") && !found.some((item) => item.path === row.path)) found.push(row);
  }
  return found;
}

function quotedParts(text: string) {
  const spans: string[] = [];
  for (const match of text.matchAll(/[`"]([^`"\n]{1,180})[`"]/g)) spans.push(match[1].trim());
  for (const match of text.matchAll(/'([^'\n]{1,180})'/g)) {
    const span = match[1].trim();
    if (span.startsWith("/") || new RegExp(`\\.${FILE_EXT}$`, "i").test(span)) spans.push(span);
  }
  let folder = "";
  let file = "";
  for (const span of spans) {
    if (span.includes("/") && new RegExp(`\\.${FILE_EXT}$`, "i").test(span)) {
      const slash = span.lastIndexOf("/");
      return { folder: "", file: "", exact: splitSuppliedPath(span.slice(0, slash), span.slice(slash + 1)) };
    }
  }
  for (const span of spans) {
    if (new RegExp(`\\.${FILE_EXT}$`, "i").test(span) && !span.includes("/")) {
      if (!file) file = span;
      continue;
    }
    if (!folder && (span.startsWith("/") || /^[A-Za-z0-9][^`"'\n]{0,80}$/.test(span)) && !/\b(?:for|only|inside|look|within)\b/i.test(span)) folder = span;
  }
  return { folder, file, exact: null as DropboxArgs | null };
}

function folderFromProse(text: string) {
  const pathLike = /(?:^|\s)(\/[A-Za-z0-9][^/\n`"']{0,100}?)(?=\s+(?:for|only|inside|within|and|to)\b|\s+folder\b|[,.)\n]|$)/gi;
  const found = pathLike.exec(text);
  if (found) return normalizeFolder(found[1]);
  const named = text.match(/\b(?:inside|in|within|under|from)\s+(?:the\s+)?([A-Za-z0-9][^/\n`"']{0,80}?)\s+folder\b/i)
    || text.match(/\bthe\s+([A-Za-z0-9][^/\n`"']{0,80}?)\s+folder\b/i);
  return named ? normalizeFolder(named[1]) : "";
}

function fileFromProse(text: string, folder: string) {
  const re = /[A-Za-z0-9][^/\n`"']{0,160}\.(?:docx|pdf|txt|csv)/gi;
  for (const match of text.matchAll(re)) {
    const name = cleanFileName(match[0], folder);
    if (name) return name;
  }
  return "";
}

/** Folder and filename parsed separately. The path is those two pieces joined once. */
export function parseDropboxLocation(text: string): DropboxArgs | null {
  const source = String(text || "");
  if (!source.trim()) return null;
  const exact = exactFilePaths(source);
  if (exact[0]) return usable(exact[0]);
  const quoted = quotedParts(source);
  if (quoted.exact) return usable(quoted.exact);
  const folder = quoted.folder || folderFromProse(source);
  const file = quoted.file || fileFromProse(source, folder);
  if (!folder && !file) return null;
  return usable(joinDropbox(folder, file));
}

export function requestedDropboxPaths(text: string) {
  const exact = exactFilePaths(String(text || "")).slice(0, 3).map((item) => item.path);
  if (exact.length) return exact;
  const one = parseDropboxLocation(text);
  return one?.file && one.path ? [one.path] : [];
}

function folderFallback(text: string): DropboxArgs | null {
  const prefix = pilotFolder();
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`(?:^|\\s|\\n|\`)${escaped}(?=$|[\\s.,);\`\\n])`, "i").test(`\n${String(text || "")}`)) {
    return { folder: prefix, file: "", path: prefix };
  }
  if (isPilot() && /\bdropbox\b/i.test(text) && /\b(?:files?|folders?|list|show|open|read|what|inside|contents)\b/i.test(text)) {
    return { folder: prefix, file: "", path: prefix };
  }
  return null;
}

function locationFromText(text: string): DropboxArgs | null {
  return parseDropboxLocation(text) || folderFallback(text);
}

/** A file path, or the pilot folder when that is what was asked for. Not one filename. */
export function requestedDropboxTargets(text: string) {
  const files = requestedDropboxPaths(text);
  if (files.length) return files;
  const folder = locationFromText(text);
  return folder?.path ? [folder.path] : [];
}

/** Latest authorized path. A newsletter request is not a Dropbox read, even if an older turn named a file. A negated mention is not a request. */
export function dropboxReadLocation(text: string, history: Array<{ role?: string; content?: string }> = []): DropboxArgs | null {
  const allowed = textOutsideNegation(text);
  if (/\b(?:upload|save|delete|move|rename)\b/i.test(allowed) && !/\b(?:read|open|show|download)\b/i.test(allowed)) return null;
  if (/\b(?:newsletters?|e-?letters?|greeting cards?|campaigns?)\b/i.test(allowed) && !/\bdropbox\b/i.test(allowed)) return null;
  const direct = locationFromText(allowed);
  if (direct?.path) return direct;
  if (!/\b(?:dropbox|that file|the file|the folder|try again|read it|open it|same file)\b/i.test(allowed)) return null;
  for (const turn of [...history].reverse()) {
    const found = locationFromText(String(turn.content || ""));
    if (found?.path) return found;
  }
  if (isPilot() && /\bdropbox\b/i.test(allowed)) return { folder: pilotFolder(), file: "", path: pilotFolder() };
  return null;
}

export function dropboxReadTarget(text: string, history: Array<{ role?: string; content?: string }> = []) {
  return dropboxReadLocation(text, history)?.path || "";
}

export function isDropboxFilePath(path: string) {
  return /\.(?:docx|pdf|txt|csv)$/i.test(path);
}

/** User text wins when it names a file. Otherwise folder and file are joined once; a stuffed path is not kept. */
export function resolveDropboxToolArgs(args: { folder?: string; file?: string; path?: string }, userText = ""): DropboxArgs | null {
  const fromUser = parseDropboxLocation(userText);
  if (fromUser?.file) return fromUser;
  const folderArg = String(args.folder || "").trim();
  const fileArg = String(args.file || "").trim();
  const pathArg = String(args.path || "").trim();
  if (fromUser?.folder && !fromUser.file) {
    const modelFile = fileArg || (isDropboxFilePath(pathArg) ? pathArg.slice(pathArg.lastIndexOf("/") + 1) : "");
    if (modelFile) return usable(joinDropbox(fromUser.folder, modelFile));
    return fromUser;
  }
  if (folderArg && fileArg) return usable(joinDropbox(folderArg, fileArg));
  if (pathArg.startsWith("/")) {
    if (isDropboxFilePath(pathArg)) {
      const slash = pathArg.lastIndexOf("/");
      return usable(splitSuppliedPath(pathArg.slice(0, slash), pathArg.slice(slash + 1)));
    }
    return usable(joinDropbox(pathArg, ""));
  }
  if (folderArg) return usable(joinDropbox(folderArg, ""));
  if (fileArg) return usable(joinDropbox("", fileArg));
  return fromUser?.path ? fromUser : null;
}

export function dropboxToolRequest(path: string, userText = "") {
  const clean = String(path || "").trim();
  return clean.startsWith("/") ? `path:${clean}\n${userText || ""}` : String(userText || "");
}

/** File bytes are a separate action from a folder listing. A prohibition or a names-only request blocks the download. */
export function dropboxContentsAllowed(request: string) {
  const text = String(request || "");
  if (/\b(?:do not|don't|never|without)\b[^.]{0,180}\b(?:open|download|contents?)\b/i.test(text)) return false;
  if (/\b(?:filenames?|names only)\b/i.test(text) && /\b(?:list|show|inside|folder)\b/i.test(text)) return false;
  return true;
}

const RETRIEVAL_WORD = /^(?:please|read|open|show|get|download|display|look|only|inside|within|for|the|file|files|document|documents|contents|content|of|in|from|dropbox|and|it|its|a|an|folder|folders|named|called|find|search|try|again|this|that|same|list|filename|filenames|name|names|directly|not|do|recurse|into|subfolders|subfolder|other|change|anything|or|text|me|just|also|to|with|my|your|our|on|at|by|is|are|be|been|there|any|what|which)$/i;

/** Words left after the path and the retrieval instruction are removed. */
function retrievalRemainder(text: string) {
  const located = parseDropboxLocation(text);
  let rest = ` ${text} `;
  const pieces = [located?.path, located?.file, located?.folder, located?.folder?.split("/").filter(Boolean).pop() || ""].filter((piece): piece is string => Boolean(piece) && piece.length > 1);
  for (const piece of pieces) rest = rest.replace(new RegExp(piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ");
  rest = rest.replace(/[`"'][^`"']*[`"']/g, " ").replace(/\/[A-Za-z0-9][^\s`"']*/g, " ");
  return rest.replace(/[^\p{L}\p{N}]+/gu, " ").split(/\s+/).filter((word) => word && !RETRIEVAL_WORD.test(word));
}

/** A pure verbatim read or folder list is complete. Any remaining question goes to the model with this file as evidence. */
export function dropboxReadCompletesRequest(text: string) {
  return retrievalRemainder(textOutsideNegation(text)).length === 0;
}

/** A model-chosen file read ends the turn unless the user also asked a question. */
export function dropboxFetchEndsTurn(text: string) {
  const outside = textOutsideNegation(text);
  if (/\?/.test(outside) && !/\b(?:what|which)\b[^?]{0,60}\b(?:files?|filenames?|folders?|documents?)\b/i.test(outside)) return false;
  if (/\b(?:and|then)\b[^.]{0,120}\b(?:what|which|who|why|how|tell me|explain|answer|calculate|summarize|say|whether)\b/i.test(outside)) return false;
  return true;
}

/** True only when the opened file returned readable text. An error stays an error. */
export function openedFileReady(reply: string) {
  const body = String(reply || "");
  const extracted = (body.split("[[ua-details]]")[0] || "").trim();
  if (!extracted) return false;
  if (/no readable text|did not return this file|too large to read|was not opened or downloaded|no folder or file path was given|nothing was saved/i.test(extracted)) return false;
  if (/Download:\s*200\b/.test(body)) return true;
  if (/\b(?:Download|Metadata|Lookup):\s/i.test(body)) return false;
  return true;
}

export function explicitDropboxPath(request: string) {
  const match = String(request || "").match(/^path:(\/[^\n]{0,300})/);
  return match ? match[1].trim().replace(/[.,);]+$/g, "") : "";
}

function servingCommit() {
  return String(process.env.VERCEL_GIT_COMMIT_SHA || "local").slice(0, 12);
}

async function dropboxCall(fetchImpl: typeof fetch, token: string, root: string, url: string, body: unknown) {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...pathRootHeader(root),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, text: text.replace(/[A-Za-z0-9_\-]{24,}/g, "[redacted]").slice(0, 180) };
}

/** Read one named file. A folder sample that omits it is not the result. */
export async function readExactDropboxFile(token: string, path: string, fetchImpl: typeof fetch = fetch) {
  const account = await accountRoots(token, fetchImpl);
  const modes = [""];
  if (account.root) modes.push(account.root);
  let metadata = 0;
  let download = 0;
  let namespace = "default";
  let detail = "";
  for (const root of modes) {
    namespace = root ? "root" : "default";
    const meta = await dropboxCall(fetchImpl, token, root, META_URL, { path });
    metadata = meta.status;
    detail = meta.status === 200 ? "" : meta.text;
    if (meta.status !== 200) continue;
    const response = await fetchImpl(DOWNLOAD_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Dropbox-API-Arg": JSON.stringify({ path }),
        ...pathRootHeader(root),
      },
    });
    download = response.status;
    if (!response.ok) {
      detail = (await response.text()).replace(/[A-Za-z0-9_\-]{24,}/g, "[redacted]").slice(0, 180);
      continue;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > 1_500_000) {
      traceRead({ path, namespace, metadata, download, readable: false });
      return { ok: false as const, note: "The file is too large to read.", trace: fileTrace({ path, namespace, metadata, download }) };
    }
    const text = path.toLowerCase().endsWith(".docx") ? docxPlainText(bytes) : bytes.includes(0) ? "" : Buffer.from(bytes).toString("utf8");
    if (!text) {
      traceRead({ path, namespace, metadata, download, readable: false });
      return { ok: false as const, note: "Dropbox returned the file, but it had no readable text.", trace: fileTrace({ path, namespace, metadata, download }) };
    }
    traceRead({ path, namespace, metadata, download, readable: true });
    return { ok: true as const, text, trace: fileTrace({ path, namespace, metadata, download }) };
  }
  const same = !account.root || account.root === account.home;
  traceRead({ path, namespace: same ? "default" : "default, then root", metadata, download, readable: false });
  return {
    ok: false as const,
    note: "Dropbox did not return this file. This was a direct file lookup, not a folder list.",
    trace: fileTrace({
      path,
      namespace: same ? "default" : "default, then root",
      metadata,
      download,
      detail,
    }),
  };
}

function traceRead(input: { path: string; namespace: string; metadata: number; download: number; readable: boolean }) {
  console.info(`[dropbox-read] ${deskTraceLine()} path=${input.path} namespace=${input.namespace} metadata=${input.metadata || "not-called"} download=${input.download || "not-called"} readable=${input.readable ? "yes" : "no"}`);
}

function fileTrace(input: { path: string; namespace: string; metadata: number; download: number; detail?: string }) {
  const lines = [
    `Path: ${input.path}`,
    "Lookup: direct file",
    `Namespace: ${input.namespace}`,
    `Metadata: ${input.metadata || "not-called"}`,
    `Download: ${input.download || "not-called"}`,
  ];
  if (input.detail) lines.push(`Detail: ${input.detail}`);
  return lines.join("\n");
}

const DESK_DETAILS_START = "[[ua-details]]";
const DESK_DETAILS_END = "[[/ua-details]]";

function formatDeskDetails(main: string, details: string) {
  const body = String(main || "").trim();
  const extra = String(details || "").trim();
  if (!extra) return body;
  return `${body}\n\n${DESK_DETAILS_START}\n${extra}\n${DESK_DETAILS_END}`;
}

export async function answerDropboxRead(token: string, request: string, fetchImpl: typeof fetch = fetch) {
  const details = ["Dropbox read", `Commit: ${servingCommit()}`, "Connected: yes"];
  const main: string[] = [];
  const given = explicitDropboxPath(request);
  const targets = given ? [given] : requestedDropboxTargets(request);
  const allowContents = dropboxContentsAllowed(request);
  if (!targets.length) {
    return formatDeskDetails("No folder or file path was given. The account root was not listed.", details.join("\n"));
  }
  for (const path of targets) {
    if (isPilot()) {
      const allowed = pilotDropboxAllowed(path);
      if (!allowed.ok) {
        details.push(`Path: ${path}`);
        main.push(allowed.error);
        continue;
      }
    }
    if (isDropboxFilePath(path)) {
      if (!allowContents) {
        details.push(`Path: ${path}`, "Lookup: not downloaded", "Metadata: not-called", "Download: not-called");
        main.push(`${path} was not opened or downloaded.`);
        continue;
      }
      const read = await readExactDropboxFile(token, path, fetchImpl);
      details.push(read.trace);
      main.push(read.ok ? read.text : read.note);
      continue;
    }
    const listed = await listDropboxPath(token, path, fetchImpl);
    details.push(`Path: ${path}`, "Lookup: complete folder list", `Pages: ${listed.pages}`, `Namespace: ${listed.root && listed.root !== listed.home ? "root" : "default"}`);
    if (!listed.ok) {
      main.push(listed.error);
      continue;
    }
    main.push(listed.entries.map((item) => `- ${item.path}`).join("\n") || "That folder is empty.");
    if (!allowContents) {
      details.push("Download: not-called");
      continue;
    }
    const files = listed.entries.filter((item) => item.tag === "file" && isDropboxFilePath(item.path));
    for (const file of files.slice(0, 5)) {
      const read = await readExactDropboxFile(token, file.path, fetchImpl);
      details.push(read.trace);
      main.push(read.ok ? read.text : read.note);
    }
    if (files.length > 5) main.push(`${files.length - 5} more files were listed and not downloaded.`);
  }
  details.push("Nothing was uploaded.");
  return formatDeskDetails(main.map((item) => item.trim()).filter(Boolean).join("\n\n"), details.join("\n"));
}

async function accountRoots(token: string, fetchImpl: typeof fetch): Promise<AccountRoots> {
  try {
    const response = await fetchImpl(ACCOUNT_URL, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) return { root: "", home: "" };
    const json = await response.json() as { root_info?: { root_namespace_id?: string; home_namespace_id?: string } };
    return {
      root: String(json.root_info?.root_namespace_id || ""),
      home: String(json.root_info?.home_namespace_id || ""),
    };
  } catch {
    return { root: "", home: "" };
  }
}

async function dropboxJson(fetchImpl: typeof fetch, token: string, root: string, url: string, body: unknown) {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...pathRootHeader(root),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, text };
}

function entryFrom(raw: { ".tag"?: string; name?: string; path_display?: string; path_lower?: string }): DropboxEntry | null {
  const path = String(raw.path_display || raw.path_lower || "");
  const name = String(raw.name || "").trim();
  if (!name || !path.startsWith("/")) return null;
  const tag = raw[".tag"] === "file" || raw[".tag"] === "folder" ? raw[".tag"] : "other";
  return { tag, name, path };
}

/** List one folder to the end. An empty page with has_more is not an empty folder. */
export async function listDropboxPath(token: string, path: string, fetchImpl: typeof fetch = fetch) {
  const folder = path.trim();
  if (isPilot()) {
    const allowed = pilotDropboxAllowed(folder);
    if (!allowed.ok) return { ok: false as const, error: allowed.error, entries: [] as DropboxEntry[], pages: 0, root: "", home: "" };
  }
  const account = await accountRoots(token, fetchImpl);
  const root = account.root && account.root !== account.home ? account.root : "";
  let page = await dropboxJson(fetchImpl, token, root, LIST_URL, { path: folder, recursive: false, limit: 200 });
  const entries: DropboxEntry[] = [];
  let pages = 0;
  for (let guard = 0; guard < 20; guard += 1) {
    pages += 1;
    if (page.status !== 200) {
      const summary = page.text.replace(/\s+/g, " ").slice(0, 180);
      return { ok: false as const, error: `Dropbox did not list ${folder || "the root"} (${page.status}). ${summary}`, entries, pages, root: account.root, home: account.home };
    }
    let json: { entries?: Array<{ ".tag"?: string; name?: string; path_display?: string; path_lower?: string }>; has_more?: boolean; cursor?: string };
    try { json = JSON.parse(page.text); } catch { return { ok: false as const, error: `Dropbox listed ${folder || "the root"} without a readable page.`, entries, pages, root: account.root, home: account.home }; }
    for (const raw of json.entries || []) {
      const item = entryFrom(raw);
      if (item) entries.push(item);
    }
    if (!json.has_more) return { ok: true as const, entries, pages, root: account.root, home: account.home };
    if (!json.cursor) return { ok: false as const, error: `Dropbox did not finish listing ${folder || "the root"}. I did not treat the unfinished page as the whole folder.`, entries, pages, root: account.root, home: account.home };
    page = await dropboxJson(fetchImpl, token, root, CONTINUE_URL, { cursor: json.cursor });
  }
  return { ok: false as const, error: `Dropbox did not finish listing ${folder || "the root"}. I did not treat the unfinished pages as the whole folder.`, entries, pages, root: account.root, home: account.home };
}

function folderMeta(body: string, wanted: string) {
  let json: { ".tag"?: string; name?: string; path_display?: string; metadata?: { ".tag"?: string; name?: string; path_display?: string; path_lower?: string } };
  try { json = JSON.parse(body); } catch { return ""; }
  const meta = json.metadata || json;
  const name = String(meta.name || "").toLowerCase().replace(/\s+/g, " ").trim();
  const path = String(meta.path_display || "");
  if ((meta[".tag"] === "folder" || json[".tag"] === "folder") && name === wanted && path.startsWith("/")) return path;
  return "";
}

function searchFolders(body: string, wanted: string) {
  let json: { matches?: Array<{ metadata?: { metadata?: { ".tag"?: string; name?: string; path_display?: string }; ".tag"?: string; name?: string; path_display?: string } }>; has_more?: boolean; cursor?: string };
  try { json = JSON.parse(body); } catch { return { paths: [] as string[], hasMore: false, cursor: "" }; }
  const paths: string[] = [];
  for (const item of json.matches || []) {
    const meta = item.metadata?.metadata || item.metadata;
    if (!meta || meta[".tag"] === "file") continue;
    const name = String(meta.name || "").toLowerCase().replace(/\s+/g, " ").trim();
    const path = String(meta.path_display || "");
    if (name === wanted && path.startsWith("/")) paths.push(path);
  }
  return { paths, hasMore: Boolean(json.has_more), cursor: String(json.cursor || "") };
}

/** Exact path first, then every search page. A short first page is not "no folder". */
export async function findDropboxFolder(token: string, folderName: string, fetchImpl: typeof fetch = fetch) {
  const wanted = folderName.toLowerCase().replace(/\s+/g, " ").trim();
  const direct = `/${folderName.trim().replace(/^\/+/, "")}`;
  const account = await accountRoots(token, fetchImpl);
  const meta = await dropboxJson(fetchImpl, token, account.root, META_URL, { path: direct });
  const directPath = meta.status === 200 ? folderMeta(meta.text, wanted) : "";
  if (directPath) return { ok: true as const, paths: [directPath], pages: 1 };
  const found: string[] = [];
  let body: { query: string; options?: { max_results: number; filename_only: boolean }; cursor?: string } = { query: folderName.trim(), options: { max_results: 20, filename_only: true } };
  let url = SEARCH_URL;
  for (let page = 1; page <= 20; page += 1) {
    const response = await dropboxJson(fetchImpl, token, account.root, url, body);
    if (response.status === 401 || response.status === 403) return { ok: false as const, error: "Dropbox did not accept the connection. The form was not saved. Nothing was filed.", paths: found };
    if (response.status !== 200) return { ok: false as const, error: "Dropbox did not list the client folders. The form was not saved. Nothing was filed.", paths: found };
    const parsed = searchFolders(response.text, wanted);
    for (const path of parsed.paths) if (!found.includes(path)) found.push(path);
    if (found.length > 1) return { ok: true as const, paths: found, pages: page };
    if (!parsed.hasMore) return { ok: true as const, paths: found, pages: page };
    if (!parsed.cursor) return { ok: false as const, error: `Dropbox did not finish searching for ${folderName}. I did not call the folder missing.`, paths: found };
    url = "https://api.dropboxapi.com/2/files/search/continue_v2";
    body = { query: folderName.trim(), cursor: parsed.cursor };
  }
  return { ok: false as const, error: `Dropbox did not finish searching for ${folderName}. I did not call the folder missing.`, paths: found };
}

type XmlNode = { name: string; children: Array<XmlNode | string> };

function localName(name: string) {
  const at = name.indexOf(":");
  return at >= 0 ? name.slice(at + 1) : name;
}

function decodeXmlText(value: string) {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);/g, (whole, entity: string) => {
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return "\"";
    if (entity === "apos") return "'";
    const code = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : entity.startsWith("#") ? Number.parseInt(entity.slice(1), 10) : Number.NaN;
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Element tree. Quoted attribute values are skipped, so they cannot become text. */
function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "#root", children: [] };
  const stack: XmlNode[] = [root];
  const source = xml.replace(/^\uFEFF/, "");
  let i = 0;
  const n = source.length;
  while (i < n) {
    const current = stack[stack.length - 1];
    if (source[i] !== "<") {
      const next = source.indexOf("<", i);
      const raw = source.slice(i, next < 0 ? n : next);
      if (raw) current.children.push(decodeXmlText(raw));
      i = next < 0 ? n : next;
      continue;
    }
    if (source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", i)) {
      const end = source.indexOf("]]>", i + 9);
      const raw = source.slice(i + 9, end < 0 ? n : end);
      if (raw) current.children.push(raw);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (source.startsWith("<?", i)) {
      const end = source.indexOf("?>", i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (source.startsWith("<!", i)) {
      const end = source.indexOf(">", i + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const closing = source.startsWith("</", i);
    let j = i + (closing ? 2 : 1);
    const nameStart = j;
    while (j < n && source[j] !== ">" && source[j] !== "/" && !/\s/.test(source[j])) j += 1;
    const name = source.slice(nameStart, j);
    if (!name) {
      i += 1;
      continue;
    }
    if (closing) {
      const end = source.indexOf(">", j);
      i = end < 0 ? n : end + 1;
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth].name === name) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }
    let selfClosing = false;
    while (j < n) {
      while (j < n && /\s/.test(source[j])) j += 1;
      if (j >= n) break;
      if (source[j] === ">") {
        j += 1;
        break;
      }
      if (source[j] === "/" && source[j + 1] === ">") {
        selfClosing = true;
        j += 2;
        break;
      }
      while (j < n && source[j] !== "=" && !/\s/.test(source[j]) && source[j] !== ">" && source[j] !== "/") j += 1;
      while (j < n && /\s/.test(source[j])) j += 1;
      if (source[j] !== "=") continue;
      j += 1;
      while (j < n && /\s/.test(source[j])) j += 1;
      const quote = source[j];
      if (quote === "\"" || quote === "'") {
        const end = source.indexOf(quote, j + 1);
        j = end < 0 ? n : end + 1;
      } else {
        while (j < n && !/\s/.test(source[j]) && source[j] !== ">") j += 1;
      }
    }
    const node: XmlNode = { name, children: [] };
    current.children.push(node);
    if (!selfClosing) stack.push(node);
    if (j <= i) j = i + 1;
    i = j;
  }
  return root;
}

function isWordText(name: string) {
  return name === "w:t" || name === "t";
}

function hasWordText(node: XmlNode): boolean {
  if (isWordText(node.name) && node.children.some((child) => typeof child === "string" && child.trim())) return true;
  return node.children.some((child) => typeof child !== "string" && hasWordText(child));
}

function paragraphText(node: XmlNode) {
  let out = "";
  const visit = (el: XmlNode) => {
    const local = localName(el.name);
    if (local === "del" || local === "instrText" || local === "delText" || local === "drawing" || local === "pict" || local === "object") return;
    if (isWordText(el.name)) {
      for (const child of el.children) if (typeof child === "string") out += child;
      return;
    }
    if (local === "tab") {
      out += "\t";
      return;
    }
    if (local === "br" || local === "cr") {
      out += "\n";
      return;
    }
    for (const child of el.children) if (typeof child !== "string") visit(child);
  };
  visit(node);
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function rowsOf(node: XmlNode): XmlNode[] {
  const rows: XmlNode[] = [];
  for (const child of node.children) {
    if (typeof child === "string") continue;
    const local = localName(child.name);
    if (local === "tr") rows.push(child);
    else if (local === "sdt" || local === "sdtContent" || local === "customXml") rows.push(...rowsOf(child));
  }
  return rows;
}

function renderTable(table: XmlNode): string {
  const rows = rowsOf(table).map((row) => {
    const cells: string[] = [];
    const visit = (el: XmlNode) => {
      const local = localName(el.name);
      if (local === "tc") {
        cells.push(cellText(el));
        return;
      }
      if (local === "sdt" || local === "sdtContent" || local === "customXml") {
        for (const child of el.children) if (typeof child !== "string") visit(child);
      }
    };
    for (const child of row.children) if (typeof child !== "string") visit(child);
    return cells.join(" | ");
  });
  return rows.filter((row) => row.trim()).join("\n");
}

function cellText(cell: XmlNode) {
  const parts: string[] = [];
  const visit = (el: XmlNode) => {
    const local = localName(el.name);
    if (local === "tbl") {
      const table = renderTable(el);
      if (table) parts.push(table);
      return;
    }
    if (local === "p") {
      const line = paragraphText(el);
      if (line) parts.push(line);
      return;
    }
    for (const child of el.children) if (typeof child !== "string") visit(child);
  };
  visit(cell);
  return parts.join(" ");
}

function collectBlocks(node: XmlNode, blocks: string[]) {
  const local = localName(node.name);
  if (local === "AlternateContent") {
    const choice = node.children.find((child): child is XmlNode => typeof child !== "string" && localName(child.name) === "Choice");
    const fallback = node.children.find((child): child is XmlNode => typeof child !== "string" && localName(child.name) === "Fallback");
    const chosen = choice && hasWordText(choice) ? choice : fallback;
    if (chosen) collectBlocks(chosen, blocks);
    return;
  }
  if (local === "tbl") {
    const table = renderTable(node);
    if (table) blocks.push(table);
    return;
  }
  if (local === "p") {
    blocks.push(paragraphText(node));
    return;
  }
  for (const child of node.children) if (typeof child !== "string") collectBlocks(child, blocks);
}

function xmlText(xml: string) {
  const blocks: string[] = [];
  collectBlocks(parseXml(xml), blocks);
  return blocks.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function inflateEntry(method: number, stored: Buffer) {
  try {
    if (method === 0) return stored.toString("utf8");
    if (method === 8) return inflateRawSync(stored).toString("utf8");
  } catch {
    return "";
  }
  return "";
}

function centralDocumentXml(data: Buffer) {
  const eocd = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0 || eocd + 22 > data.length) return "";
  const count = data.readUInt16LE(eocd + 10);
  let offset = data.readUInt32LE(eocd + 16);
  for (let index = 0; index < count && offset + 46 <= data.length; index += 1) {
    if (data.readUInt32LE(offset) !== 0x02014b50) break;
    const method = data.readUInt16LE(offset + 10);
    const compressed = data.readUInt32LE(offset + 20);
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    const localOffset = data.readUInt32LE(offset + 42);
    const name = data.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (name === "word/document.xml" && localOffset + 30 <= data.length && data.readUInt32LE(localOffset) === 0x04034b50) {
      const localName = data.readUInt16LE(localOffset + 26);
      const localExtra = data.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localName + localExtra;
      const xml = inflateEntry(method, data.subarray(start, start + compressed));
      if (xml.includes("<")) return xml;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return "";
}

function localDocumentXml(data: Buffer) {
  let offset = 0;
  while (offset + 30 < data.length) {
    if (data.readUInt32LE(offset) !== 0x04034b50) break;
    const method = data.readUInt16LE(offset + 8);
    const compressed = data.readUInt32LE(offset + 18);
    const nameLength = data.readUInt16LE(offset + 26);
    const extraLength = data.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = data.subarray(nameStart, nameStart + nameLength).toString("utf8");
    const start = nameStart + nameLength + extraLength;
    if (name === "word/document.xml" && compressed > 0) {
      const xml = inflateEntry(method, data.subarray(start, start + compressed));
      if (xml.includes("<")) return xml;
    }
    if (!compressed) break;
    offset = start + compressed;
  }
  return "";
}

export function docxPlainText(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
  const xml = centralDocumentXml(data) || localDocumentXml(data);
  return xml ? xmlText(xml) : "";
}

export async function downloadDropboxText(token: string, path: string, fetchImpl: typeof fetch = fetch) {
  const account = await accountRoots(token, fetchImpl);
  const modes = [""];
  if (account.root && account.root !== account.home) modes.push(account.root);
  for (const root of modes) {
    const response = await fetchImpl(DOWNLOAD_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Dropbox-API-Arg": JSON.stringify({ path }),
        ...pathRootHeader(root),
      },
    });
    if (!response.ok) continue;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > 1_500_000) return { ok: false as const, error: `${path} is too large to read.` };
    if (path.toLowerCase().endsWith(".docx")) {
      const text = docxPlainText(bytes);
      return text ? { ok: true as const, text } : { ok: false as const, error: `${path} did not contain readable document text.` };
    }
    if (bytes.includes(0)) return { ok: false as const, error: `${path} is not a text file.` };
    return { ok: true as const, text: Buffer.from(bytes).toString("utf8") };
  }
  return { ok: false as const, error: `Dropbox did not return ${path}.` };
}
