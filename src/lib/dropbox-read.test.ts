import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { describe, it } from "node:test";
import { answerDropboxRead, docxPlainText, downloadDropboxText, dropboxReadCompletesRequest, dropboxReadLocation, findDropboxFolder, listDropboxPath, parseDropboxLocation } from "./dropbox-read.ts";
import { splitDeskDetails } from "./assistant-reply.ts";
import { dispatchTypedAdvisor, executeWrittenTool, runWrittenDesk } from "./agent/written-desk.ts";
import { spokenBrief } from "./voice-desk.ts";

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

function deflatedXml(xml: string) {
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

function storedXml(xml: string) {
  const body = Buffer.from(xml);
  const name = Buffer.from("word/document.xml");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(0x0808, 6);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(name.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12);
  eocd.writeUInt32LE(local.length + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, eocd]);
}

const WORDED = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">
  <w:body>
    <w:p w14:paraId="1A2B3C4D" w14:textId="77777777" w:rsidR="a>b" w:rsidRDefault="00AB12CD">
      <w:del w:id="1"><w:r><w:delText>do not show</w:delText></w:r></w:del>
      <w:r w:rsidR="00AB12CD"><w:t>${SENTENCE}</w:t></w:r>
    </w:p>
    <w:p w14:paraId="AAAA1111" w14:textId="BBBB2222" w:rsidR="00CC33DD">
      <w:r><w:t>Second paragraph.</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p w14:paraId="C1" w14:textId="C2" w:rsidR="C3"><w:r><w:t>Name</w:t></w:r></w:p></w:tc>
        <w:tc><w:p w:rsidR="a>b"><w:r><w:t>Avery Sample</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Note</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t xml:space="preserve">Kept  spaces</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

