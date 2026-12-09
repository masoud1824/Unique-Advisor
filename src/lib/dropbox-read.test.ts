import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { describe, it } from "node:test";
import { answerDropboxRead, docxPlainText, downloadDropboxText, findDropboxFolder, listDropboxPath } from "./dropbox-read.ts";
import { runWrittenDesk } from "./agent/written-desk.ts";

const SENTENCE = "Unique Advisor connection test. Fictional client: Avery Sample.";

function storedZip(name: string, contents: Buffer) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt32LE(contents.length, 18);
  header.writeUInt32LE(contents.length, 22);
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, Buffer.from(name), contents]);
}

function docx(text: string) {
  const xml = `<?xml version="1.0"?><w:document><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:document>`;
  const raw = Buffer.from(xml);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(8, 8);
  const compressed = deflateRawSync(raw);
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(raw.length, 22);
  const name = "word/document.xml";
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, Buffer.from(name), compressed]);
}

function describedDocx(text: string) {
  const xml = Buffer.from(`<?xml version="1.0"?><w:document><w:p><w:t>${text}</w:t></w:p></w:document>`);
  const name = Buffer.from("word/document.xml");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(0x0808, 6);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(xml.length, 20);
  central.writeUInt32LE(xml.length, 24);
  central.writeUInt16LE(name.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12);
  eocd.writeUInt32LE(local.length + name.length + xml.length, 16);
  return Buffer.concat([local, name, xml, central, name, eocd]);
}

