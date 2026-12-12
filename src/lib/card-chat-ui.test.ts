import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rolldown } from "rolldown";
import { chromium, type Page } from "playwright";
import { readFileSync } from "node:fs";
import { dispatchTypedAdvisor, executeWrittenTool, runWrittenDesk, type WrittenPorts } from "./agent/written-desk.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const deskSource = readFileSync(join(root, "src/components/assistant-desk.tsx"), "utf8");

function cardPorts(image = "/api/cards/4?v=2"): WrittenPorts {
  return {
    designs: [],
    async getDraft() { return null; },
    async saveDraft() { throw new Error("a card preview must not save a newsletter"); },
    async listCards() {
      return [
        { title: "Birthday Wishes", message: "Dear [Contact Name],\n\nWishing you a good year ahead.", image: "/cards/birthday.jpg" },
        { title: "Thank You", message: "Dear [Contact Name],\n\nThank you for the introduction.", image: "/cards/thankyou.jpg" },
        { title: "Season's Greetings", message: "Dear [Contact Name],\n\nWishing you a peaceful season.", image },
      ];
    },
    async listContacts() {
      return [
        { name: "Avery Sample", email: "avery@example.invalid", tags: "" },
        { name: "Riley Sample", email: "riley@example.invalid", tags: "" },
      ];
    },
    async brand() {
      return {
        photo: "data:image/png;base64,aaaa",
        photoOnCard: true,
        photoOnNewsletter: false,
        photoOnLetter: false,
        name: "Masoud Zangeneh",
        editorName: "Fixture Advisor",
        title: "Financial Advisor",
        phone: "647-555-0101",
        email: "desk@example.invalid",
        company: "Example Practice",
        website: "https://example.invalid",
      };
    },
  };
}

function answer(payload: unknown) {
  return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
}

