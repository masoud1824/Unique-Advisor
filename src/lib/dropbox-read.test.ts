import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { describe, it } from "node:test";
import { docxPlainText, downloadDropboxText, findDropboxFolder, listDropboxPath } from "./dropbox-read.ts";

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
      const root = String((init?.headers as Record<string, string>)["Dropbox-API-Path-Root"] || "");
      assert.match(root, /6470174800/);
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
});