describe("pilot Dropbox read", () => {
  it("does not treat an empty first page as a missing folder, and reads the docx", async () => {
    const previousHost = process.env.UA_HOST_ENV;
    const previousRelease = process.env.UA_RELEASE_ENV;
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const address = String(url);
      calls.push(address);
      if (address.endsWith("/users/get_current_account")) {
        return new Response(JSON.stringify({ root_info: { root_namespace_id: "6470174800", home_namespace_id: "6470174800" } }));
      }
      const body = JSON.parse(String(init?.body || "{}"));
      const root = String((init?.headers as Record<string, string> | undefined)?.["Dropbox-API-Path-Root"] || "");
      assert.equal(root, "");
      if (address.endsWith("/files/list_folder")) {
        assert.equal(body.path, "/Pilot Tests");
        assert.equal(body.recursive, false);
        return new Response(JSON.stringify({ entries: [], has_more: true, cursor: "page-2" }));
      }
      if (address.endsWith("/files/list_folder/continue")) {
        assert.equal(body.cursor, "page-2");
        return new Response(JSON.stringify({
          entries: [{ ".tag": "file", name: "Pilot Test Text.docx", path_display: "/Pilot Tests/Pilot Test Text.docx" }],
          has_more: false,
        }));
      }
      if (address.endsWith("/files/download")) {
        const arg = JSON.parse(String((init?.headers as Record<string, string>)["Dropbox-API-Arg"]));
        assert.equal(arg.path, "/Pilot Tests/Pilot Test Text.docx");
        return new Response(docx(SENTENCE));
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    try {
      const listed = await listDropboxPath("token", "/Pilot Tests", fetchImpl);
      assert.equal(listed.ok, true);
      if (!listed.ok) return;
      assert.equal(listed.pages, 2);
      assert.equal(listed.entries[0]?.path, "/Pilot Tests/Pilot Test Text.docx");
      const read = await downloadDropboxText("token", listed.entries[0].path, fetchImpl);
      assert.equal(read.ok, true);
      if (read.ok) assert.equal(read.text, SENTENCE);
      assert.equal(docxPlainText(docx(SENTENCE)), SENTENCE);
      assert.equal(docxPlainText(storedZip("word/document.xml", Buffer.from(`<w:p><w:t>${SENTENCE}</w:t></w:p>`))), SENTENCE);
      assert.equal(docxPlainText(describedDocx(SENTENCE)), SENTENCE);
      assert.ok(calls.some((url) => url.endsWith("/files/list_folder/continue")));
    } finally {
      if (previousHost === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previousHost;
      if (previousRelease === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previousRelease;
    }
  });

  it("keeps searching after a short page that does not name the folder", async () => {
    let searches = 0;
    const fetchImpl = (async (url: string) => {
      const address = String(url);
      if (address.endsWith("/users/get_current_account")) return new Response("{}", { status: 200 });
      if (address.endsWith("/files/get_metadata")) return new Response(JSON.stringify({ error_summary: "path/not_found/" }), { status: 409 });
      if (address.endsWith("/files/search_v2")) {
        searches += 1;
        return new Response(JSON.stringify({
          matches: [{ metadata: { metadata: { ".tag": "file", name: "Pilot Test Text.docx", path_display: "/Pilot Tests/Pilot Test Text.docx" } } }],
          has_more: true,
          cursor: "more",
        }));
      }
      return new Response(JSON.stringify({
        matches: [{ metadata: { metadata: { ".tag": "folder", name: "Pilot Tests", path_display: "/Pilot Tests" } } }],
        has_more: false,
      }));
    }) as typeof fetch;
    const found = await findDropboxFolder("token", "Pilot Tests", fetchImpl);
    assert.equal(found.ok, true);
    if (found.ok) assert.deepEqual(found.paths, ["/Pilot Tests"]);
    assert.equal(searches, 1);
    assert.doesNotMatch(JSON.stringify(found), /No Dropbox folder is named/);
  });

  it("reads the named file through the desk entry when a folder sample leaves it out", async () => {
    const previousHost = process.env.UA_HOST_ENV;
    const previousRelease = process.env.UA_RELEASE_ENV;
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const address = String(url);
      calls.push(address);
      if (address.endsWith("/users/get_current_account")) {
        return new Response(JSON.stringify({ root_info: { root_namespace_id: "6470174800", home_namespace_id: "6470174800" } }));
      }
      if (address.endsWith("/files/list_folder")) {
        return new Response(JSON.stringify({ entries: [{ ".tag": "file", name: "Other Root.pdf", path_display: "/Other Root.pdf" }], has_more: true, cursor: "more" }));
      }
      if (address.endsWith("/files/get_metadata")) {
        const body = JSON.parse(String(init?.body || "{}"));
        assert.equal(body.path, "/Pilot Tests/Pilot Test Text.docx");
        assert.equal((init?.headers as Record<string, string>)["Dropbox-API-Path-Root"], undefined);
        return new Response(JSON.stringify({ ".tag": "file", name: "Pilot Test Text.docx", path_display: body.path }));
      }
      if (address.endsWith("/files/download")) return new Response(docx(SENTENCE));
      return new Response("no", { status: 500 });
    }) as typeof fetch;
    try {
      const result = await runWrittenDesk({
        text: "Open /Pilot Tests/Pilot Test Text.docx and read it.",
        history: [{ role: "assistant", content: "Pilot Test Text.docx was not returned. Dropbox is connected, but the file list did not include it." }],
        ports: {
          readService: async (kind: string, request?: string) => {
            assert.equal(kind, "dropbox");
            return answerDropboxRead("token", request || "", fetchImpl);
          },
        } as never,
      });
      assert.equal(result.calledModel, false);
      assert.equal(result.tools[0]?.name, "read_service");
      assert.match(result.reply, /Metadata: 200/);
      assert.match(result.reply, /Download: 200/);
      assert.match(result.reply, new RegExp(SENTENCE.replace(/[.]/g, "\\.")));
      assert.equal(calls.some((url) => url.endsWith("/files/list_folder")), false);
      assert.doesNotMatch(result.reply, /Other Root/);
    } finally {
      if (previousHost === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previousHost;
      if (previousRelease === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previousRelease;
    }
  });

  it("retries the root namespace when the default lookup misses the named file", async () => {
    const previousHost = process.env.UA_HOST_ENV;
    const previousRelease = process.env.UA_RELEASE_ENV;
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    const headers: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const address = String(url);
      const root = String((init?.headers as Record<string, string> | undefined)?.["Dropbox-API-Path-Root"] || "");
      if (address.endsWith("/users/get_current_account")) {
        return new Response(JSON.stringify({ root_info: { root_namespace_id: "team-root", home_namespace_id: "home-space" } }));
      }
      if (address.endsWith("/files/get_metadata")) {
        headers.push(root);
        const body = JSON.parse(String(init?.body || "{}"));
        assert.equal(body.path, "/Pilot Tests/Pilot Test Text.docx");
        if (!root) return new Response(JSON.stringify({ error_summary: "path/not_found/" }), { status: 409 });
        assert.equal(root, JSON.stringify({ ".tag": "root", root: "team-root" }));
        return new Response(JSON.stringify({ ".tag": "file", name: "Pilot Test Text.docx", path_display: "/Pilot Tests/Pilot Test Text.docx" }));
      }
      if (address.endsWith("/files/download")) return new Response(docx(SENTENCE));
      return new Response("no", { status: 500 });
    }) as typeof fetch;
    try {
      const result = await runWrittenDesk({
        text: "Read Pilot Test Text.docx",
        history: [{ role: "assistant", content: "Pilot Test Text.docx was not returned. Dropbox is connected, but the file list did not include `/Pilot Tests/Pilot Test Text.docx` or its contents." }],
        ports: {
          readService: async (_kind: string, request?: string) => answerDropboxRead("token", request || "", fetchImpl),
        } as never,
      });
      assert.equal(result.calledModel, false);
      assert.deepEqual(headers, ["", JSON.stringify({ ".tag": "root", root: "team-root" })]);
      assert.match(result.reply, /Namespace: root/);
      assert.match(result.reply, new RegExp(SENTENCE.replace(/[.]/g, "\\.")));
      assert.doesNotMatch(result.reply, /was not returned/);
    } finally {
      if (previousHost === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previousHost;
      if (previousRelease === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previousRelease;
    }
  });
});