describe("signed-in chat card artwork", () => {
  it("renders artwork in the chat document and keeps paths, emails, and profile lines out of the reply", async () => {
    assert.match(deskSource, /ChatCardSheet/);
    assert.match(readFileSync(join(root, "src/components/chat-card-sheet.tsx"), "utf8"), /data-card-sheet/);
    const singleAsk = "Show Avery Sample the Season's Greetings card. Do not email it.";
    const single = await dispatchTypedAdvisor({
      text: singleAsk,
      ports: cardPorts(),
      fetchImpl: async () => { throw new Error("a single card preview must not call the model"); },
    });
    assert.equal(single.calledModel, false);
    assert.equal(single.actions.length, 1);
    assert.match(single.actions[0]?.previewHtml || "", /data-card-art="yes"/);
    assert.match(single.actions[0]?.previewHtml || "", /<tr><td><img/);
    assert.match(single.actions[0]?.previewHtml || "", /\/api\/cards\/4\?v=2/);
    assert.match(single.reply, /Season's Greetings card template for Avery Sample/);
    assert.match(single.reply, /Nothing was sent/);
    assert.doesNotMatch(single.reply, /\/api\/cards\/|\/cards\/|avery@example\.invalid|Recipient email|Financial Advisor|647-555-0101|desk@example\.invalid|profile display name/i);

    const bare = await executeWrittenTool(cardPorts(""), "preview_card", { cardTitle: "Season's Greetings", recipient: "Avery Sample" }, "Show Avery Sample the Season's Greetings card. Do not email it.");
    assert.match(bare.preview?.previewHtml || "", /data-card-art="missing"/);
    assert.match(bare.preview?.previewHtml || "", /No artwork is stored for this card/);
    assert.doesNotMatch(bare.preview?.previewHtml || "", /data-card-art="yes"/);
    assert.doesNotMatch(bare.text, /\/api\/cards\/|avery@example\.invalid|Recipient email/i);

    const previous = process.env.UA_AI_ENABLED;
    process.env.UA_AI_ENABLED = "1";
    let step = 0;
    let pair: Awaited<ReturnType<typeof runWrittenDesk>>;
    try {
      pair = await runWrittenDesk({
        text: "Show Avery Sample the Birthday Wishes card and Riley Sample the Thank You card. Do not email either.",
        ports: cardPorts(),
        apiKey: "test-key",
        model: "grok-4.7",
        fetchImpl: async () => {
          step += 1;
          if (step === 1) {
            return answer({
              id: "req-pair",
              model: "grok-4.7",
              choices: [{ message: { content: "", tool_calls: [
                { id: "a", type: "function", function: { name: "preview_card", arguments: JSON.stringify({ cardTitle: "Birthday Wishes", recipient: "Avery Sample" }) } },
                { id: "b", type: "function", function: { name: "preview_card", arguments: JSON.stringify({ cardTitle: "Thank You", recipient: "Riley Sample" }) } },
              ] } }],
            });
          }
          return answer({
            id: "req-pair-done",
            model: "grok-4.7",
            choices: [{ message: { content: "Both cards are below.\nDesign: Birthday Wishes · /cards/birthday.jpg\nRecipient email: avery@example.invalid\nThe profile display name remains Masoud Zangeneh.\nNothing was sent." } }],
          });
        },
      });
    } finally {
      if (previous === undefined) delete process.env.UA_AI_ENABLED;
      else process.env.UA_AI_ENABLED = previous;
    }
    assert.equal(pair.actions.length, 2);
    assert.match(pair.actions[0]?.previewHtml || "", /\/cards\/birthday\.jpg/);
    assert.match(pair.actions[1]?.previewHtml || "", /\/cards\/thankyou\.jpg/);
    assert.match(pair.reply, /Nothing was sent/);
    assert.doesNotMatch(pair.reply, /\/cards\/|avery@example\.invalid|Recipient email|profile display name/i);

    const dir = await mkdtemp(join(tmpdir(), "ua-card-chat-"));
    const bundleFile = join(root, "node_modules/.cache/card-chat-sheet.mjs");
    await mkdir(dirname(bundleFile), { recursive: true });
    const bundle = await rolldown({
      input: join(root, "src/components/chat-card-sheet.tsx"),
      platform: "node",
      external: ["react", "react/jsx-runtime", "react-dom", "react-dom/server"],
      resolve: { alias: { "@": join(root, "src") } },
    });
    try {
      await bundle.write({ file: bundleFile, format: "esm" });
      const dropped = await import(pathToFileURL(bundleFile).href + `?t=${Date.now()}`);
      const require = createRequire(join(root, "package.json"));
      const React = require("react");
      const { renderToStaticMarkup } = require("react-dom/server");
      const sheet = (html?: string, image?: string) => renderToStaticMarkup(React.createElement(dropped.ChatCardSheet, { html, image }));
      const singleSheet = sheet(single.actions[0]?.previewHtml, single.actions[0]?.previewImage);
      const first = sheet(pair.actions[0]?.previewHtml, pair.actions[0]?.previewImage);
      const second = sheet(pair.actions[1]?.previewHtml, pair.actions[1]?.previewImage);
      const missing = sheet(bare.preview?.previewHtml, "");
      assert.match(singleSheet, /data-card-sheet="yes"/);
      assert.match(singleSheet, /data-card-art="yes"/);
      assert.match(missing, /data-card-art="missing"/);
      assert.doesNotMatch(missing, /data-card-art="yes"/);
      const pageHtml = `<!DOCTYPE html><html><body><div id="ai-assistant-chat"><div class="ua-assist-log"><p data-reply>${single.reply.replace(/[&<>]/g, (char) => char === "&" ? "&" : char === "<" ? "<" : ">")}</p>${singleSheet}<div data-pair>${first}${second}</div>${missing}</div></div></body></html>`;
      await writeFile(join(dir, "chat.html"), pageHtml);
      const birthday = await readFile(join(root, "public/cards/birthday.jpg"));
      const thankyou = await readFile(join(root, "public/cards/thankyou.jpg"));
      const server = createServer((req, res) => {
        const path = String(req.url || "").split("?")[0];
        if (path === "/chat.html") {
          res.setHeader("content-type", "text/html");
          res.end(pageHtml);
          return;
        }
        const file = path === "/cards/birthday.jpg" || path === "/api/cards/4" ? birthday : path === "/cards/thankyou.jpg" ? thankyou : null;
        if (!file) {
          res.statusCode = 404;
          res.end("missing");
          return;
        }
        res.setHeader("content-type", "image/jpeg");
        res.end(file);
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
      try {
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${port}/chat.html`, { waitUntil: "networkidle" });
        await painted(page);
        const seen = await page.evaluate(() => {
          const chat = document.querySelector("#ai-assistant-chat");
          const arts = [...document.querySelectorAll("#ai-assistant-chat img[data-card-art='yes']")].map((node) => {
            const img = node as HTMLImageElement;
            const table = img.closest("table");
            const bg = table ? getComputedStyle(table).backgroundColor : "";
            const cell = img.parentElement?.tagName || "";
            return {
              src: img.getAttribute("src") || "",
              width: img.naturalWidth,
              height: img.naturalHeight,
              cell,
              insideSheet: Boolean(img.closest("[data-card-sheet]")),
              insideChat: Boolean(chat?.contains(img)),
              white: bg === "rgb(255, 255, 255)",
            };
          });
          return {
            arts,
            reply: document.querySelector("[data-reply]")?.textContent || "",
            missing: document.querySelectorAll("[data-card-art='missing']").length,
            pair: [...document.querySelectorAll("[data-pair] img[data-card-art='yes']")].map((node) => node.getAttribute("src")),
          };
        });
        assert.equal(seen.arts.length, 3);
        assert.deepEqual(seen.pair, ["/cards/birthday.jpg", "/cards/thankyou.jpg"]);
        for (const art of seen.arts) {
          assert.equal(art.cell, "TD");
          assert.equal(art.insideSheet, true);
          assert.equal(art.insideChat, true);
          assert.equal(art.white, true);
          assert.ok(art.width > 100 && art.height > 100, art.src);
        }
        assert.match(seen.reply, /Nothing was sent/);
        assert.doesNotMatch(seen.reply, /\/api\/cards\/|avery@example\.invalid|Financial Advisor|647-555-0101/);
        assert.equal(seen.missing, 1);
      } finally {
        await browser.close();
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    } finally {
      await bundle.close();
      await rm(bundleFile, { force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });
});

async function painted(page: Page) {
  await page.waitForFunction(() => [...document.querySelectorAll("img[data-card-art='yes']")].every((node) => (node as HTMLImageElement).complete && (node as HTMLImageElement).naturalWidth > 0));
}
