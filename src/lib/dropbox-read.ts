import { inflateRawSync } from "node:zlib";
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
  let page = await dropboxJson(fetchImpl, token, account.root, LIST_URL, { path: folder, recursive: false, limit: 200 });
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
    page = await dropboxJson(fetchImpl, token, account.root, CONTINUE_URL, { cursor: json.cursor });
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

export function docxPlainText(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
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
    const stored = data.subarray(start, start + compressed);
    if (name === "word/document.xml") {
      const xml = (method === 0 ? stored : method === 8 ? inflateRawSync(stored) : Buffer.alloc(0)).toString("utf8");
      return xml
        .replace(/<w:p[ >]/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&/g, "&")
        .replace(/</g, "<")
        .replace(/>/g, ">")
        .replace(/"/g, "\"")
        .replace(/&#39;/g, "'")
        .replace(/\n{2,}/g, "\n")
        .trim();
    }
    offset = start + compressed;
  }
  return "";
}

export async function downloadDropboxText(token: string, path: string, fetchImpl: typeof fetch = fetch) {
  const account = await accountRoots(token, fetchImpl);
  const response = await fetchImpl(DOWNLOAD_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Dropbox-API-Arg": JSON.stringify({ path }),
      ...pathRootHeader(account.root),
    },
  });
  if (!response.ok) return { ok: false as const, error: `Dropbox did not return ${path}.` };
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > 1_500_000) return { ok: false as const, error: `${path} is too large to read.` };
  if (path.toLowerCase().endsWith(".docx")) {
    const text = docxPlainText(bytes);
    return text ? { ok: true as const, text } : { ok: false as const, error: `${path} did not contain readable document text.` };
  }
  if (bytes.includes(0)) return { ok: false as const, error: `${path} is not a text file.` };
  return { ok: true as const, text: Buffer.from(bytes).toString("utf8") };
}