const WORDED_TEXT = `${SENTENCE}\nSecond paragraph.\nName | Avery Sample\nNote | Kept  spaces`;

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

  it("reads another authorized file, reports a failed download, and does not let the model invent a listing", async () => {
    const previousHost = process.env.UA_HOST_ENV;
    const previousRelease = process.env.UA_RELEASE_ENV;
    const previousAi = process.env.UA_AI_ENABLED;
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    process.env.UA_AI_ENABLED = "1";
    const OTHER = "Other authorized file.";
    let modelCalls = 0;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const address = String(url);
      if (address.includes("/chat/completions")) {
        modelCalls += 1;
        return new Response(JSON.stringify({
          id: "req-dropbox",
          model: "grok-4.7",
          choices: [{ message: { content: "", tool_calls: [{ id: "call-1", type: "function", function: { name: "read_service", arguments: JSON.stringify({ kind: "dropbox", path: "/Pilot Tests/Other Notes.docx" }) } }] } }],
        }));
      }
      if (address.endsWith("/users/get_current_account")) {
        return new Response(JSON.stringify({ root_info: { root_namespace_id: "6470174800", home_namespace_id: "6470174800" } }));
      }
      if (address.endsWith("/files/get_metadata")) {
        const body = JSON.parse(String(init?.body || "{}"));
        assert.equal(body.path, "/Pilot Tests/Other Notes.docx");
        return new Response(JSON.stringify({ ".tag": "file", name: "Other Notes.docx", path_display: body.path }));
      }
      if (address.endsWith("/files/download")) return new Response(docx(OTHER));
      return new Response("no", { status: 500 });
    }) as typeof fetch;
    try {
      const result = await runWrittenDesk({
        text: "Check the connected service.",
        ports: {
          readService: async (_kind: string, request?: string) => answerDropboxRead("token", request || "", fetchImpl),
          designs: [],
          getDraft: async () => null,
          saveDraft: async () => ({ id: 1, kind: "newsletter", summary: "", preview: "" }),
          listCards: async () => [],
          listContacts: async () => [],
          previewCard: async () => ({ ok: false as const, error: "no" }),
          searchForms: async () => "",
          listAppointments: async () => [],
        } as never,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl,
      });
      assert.equal(modelCalls, 1);
      assert.equal(result.calledModel, true);
      assert.match(result.reply, /Metadata: 200/);
      assert.match(result.reply, /Download: 200/);
      assert.match(result.reply, /Other authorized file/);
      assert.doesNotMatch(result.reply, /listing does not include/);
      const failed = await answerDropboxRead("token", "path:/Pilot Tests/Missing.docx", (async (url: string) => {
        const address = String(url);
        if (address.endsWith("/users/get_current_account")) return new Response(JSON.stringify({ root_info: { root_namespace_id: "6470174800", home_namespace_id: "6470174800" } }));
        if (address.endsWith("/files/get_metadata")) return new Response(JSON.stringify({ error_summary: "path/not_found/" }), { status: 409 });
        if (address.endsWith("/files/download")) return new Response("missing", { status: 409 });
        return new Response("no", { status: 500 });
      }) as typeof fetch);
      assert.match(failed, /Metadata: 409/);
      assert.match(failed, /direct file lookup/);
      assert.doesNotMatch(failed, /listing does not include/);
    } finally {
      if (previousHost === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previousHost;
      if (previousRelease === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previousRelease;
      if (previousAi === undefined) delete process.env.UA_AI_ENABLED;
      else process.env.UA_AI_ENABLED = previousAi;
    }
  });

  it("lists only the named folder and keeps a failed document download in the result", async () => {
    const previousHost = process.env.UA_HOST_ENV;
    const previousRelease = process.env.UA_RELEASE_ENV;
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    const paths: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const address = String(url);
      if (address.endsWith("/users/get_current_account")) {
        return new Response(JSON.stringify({ root_info: { root_namespace_id: "6470174800", home_namespace_id: "6470174800" } }));
      }
      if (address.endsWith("/files/list_folder")) {
        const body = JSON.parse(String(init?.body || "{}"));
        paths.push(body.path);
        assert.notEqual(body.path, "");
        return new Response(JSON.stringify({
          entries: [
            { ".tag": "file", name: "Other Notes.docx", path_display: "/Pilot Tests/Other Notes.docx" },
            { ".tag": "file", name: "Broken.docx", path_display: "/Pilot Tests/Broken.docx" },
          ],
          has_more: false,
        }));
      }
      if (address.endsWith("/files/get_metadata")) {
        const body = JSON.parse(String(init?.body || "{}"));
        return new Response(JSON.stringify({ ".tag": "file", path_display: body.path }));
      }
      if (address.endsWith("/files/download")) {
        const arg = JSON.parse(String((init?.headers as Record<string, string>)["Dropbox-API-Arg"]));
        if (arg.path.endsWith("Broken.docx")) return new Response("no", { status: 409 });
        return new Response(docx("Other authorized file."));
      }
      return new Response("no", { status: 500 });
    }) as typeof fetch;
    try {
      const result = await executeWrittenTool({
        readService: async (_kind: string, request?: string) => answerDropboxRead("token", request || "", fetchImpl),
      } as never, "read_service", { kind: "dropbox", path: "/Pilot Tests" }, "Show the Pilot Tests folder.");
      assert.deepEqual(paths, ["/Pilot Tests"]);
      assert.match(result.text, /Other Notes.docx/);
      assert.match(result.text, /Broken.docx/);
      assert.match(result.text, /Other authorized file/);
      assert.match(result.text, /Download: 409/);
      const refused = await answerDropboxRead("token", "path:/Clients/secret.docx", (async () => {
        throw new Error("outside the prefix must not be requested");
      }) as typeof fetch);
      assert.match(refused, /\/Pilot Tests/);
      assert.doesNotMatch(refused, /secret\.docx: /);
    } finally {
      if (previousHost === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previousHost;
      if (previousRelease === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previousRelease;
    }
  });

  it("follows a later request for the same file and stamps the deployed host on the desk reply", async () => {
    const previousHost = process.env.UA_HOST_ENV;
    const previousRelease = process.env.UA_RELEASE_ENV;
    const previousSha = process.env.VERCEL_GIT_COMMIT_SHA;
    const previousEnv = process.env.VERCEL_ENV;
    const previousUrl = process.env.VERCEL_URL;
    const previousAi = process.env.UA_AI_ENABLED;
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    process.env.UA_AI_ENABLED = "1";
    process.env.VERCEL_GIT_COMMIT_SHA = "abc123def456789";
    process.env.VERCEL_ENV = "production";
    process.env.VERCEL_URL = "unique-advisor-pilot-unique-advisor.vercel.app";
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const address = String(url);
      if (address.endsWith("/users/get_current_account")) {
        return new Response(JSON.stringify({ root_info: { root_namespace_id: "6470174800", home_namespace_id: "6470174800" } }));
      }
      if (address.endsWith("/files/get_metadata")) {
        const body = JSON.parse(String(init?.body || "{}"));
        assert.equal(body.path, "/Pilot Tests/Other Notes.docx");
        return new Response(JSON.stringify({ ".tag": "file", path_display: body.path }));
      }
      if (address.endsWith("/files/download")) return new Response(docx("Other authorized file."));
      if (address.endsWith("/files/list_folder")) return new Response(JSON.stringify({ entries: [], has_more: false }));
      return new Response("no", { status: 500 });
    }) as typeof fetch;
    try {
      const result = await dispatchTypedAdvisor({
        text: "try again",
        history: [{ role: "user", content: "Open /Pilot Tests/Other Notes.docx" }],
        ports: {
          readService: async (_kind: string, request?: string) => answerDropboxRead("token", request || "", fetchImpl),
        } as never,
      });
      assert.equal(result.calledModel, false);
      assert.match(result.reply, /Other authorized file/);
      const visible = splitDeskDetails(result.reply);
      assert.equal(visible.main, "Other authorized file.");
      assert.match(visible.details, /Ref abc123def456 [0-9a-f]{8} env=production host=unique-advisor-pilot-unique-advisor\.vercel\.app handler=dispatchTypedAdvisor/);
      assert.doesNotMatch(visible.main, /Ref |Metadata:|Commit:/);
      assert.match(result.reply, /Ref abc123def456 [0-9a-f]{8} env=production host=unique-advisor-pilot-unique-advisor\.vercel\.app handler=dispatchTypedAdvisor/);
      const newsletter = await runWrittenDesk({
        text: "What is on the calendar tomorrow?",
        history: [{ role: "user", content: "Open /Pilot Tests/Other Notes.docx" }],
        ports: {
          readService: async () => { throw new Error("newsletter must not read Dropbox"); },
          designs: [],
          getDraft: async () => null,
          saveDraft: async () => ({ id: 1, kind: "newsletter", summary: "", preview: "" }),
          listCards: async () => [],
          listContacts: async () => [],
          previewCard: async () => ({ ok: false as const, error: "no" }),
          searchForms: async () => "",
          listAppointments: async () => [],
        } as never,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: (async () => new Response(JSON.stringify({ id: "n1", model: "grok-4.7", choices: [{ message: { content: "No calendar was loaded for tomorrow. Nothing was booked." } }] }))) as typeof fetch,
      });
      assert.equal(newsletter.calledModel, true);
      assert.match(newsletter.reply, /calendar/i);
      assert.doesNotMatch(newsletter.reply, /Other authorized file/);
    } finally {
      if (previousHost === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previousHost;
      if (previousRelease === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previousRelease;
      if (previousSha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
      else process.env.VERCEL_GIT_COMMIT_SHA = previousSha;
      if (previousEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = previousEnv;
      if (previousUrl === undefined) delete process.env.VERCEL_URL;
      else process.env.VERCEL_URL = previousUrl;
      if (previousAi === undefined) delete process.env.UA_AI_ENABLED;
      else process.env.UA_AI_ENABLED = previousAi;
    }
  });

  it("returns readable paragraphs and tables, not Word attributes", async () => {
    assert.equal(docxPlainText(deflatedXml(WORDED)), WORDED_TEXT);
    assert.equal(docxPlainText(storedXml(WORDED)), WORDED_TEXT);
    assert.equal(docxPlainText(deflatedXml(`<w:document><w:p><w:r><w:t>A & B</w:t></w:r></w:p></w:document>`)), "A & B");
    assert.doesNotMatch(WORDED_TEXT, /w14:|paraId|textId|rsidR|xml:space|do not show/);
    const previousHost = process.env.UA_HOST_ENV;
    const previousRelease = process.env.UA_RELEASE_ENV;
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    const fetchImpl = (async (url: string) => {
      const address = String(url);
      if (address.endsWith("/users/get_current_account")) {
        return new Response(JSON.stringify({ root_info: { root_namespace_id: "6470174800", home_namespace_id: "6470174800" } }));
      }
      if (address.endsWith("/files/get_metadata")) return new Response(JSON.stringify({ ".tag": "file", path_display: "/Pilot Tests/Other Notes.docx" }));
      if (address.endsWith("/files/download")) return new Response(deflatedXml(WORDED));
      return new Response("no", { status: 500 });
    }) as typeof fetch;
    try {
      const reply = await answerDropboxRead("token", "path:/Pilot Tests/Other Notes.docx", fetchImpl);
      const parts = splitDeskDetails(reply);
      assert.equal(parts.main, WORDED_TEXT);
      assert.match(parts.details, /Metadata: 200/);
      assert.match(parts.details, /Download: 200/);
      assert.match(parts.details, /Commit:/);
      assert.match(parts.details, /Nothing was uploaded/);
      assert.doesNotMatch(parts.main, /Metadata:|Commit:|Dropbox read|w14:|paraId|textId|rsidR|\[\[ua-details\]\]/);
      assert.doesNotMatch(spokenBrief(reply, "read it aloud"), /paraId|textId|rsidR|Metadata:|Dropbox read/);
      assert.match(spokenBrief(reply, "read it aloud"), /Avery Sample/);
      assert.match(spokenBrief(reply, "read it aloud"), /Second paragraph/);
    } finally {
      if (previousHost === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previousHost;
      if (previousRelease === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previousRelease;
    }
  });
});

describe("dropbox folder and filename are joined once", () => {
  const previous = {
    host: process.env.UA_HOST_ENV,
    release: process.env.UA_RELEASE_ENV,
    ai: process.env.UA_AI_ENABLED,
  };

  function usePilot() {
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
  }

  function restorePilot() {
    if (previous.host === undefined) delete process.env.UA_HOST_ENV;
    else process.env.UA_HOST_ENV = previous.host;
    if (previous.release === undefined) delete process.env.UA_RELEASE_ENV;
    else process.env.UA_RELEASE_ENV = previous.release;
    if (previous.ai === undefined) delete process.env.UA_AI_ENABLED;
    else process.env.UA_AI_ENABLED = previous.ai;
  }

  function dropboxFetch(expectPath: string, mode: "found" | "missing" | "folder") {
    const requested: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const address = String(url);
      if (address.endsWith("/users/get_current_account")) return new Response("{}");
      if (address.endsWith("/files/list_folder") || address.endsWith("/files/list_folder/continue") || address.endsWith("/files/search_v2")) {
        const body = JSON.parse(String(init?.body || "{}"));
        requested.push(`list:${String(body.path ?? "")}`);
        if (mode !== "folder") throw new Error(`search left the named file via ${address}`);
        assert.equal(body.path, expectPath);
        assert.notEqual(body.path, "");
        return new Response(JSON.stringify({ entries: [], has_more: false }));
      }
      if (address.endsWith("/files/get_metadata")) {
        const body = JSON.parse(String(init?.body || "{}"));
        requested.push(`metadata:${body.path}`);
        assert.equal(body.path, expectPath);
        if (mode === "missing") return new Response(JSON.stringify({ error_summary: "path/not_found/" }), { status: 409 });
        return new Response(JSON.stringify({ ".tag": "file", path_display: body.path }));
      }
      if (address.endsWith("/files/download")) {
        const arg = JSON.parse(String((init?.headers as Record<string, string>)["Dropbox-API-Arg"]));
        requested.push(`download:${arg.path}`);
        assert.equal(arg.path, expectPath);
        return new Response(docx(SENTENCE));
      }
      if (address.includes("/chat/completions")) return new Response("chat is not this mock", { status: 500 });
      throw new Error(`unexpected Dropbox call ${address}`);
    }) as typeof fetch;
    return { fetchImpl, requested };
  }

  async function readPhrase(text: string, expectPath: string, mode: "found" | "missing" | "folder", history: Array<{ role?: string; content?: string }> = []) {
    const { fetchImpl, requested } = dropboxFetch(expectPath, mode);
    const result = await runWrittenDesk({
      text,
      history,
      ports: {
        readService: async (kind: string, request?: string) => {
          assert.equal(kind, "dropbox");
          assert.equal(String(request || "").split("\n")[0], `path:${expectPath}`);
          return answerDropboxRead("token", request || "", fetchImpl);
        },
      } as never,
    });
    return { result, requested };
  }

  const phrases: Array<[string, string, "found" | "missing", string, string]> = [
    ["Look only inside /Pilot Tests for nonexistent-review-999.docx", "/Pilot Tests/nonexistent-review-999.docx", "missing", "/Pilot Tests", "nonexistent-review-999.docx"],
    ["Look only inside `/Pilot Tests` for `nonexistent-review-999.docx`", "/Pilot Tests/nonexistent-review-999.docx", "missing", "/Pilot Tests", "nonexistent-review-999.docx"],
    ["Look only inside the Pilot Tests folder for nonexistent-review-999.docx", "/Pilot Tests/nonexistent-review-999.docx", "missing", "/Pilot Tests", "nonexistent-review-999.docx"],
    ["Find nonexistent-review-999.docx within /Pilot Tests only", "/Pilot Tests/nonexistent-review-999.docx", "missing", "/Pilot Tests", "nonexistent-review-999.docx"],
    ["Look only inside '/Pilot Tests' for 'quarterly-review.pdf'", "/Pilot Tests/quarterly-review.pdf", "missing", "/Pilot Tests", "quarterly-review.pdf"],
    ["Look only inside /Pilot Tests for Pilot Test Text.docx", "/Pilot Tests/Pilot Test Text.docx", "found", "/Pilot Tests", "Pilot Test Text.docx"],
    ["Look only inside `/Pilot Tests` for `Pilot Test Text.docx`", "/Pilot Tests/Pilot Test Text.docx", "found", "/Pilot Tests", "Pilot Test Text.docx"],
    ["In the Pilot Tests folder, open Pilot Test Text.docx", "/Pilot Tests/Pilot Test Text.docx", "found", "/Pilot Tests", "Pilot Test Text.docx"],
    ["Find Pilot Test Text.docx inside /Pilot Tests only", "/Pilot Tests/Pilot Test Text.docx", "found", "/Pilot Tests", "Pilot Test Text.docx"],
    ["Please read the file Pilot Test Text.docx from the Pilot Tests folder", "/Pilot Tests/Pilot Test Text.docx", "found", "/Pilot Tests", "Pilot Test Text.docx"],
    ["Read Pilot Test Text.docx", "/Pilot Tests/Pilot Test Text.docx", "found", "/Pilot Tests", "Pilot Test Text.docx"],
    ["Open /Pilot Tests/Report for Avery.docx", "/Pilot Tests/Report for Avery.docx", "missing", "/Pilot Tests", "Report for Avery.docx"],
    ["Open /Pilot Tests/Pilot Test Text.docx and read it.", "/Pilot Tests/Pilot Test Text.docx", "found", "/Pilot Tests", "Pilot Test Text.docx"],
  ];

  it("requests the joined path for existing and missing files, and does not search other folders", async () => {
    usePilot();
    try {
      for (const [text, path, mode, folder, file] of phrases) {
        const parsed = parseDropboxLocation(text);
        assert.deepEqual(parsed, { folder, file, path }, text);
        const { result, requested } = await readPhrase(text, path, mode);
        assert.equal(result.calledModel, false, text);
        assert.deepEqual(result.tools[0]?.arguments, { kind: "dropbox", folder, file, path }, text);
        assert.deepEqual(requested, mode === "found" ? [`metadata:${path}`, `download:${path}`] : [`metadata:${path}`], text);
        assert.equal(requested.some((item) => item.startsWith("list:")), false, text);
        assert.doesNotMatch(result.reply, /Pilot Tests for /, text);
        assert.match(result.reply, new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), text);
        if (mode === "found") {
          assert.match(result.reply, /Unique Advisor connection test/);
          assert.match(result.reply, /Metadata: 200/);
          assert.match(result.reply, /Download: 200/);
        } else {
          assert.match(result.reply, /direct file lookup/);
          assert.match(result.reply, /Metadata: 409/);
          assert.doesNotMatch(result.reply, /listing does not include/);
        }
      }
      const folderOnly = await readPhrase("Look only inside /Pilot Tests", "/Pilot Tests", "folder");
      assert.deepEqual(folderOnly.requested, ["list:/Pilot Tests"]);
      assert.deepEqual(folderOnly.result.tools[0]?.arguments, { kind: "dropbox", folder: "/Pilot Tests", file: "", path: "/Pilot Tests" });
      assert.doesNotMatch(folderOnly.result.reply, /Pilot Tests for /);

      const again = await readPhrase("try again", "/Pilot Tests/nonexistent-review-999.docx", "missing", [
        { role: "user", content: "Look only inside /Pilot Tests for nonexistent-review-999.docx" },
      ]);
      assert.deepEqual(again.requested, ["metadata:/Pilot Tests/nonexistent-review-999.docx"]);
      assert.equal((again.result.tools[0]?.arguments as { file?: string }).file, "nonexistent-review-999.docx");

      const repaired = await readPhrase("try again", "/Pilot Tests/nonexistent-review-999.docx", "missing", [
        { role: "assistant", content: "I looked at /Pilot Tests/Pilot Tests for nonexistent-review-999.docx" },
      ]);
      assert.deepEqual(repaired.requested, ["metadata:/Pilot Tests/nonexistent-review-999.docx"]);

      const kept = await readPhrase("try again", "/Pilot Tests/Report for Avery.docx", "missing", [
        { role: "user", content: "Open /Pilot Tests/Report for Avery.docx" },
      ]);
      assert.deepEqual(kept.requested, ["metadata:/Pilot Tests/Report for Avery.docx"]);
      assert.equal((kept.result.tools[0]?.arguments as { file?: string }).file, "Report for Avery.docx");
    } finally {
      restorePilot();
    }
  });

  it("uses structured folder and file arguments, and does not send a path that still contains instruction words", async () => {
    usePilot();
    process.env.UA_AI_ENABLED = "1";
    const ports = {
      designs: [],
      getDraft: async () => null,
      saveDraft: async () => ({ id: 1, kind: "newsletter", summary: "", preview: "" }),
      listCards: async () => [],
      listContacts: async () => [],
      previewCard: async () => ({ ok: false as const, error: "no" }),
      searchForms: async () => "",
      listAppointments: async () => [],
    };
    try {
      const stuffed = dropboxFetch("/Pilot Tests/nonexistent-review-999.docx", "missing");
      const stuffedResult = await runWrittenDesk({
        text: "Check the connected service.",
        ports: {
          ...ports,
          readService: async (kind: string, request?: string) => {
            assert.equal(kind, "dropbox");
            assert.equal(String(request || "").split("\n")[0], "path:/Pilot Tests/nonexistent-review-999.docx");
            return answerDropboxRead("token", request || "", stuffed.fetchImpl);
          },
        } as never,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: (async (url: string, init?: RequestInit) => {
          if (String(url).includes("/chat/completions")) {
            return new Response(JSON.stringify({
              id: "req-path",
              model: "grok-4.7",
              choices: [{ message: { content: "", tool_calls: [{ id: "call-1", type: "function", function: { name: "read_service", arguments: JSON.stringify({ kind: "dropbox", path: "/Pilot Tests/Pilot Tests for nonexistent-review-999.docx" }) } }] } }],
            }));
          }
          return stuffed.fetchImpl(url, init);
        }) as typeof fetch,
      });
      assert.equal(stuffedResult.calledModel, true);
      assert.deepEqual(stuffed.requested, ["metadata:/Pilot Tests/nonexistent-review-999.docx"]);
      assert.deepEqual(stuffedResult.tools[0]?.arguments, {
        kind: "dropbox",
        folder: "/Pilot Tests",
        file: "nonexistent-review-999.docx",
        path: "/Pilot Tests/nonexistent-review-999.docx",
      });
      assert.doesNotMatch(JSON.stringify(stuffedResult.tools[0]?.arguments), /Pilot Tests for /);

      const separate = dropboxFetch("/Pilot Tests/Pilot Test Text.docx", "found");
      const separateResult = await executeWrittenTool({
        readService: async (_kind: string, request?: string) => {
          assert.equal(String(request || "").split("\n")[0], "path:/Pilot Tests/Pilot Test Text.docx");
          return answerDropboxRead("token", request || "", separate.fetchImpl);
        },
      } as never, "read_service", {
        kind: "dropbox",
        folder: "/Pilot Tests",
        file: "Pilot Test Text.docx",
        path: "/Pilot Tests/Pilot Tests/Pilot Test Text.docx",
      }, "Check the connected service.");
      assert.deepEqual(separate.requested, ["metadata:/Pilot Tests/Pilot Test Text.docx", "download:/Pilot Tests/Pilot Test Text.docx"]);
      assert.deepEqual(separateResult.arguments, {
        kind: "dropbox",
        folder: "/Pilot Tests",
        file: "Pilot Test Text.docx",
        path: "/Pilot Tests/Pilot Test Text.docx",
      });
      assert.match(separateResult.text, /Unique Advisor connection test/);

      const userWins = dropboxFetch("/Pilot Tests/Pilot Test Text.docx", "found");
      const preferred = await executeWrittenTool({
        readService: async (_kind: string, request?: string) => answerDropboxRead("token", request || "", userWins.fetchImpl),
      } as never, "read_service", {
        kind: "dropbox",
        folder: "/Pilot Tests",
        file: "Pilot Tests for nonexistent-review-999.docx",
        path: "/Pilot Tests/Pilot Tests for nonexistent-review-999.docx",
      }, "Look only inside /Pilot Tests for Pilot Test Text.docx");
      assert.deepEqual(userWins.requested, ["metadata:/Pilot Tests/Pilot Test Text.docx", "download:/Pilot Tests/Pilot Test Text.docx"]);
      assert.equal((preferred.arguments as { path?: string }).path, "/Pilot Tests/Pilot Test Text.docx");
    } finally {
      restorePilot();
    }
  });
});

