import { inflateRawSync } from "node:zlib";
import { deskTraceLine } from "./desk-trace.ts";
import { isPilot, pilotDropboxAllowed } from "./pilot-env.ts";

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

function bareFileName(raw: string) {
  let name = raw.trim().replace(/[.,);]+$/g, "");
  const lead = /^(?:please|read|open|show|get|download|display|quote|the|file|document|contents|of|in|from|dropbox|and|it)\s+/i;
  while (lead.test(name)) name = name.replace(lead, "");
  if (!/^[A-Za-z0-9][^/]{0,80}\.(?:docx|pdf|txt|csv)$/i.test(name)) return "";
  return name;
}

export function requestedDropboxPaths(text: string) {
  const prefix = isPilot() ? pilotFolder() : "";
  const found: string[] = [];
  const explicit = String(text || "").match(/\/[A-Za-z0-9][^\n"`]{0,180}?\.(?:docx|pdf|txt|csv)/gi) || [];
  for (const raw of explicit) {
    const path = raw.trim().replace(/[.,);]+$/g, "");
    if (prefix && path !== prefix && !path.startsWith(`${prefix}/`)) continue;
    if (!found.includes(path)) found.push(path);
  }
  if (found.length || !prefix) return found.slice(0, 3);
  const names = String(text || "").match(/[A-Za-z0-9][^/\n"`]{0,80}?\.(?:docx|pdf|txt|csv)/gi) || [];
  for (const raw of names) {
    const name = bareFileName(raw);
    if (!name) continue;
    const path = `${prefix}/${name}`;
    if (!found.includes(path)) found.push(path);
  }
  return found.slice(0, 3);
}

export function isDropboxFilePath(path: string) {
  return /\.(?:docx|pdf|txt|csv)$/i.test(path);
}

/** A file path, or the pilot folder when that is what was asked for. Not one filename. */
export function requestedDropboxTargets(text: string) {
  const files = requestedDropboxPaths(text);
  if (files.length) return files;
  const prefix = pilotFolder();
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`(?:^|\\s|\\n)${escaped}(?=$|[\\s.,);\\n])`, "i").test(`\n${String(text || "")}`)) return [prefix];
  if (isPilot() && /\bdropbox\b/i.test(text) && /\b(?:files?|folders?|list|show|open|read|what|inside|contents)\b/i.test(text)) return [prefix];
  return [];
}

/** Latest authorized path. A newsletter request is not a Dropbox read, even if an older turn named a file. */
export function dropboxReadTarget(text: string, history: Array<{ role?: string; content?: string }> = []) {
  if (/\b(?:upload|save|delete|move|rename)\b/i.test(text) && !/\b(?:read|open|show|download)\b/i.test(text)) return "";
  if (/\b(?:newsletters?|e-?letters?|greeting cards?|campaigns?)\b/i.test(text) && !/\bdropbox\b/i.test(text)) return "";
  const direct = requestedDropboxTargets(text);
  if (direct[0]) return direct[0];
  if (!/\b(?:dropbox|that file|the file|the folder|try again|read it|open it|same file)\b/i.test(text)) return "";
  for (const turn of [...history].reverse()) {
    const found = requestedDropboxTargets(String(turn.content || ""));
    if (found[0]) return found[0];
  }
  if (isPilot() && /\bdropbox\b/i.test(text)) return pilotFolder();
  return "";
}

export function dropboxToolRequest(path: string, userText = "") {
  const clean = String(path || "").trim();
  return clean.startsWith("/") ? `path:${clean}\n${userText || ""}` : String(userText || "");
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
