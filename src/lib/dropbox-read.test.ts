import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { describe, it } from "node:test";
import { answerDropboxRead, docxPlainText, downloadDropboxText, findDropboxFolder, listDropboxPath } from "./dropbox-read.ts";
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