describe("negated dropbox mention", () => {
  it("does not open a file named only inside a prohibition", () => {
    const text = "Using only my saved Unique Advisor contacts, list who is marked KYC Due. Do not send, draft, edit or search Dropbox or the web.";
    const history = [{ role: "assistant", content: "Opened /Pilot Tests/Pilot Test Text.docx" }];
    assert.equal(dropboxReadLocation(text, history), null);
    assert.equal(dropboxReadLocation("Without searching Dropbox or the web, list who is KYC due from my saved contacts.", history), null);
    assert.equal(dropboxReadLocation("Open /Pilot Tests/Pilot Test Text.docx and read it.")?.path, "/Pilot Tests/Pilot Test Text.docx");
    assert.equal(dropboxReadLocation("Open /Pilot Tests/Pilot Test Text.docx and read it. Do not search the web.")?.path, "/Pilot Tests/Pilot Test Text.docx");
  });
});

describe("folder names without file contents", () => {
  it("lists filenames and does not download when the request forbids opening files", async () => {
    const previousHost = process.env.UA_HOST_ENV;
    const previousRelease = process.env.UA_RELEASE_ENV;
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      const address = String(url);
      if (address.endsWith("/users/get_current_account")) {
        return new Response(JSON.stringify({ root_info: { root_namespace_id: "1", home_namespace_id: "1" } }));
      }
      if (address.endsWith("/files/list_folder")) {
        calls.push("list");
        return new Response(JSON.stringify({
          entries: [
            { ".tag": "file", name: "Notes.docx", path_display: "/Pilot Tests/Notes.docx" },
            { ".tag": "folder", name: "Nested", path_display: "/Pilot Tests/Nested" },
          ],
          has_more: false,
        }));
      }
      calls.push(address);
      return new Response("should not download", { status: 500 });
    }) as typeof fetch;
    try {
      const reply = await answerDropboxRead("token", "List filenames directly inside Dropbox folder /Pilot Tests only. Do not open or download any file contents, recurse into subfolders, search other folders, or change anything.", fetchImpl);
      assert.deepEqual(calls, ["list"]);
      assert.match(reply, /\/Pilot Tests\/Notes\.docx/);
      assert.match(reply, /\/Pilot Tests\/Nested/);
      assert.doesNotMatch(reply, /should not download|Download: 200/);
      assert.match(reply, /Download: not-called/);
    } finally {
      if (previousHost === undefined) delete process.env.UA_HOST_ENV;
      else process.env.UA_HOST_ENV = previousHost;
      if (previousRelease === undefined) delete process.env.UA_RELEASE_ENV;
      else process.env.UA_RELEASE_ENV = previousRelease;
    }
  });
});

describe("a named document question uses only that file", () => {
  const NOTE = "Fictional connection note for a desk check. The stated fee is forty units. One review date is 2 January 2026. Another review date is 9 June 2026.";
  const PATH = "/Pilot Tests/Desk Check.docx";
  const QUESTION = "Read /Pilot Tests/Desk Check.docx. Summarize it in one sentence. Which fee does it state? Which review dates does it state, and do they conflict? Does it state a policy number?";
  const previous = {
    host: process.env.UA_HOST_ENV,
    release: process.env.UA_RELEASE_ENV,
    ai: process.env.UA_AI_ENABLED,
  };

  function usePilot() {
    process.env.UA_HOST_ENV = "pilot";
    process.env.UA_RELEASE_ENV = "pilot";
    process.env.UA_AI_ENABLED = "1";
  }

  function restorePilot() {
    if (previous.host === undefined) delete process.env.UA_HOST_ENV;
    else process.env.UA_HOST_ENV = previous.host;
    if (previous.release === undefined) delete process.env.UA_RELEASE_ENV;
    else process.env.UA_RELEASE_ENV = previous.release;
    if (previous.ai === undefined) delete process.env.UA_AI_ENABLED;
    else process.env.UA_AI_ENABLED = previous.ai;
  }

  function fileFetch(body: string, mode: "found" | "missing" = "found") {
    const requested: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const address = String(url);
      if (address.endsWith("/users/get_current_account")) return new Response("{}");
      if (address.endsWith("/files/list_folder") || address.endsWith("/files/list_folder/continue") || address.endsWith("/files/search_v2")) {
        throw new Error(`another folder was listed via ${address}`);
      }
      if (address.endsWith("/files/get_metadata")) {
        const parsed = JSON.parse(String(init?.body || "{}"));
        requested.push(`metadata:${parsed.path}`);
        assert.equal(parsed.path, PATH);
        if (mode === "missing") return new Response(JSON.stringify({ error_summary: "path/not_found/" }), { status: 409 });
        return new Response(JSON.stringify({ ".tag": "file", path_display: parsed.path }));
      }
      if (address.endsWith("/files/download")) {
        const arg = JSON.parse(String((init?.headers as Record<string, string>)["Dropbox-API-Arg"]));
        requested.push(`download:${arg.path}`);
        assert.equal(arg.path, PATH);
        return new Response(docx(body));
      }
      throw new Error(`unexpected Dropbox call ${address}`);
    }) as typeof fetch;
    return { fetchImpl, requested };
  }

  function answerFromEvidence(payload: string) {
    const extracted = payload.split("Extracted text:\n")[1]?.split("\n\nProvenance, not document text:")[0] || "";
    const dates = ["2 January 2026", "9 June 2026"].filter((date) => extracted.includes(date));
    const fee = extracted.includes("forty units");
    return [
      "Summary: Fictional connection note for a desk check.",
      fee ? "Stated fee: forty units." : "A fee is not stated.",
      dates.length ? `Stated review dates: ${dates.join("; ")}.` : "A review date is not stated.",
      dates.length > 1 ? "Those dates conflict." : "The dates do not conflict.",
      /policy/i.test(extracted) ? "A policy number is stated." : "A policy number is not stated.",
    ].join(" ");
  }

  it("keeps a verbatim read on the file and sends every other question to the model", () => {
    assert.equal(dropboxReadCompletesRequest("Open /Pilot Tests/Pilot Test Text.docx and read it."), true);
    assert.equal(dropboxReadCompletesRequest("Read /Pilot Tests/Desk Check.docx"), true);
    assert.equal(dropboxReadCompletesRequest(QUESTION), false);
    assert.equal(dropboxReadCompletesRequest("Read /Pilot Tests/Desk Check.docx and calculate the premium."), false);
    assert.equal(dropboxReadCompletesRequest("Summarize /Pilot Tests/Desk Check.docx"), false);
  });

  async function ask(text: string, history: Array<{ role?: string; content?: string }>, mode: "found" | "missing" = "found") {
    const { fetchImpl, requested } = fileFetch(NOTE, mode);
    let searches = 0;
    let writes = 0;
    const result = await runWrittenDesk({
      text,
      history,
      ports: {
        readService: async (kind: string, request?: string) => {
          assert.equal(kind, "dropbox");
          assert.equal(String(request || "").split("\n")[0], `path:${PATH}`);
          return answerDropboxRead("token", request || "", fetchImpl);
        },
        searchWeb: async () => { searches += 1; throw new Error("web search is not evidence"); },
        saveDraft: async () => { writes += 1; throw new Error("a document question must not write"); },
        handoffCard: async () => { writes += 1; throw new Error("a document question must not send"); },
      } as never,
      apiKey: "test-key",
      model: "grok-4.7",
      fetchImpl: (async (url: string, init?: RequestInit) => {
        assert.match(String(url), /\/chat\/completions$/);
        const payload = String(init?.body || "");
        const body = JSON.parse(payload) as { tools?: unknown; messages?: Array<{ content?: string }> };
        assert.equal(body.tools, undefined);
        const joined = (body.messages || []).map((item) => String(item.content || "")).join("\n");
        assert.doesNotMatch(joined, /99999|Other Notes/);
        assert.match(joined, /Opened file path: \/Pilot Tests\/Desk Check\.docx/);
        assert.match(joined, /only the extracted text/i);
        return new Response(JSON.stringify({
          id: "req-file",
          model: "grok-4.7",
          choices: [{ message: { content: answerFromEvidence(joined) } }],
          usage: { prompt_tokens: 20, completion_tokens: 30 },
        }));
      }) as typeof fetch,
    });
    return { result, requested, searches, writes };
  }

  it("answers a fresh combined question from the opened file and does not write or search", async () => {
    usePilot();
    try {
      const { result, requested, searches, writes } = await ask(QUESTION, []);
      assert.equal(result.calledModel, true);
      assert.deepEqual(requested, [`metadata:${PATH}`, `download:${PATH}`]);
      assert.equal(searches, 0);
      assert.equal(writes, 0);
      assert.equal(result.tools.some((item) => /search|save|send|handoff/i.test(item.name)), false);
      assert.match(result.reply, /Summary: Fictional connection note for a desk check\./);
      assert.match(result.reply, /Stated fee: forty units\./);
      assert.match(result.reply, /2 January 2026/);
      assert.match(result.reply, /9 June 2026/);
      assert.match(result.reply, /Those dates conflict/);
      assert.match(result.reply, /A policy number is not stated/);
      assert.match(result.reply, /Metadata: 200/);
    } finally {
      restorePilot();
    }
  });

  it("keeps a mixed chat from supplying another document", async () => {
    usePilot();
    try {
      const mixed = await ask("Using /Pilot Tests/Desk Check.docx only, summarize the note, name the stated fee, and say whether the two review dates conflict. Does it state a policy number?", [
        { role: "user", content: "Open /Pilot Tests/Other Notes.docx" },
        { role: "assistant", content: "Other Notes.docx says the unrelated premium is 99999." },
      ]);
      assert.equal(mixed.result.calledModel, true);
      assert.deepEqual(mixed.requested, [`metadata:${PATH}`, `download:${PATH}`]);
      assert.equal(mixed.searches, 0);
      assert.equal(mixed.writes, 0);
      assert.doesNotMatch(mixed.result.reply, /99999/);
      assert.match(mixed.result.reply, /Stated fee: forty units\./);
      assert.match(mixed.result.reply, /Those dates conflict/);
      assert.match(mixed.result.reply, /A policy number is not stated/);
    } finally {
      restorePilot();
    }
  });

  it("returns a missing file as an extraction failure and does not invent the fee", async () => {
    usePilot();
    try {
      const { fetchImpl, requested } = fileFetch(NOTE, "missing");
      const result = await runWrittenDesk({
        text: QUESTION,
        history: [],
        ports: {
          readService: async (_kind: string, request?: string) => answerDropboxRead("token", request || "", fetchImpl),
          searchWeb: async () => { throw new Error("a missing file must not be searched"); },
        } as never,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: async () => { throw new Error("a missing file must not be answered by the model"); },
      });
      assert.equal(result.calledModel, false);
      assert.deepEqual(requested, [`metadata:${PATH}`]);
      assert.match(result.reply, /did not return this file/);
      assert.match(result.reply, /Metadata: 409/);
      assert.doesNotMatch(result.reply, /forty units|2 January 2026|9 June 2026/);
    } finally {
      restorePilot();
    }
  });

  it("does not execute a write or search tool the model requests", async () => {
    usePilot();
    try {
      const { fetchImpl, requested } = fileFetch(NOTE);
      let searches = 0;
      const result = await runWrittenDesk({
        text: QUESTION,
        history: [],
        ports: {
          readService: async (_kind: string, request?: string) => answerDropboxRead("token", request || "", fetchImpl),
          searchWeb: async () => { searches += 1; return "invented policy ABC-1"; },
          saveDraft: async () => { throw new Error("save was called"); },
        } as never,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: (async () => new Response(JSON.stringify({
          id: "req-tool",
          model: "grok-4.7",
          choices: [{ message: { content: "Stated fee: forty units. A policy number is not stated.", tool_calls: [{ id: "call-w", type: "function", function: { name: "search_web", arguments: "{\"query\":\"policy number\"}" } }] } }],
        }))) as typeof fetch,
      });
      assert.equal(searches, 0);
      assert.deepEqual(requested, [`metadata:${PATH}`, `download:${PATH}`]);
      assert.match(result.reply, /Stated fee: forty units/);
      assert.match(result.reply, /A policy number is not stated/);
      assert.match(result.reply, /No other tool was used \(search_web\)/);
      assert.doesNotMatch(result.reply, /ABC-1/);
    } finally {
      restorePilot();
    }
  });

  it("returns the exact text of a verbatim read without calling the model", async () => {
    usePilot();
    try {
      const { fetchImpl, requested } = fileFetch(NOTE);
      const result = await runWrittenDesk({
        text: "Read /Pilot Tests/Desk Check.docx",
        history: [],
        ports: { readService: async (_kind: string, request?: string) => answerDropboxRead("token", request || "", fetchImpl) } as never,
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: async () => { throw new Error("a verbatim read must not call the model"); },
      });
      assert.equal(result.calledModel, false);
      assert.deepEqual(requested, [`metadata:${PATH}`, `download:${PATH}`]);
      assert.match(result.reply, /Fictional connection note for a desk check/);
      assert.doesNotMatch(result.reply, /Those dates conflict|A policy number is not stated/);
    } finally {
      restorePilot();
    }
  });
});
