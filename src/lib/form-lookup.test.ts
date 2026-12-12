import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  FORM_WEB_ASK,
  FORM_DROPBOX_ASK,
  FORM_SPEAK_MISS,
  FORM_SPEAK_FOUND,
  formSpeechLine,
  blockedReadNote,
  explainFormLookup,
  formWebPrompt,
  agreesToPendingFormSearch,
  clipDeskHistory,
  formRequestText,
  normalizedFormRequest,
  savedLibraryFormQuery,
  collapseSavedFormNotes,
  inspectSavedFormPage,
  isFormWebAgreement,
  libraryPageHrefs,
  linksForFormRequest,
  matchSavedFormLinks,
  pendingFormRequest,
  preferredSavedFormLinks,
  publicHttpsTarget,
  publicResultLinks,
  readApprovedUsefulLink,
  readPublicHttps,
  sameLibrarySite,
  savedLinkBlockedNote,
  declinedSavedLink,
  foundFormNote,
  formFileFromPages,
  pageWasMoved,
  officialFormWebSearch,
  searchPublicFormPages,
  pickLinkedForm,
  isJunkResult,
  searchOpenWeb,
  inspectCitedForm,
  formFactsFromText,
  pickReportedLinks,
  withDropboxSaveAsk,
  formFolderRequest,
  fileFormInDropbox,
  withSearchUrls,
  withPendingForm,
  verifySavedDocument,
  stripUnopenedFormLinks,
  webSearchBlockedNote,
} from "./form-lookup.ts";
import { chooseForm, formsFromPage, unclearFormAsk } from "./desk-workflows.ts";
import { isFormAsk } from "./advisor-intent.ts";
import { asksContactRecord, asksExplicitWebFormSearch } from "./delivery-audience.ts";
import { orchestrationControl } from "./orchestration.ts";
import { contentHoldKind } from "./workspace-policy.ts";

describe("useful links before the web", () => {
  it("asks to search the web only after a real miss and keeps the form on that question", () => {
    const prompt = formWebPrompt("find the change of beneficiary form");
    assert.match(prompt, new RegExp(FORM_WEB_ASK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(pendingFormRequest(prompt), "find the change of beneficiary form");
    assert.equal(isFormWebAgreement("yes", prompt), true);
    assert.equal(isFormWebAgreement("search online", prompt), true);
    assert.equal(isFormWebAgreement("Yes, search official Canadian provider websites only.", prompt), true);
    assert.equal(agreesToPendingFormSearch("yes", prompt), "find the change of beneficiary form");
    assert.equal(isFormWebAgreement("yes send the email", prompt), false);
    assert.equal(isFormWebAgreement("yes", "Just to confirm: send the card?"), false);
    assert.equal(formRequestText("Find Manulife Canada individual life insurance beneficiary-change form", "Manulife"), "Find Manulife Canada individual life insurance beneficiary-change form");
    assert.equal(formRequestText("yes", "Manulife Canada individual life insurance beneficiary-change form"), "Manulife Canada individual life insurance beneficiary-change form");
    const paraphrased = "The Empire Life change of owner form is not in Useful Links. The saved pages offered were Equitable Life Forms and Manulife Forms, not Empire Life.\nForm requested: i need change of owner form from empire life\nI have not searched online. Should I search official Canadian provider sites for that form?";
    assert.equal(agreesToPendingFormSearch("yes", paraphrased), "i need change of owner form from empire life");
    assert.equal(isFormWebAgreement("yes send it", paraphrased), false);
    const kept = withPendingForm("The Empire Life form is not in Useful Links.\nForm requested: i need change of owner form from empire life", [prompt]);
    assert.match(kept, new RegExp(FORM_WEB_ASK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(formSpeechLine(paraphrased), FORM_SPEAK_MISS);
    assert.equal(formSpeechLine(`Form file: https://www.empire.ca/docs/pdf/CI-C-0050-TransferOfOwnership-EN-web.pdf\n${FORM_DROPBOX_ASK}`), FORM_SPEAK_FOUND);
    assert.equal(formSpeechLine("The newsletter is ready."), "");
    const clean = [
      "find the change of beneficiary form",
      "Manulife Canada individual life insurance beneficiary-change form",
      "i need change of owner form from empire life",
      "i need change of beneficiary form from RBC life",
      "want an aviation questionnaire from BMO",
    ];
    for (const request of clean) {
      assert.equal(normalizedFormRequest(request), request);
      assert.equal(formWebPrompt(request), `${FORM_WEB_ASK}\nForm requested: ${request}`);
      assert.equal(formRequestText(request, "other"), request);
    }
  });

  it("stores one short form line for a useful-links instruction", () => {
    const instruction = "Use Useful Links only. Find the Manulife Canada individual life insurance beneficiary designation form. Do not search the web. If the library is empty, say so and ask permission before any online search. Search official websites only after I agree. Do not send anything.";
    const expected = "Manulife Canada individual life insurance beneficiary designation form";
    assert.equal(normalizedFormRequest(instruction), expected);
    assert.equal(formWebPrompt(instruction), `${FORM_WEB_ASK}\nForm requested: ${expected}`);
    assert.equal(formRequestText(instruction, "Manulife forms"), expected);
    assert.equal(formRequestText("yes", expected), expected);
    const stored = `${FORM_WEB_ASK}\nForm requested: ${instruction.slice(0, 180)}`;
    assert.equal(agreesToPendingFormSearch("yes", stored), expected);
    assert.equal(agreesToPendingFormSearch("Yes, search official websites only. Do not use any other source.", stored), expected);
    assert.equal(agreesToPendingFormSearch("Official sites only, yes. Do not send.", stored), expected);
    assert.equal(agreesToPendingFormSearch("Please search the official web only. Leave email drafts alone.", stored), expected);
    assert.equal(agreesToPendingFormSearch(instruction, stored), "");
    assert.equal(savedLibraryFormQuery(instruction), expected);
    const paraphrase = "Check Useful Links only for the Manulife Canada individual life insurance beneficiary designation form. Do not look online. If the library is empty, ask permission before any search. Official sites only after I agree. Do not send.";
    assert.equal(savedLibraryFormQuery(paraphrase), expected);
    assert.equal(savedLibraryFormQuery("Yes, search official websites only."), "");
    assert.equal(agreesToPendingFormSearch("do not search the web", stored), "");
    const asked = withPendingForm(
      `The Useful Links library is empty.\nMay I search official Manulife websites?\nForm requested: ${instruction.slice(0, 180)}`,
      [formWebPrompt(instruction)],
    );
    assert.equal((asked.match(/Form requested:/g) || []).length, 1);
    assert.equal((asked.match(/I could not find this form in Useful Links/g) || []).length, 1);
    assert.match(asked, new RegExp(`Form requested: ${expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(asked, /library is empty/);
    assert.doesNotMatch(asked, /May I search|Use Useful Links only|Do not search the web/);
  });

  it("matches a saved link without calling a miss an access failure", async () => {
    const links = [
      { label: "Equitable forms", url: "https://example.test/equitable" },
      { label: "Notes", url: "https://example.test/notes" },
    ];
    assert.equal(linksForFormRequest(links, "find the equitable beneficiary form").length, 1);
    const ivari = [
      { label: "Ivari Insurance Forms", url: "https://ivari.ca/resources/faq/forms-and-guides/" },
      { label: "Acceptance — ivari forms", url: "https://ivari.ca/resources/faq/forms-and-guides/" },
    ];
    assert.deepEqual(matchSavedFormLinks(ivari, "change of owner form from ivari life").map((link) => link.label), ["Ivari Insurance Forms"]);
    const libraries = [
      { label: "Equitable Life Forms", url: "https://advisor.equitable.ca/advisor/en/individual-insurance/forms" },
      { label: "Manulife Forms", url: "https://www.manulife.com/forms" },
    ];
    const rbc = "i need change of beneficiary form from RBC life";
    assert.deepEqual(matchSavedFormLinks(libraries, rbc), []);
    const rbcMiss = explainFormLookup({ links: libraries, request: rbc });
    assert.match(rbcMiss, /Would you like me to search online/);
    assert.match(rbcMiss, /Form requested: i need change of beneficiary form from RBC life/);
    assert.doesNotMatch(rbcMiss, /Equitable|671BCF|equitable\.ca/i);
    assert.deepEqual(matchSavedFormLinks([...libraries, { label: "RBC Insurance Forms", url: "https://www.rbcinsurance.com/forms" }], rbc).map((link) => link.label), ["RBC Insurance Forms"]);
    assert.deepEqual(matchSavedFormLinks(libraries, "change of beneficiary form from Sun Life"), []);
    assert.deepEqual(matchSavedFormLinks(libraries, "change of beneficiary form from Wawanesa"), []);
    assert.deepEqual(matchSavedFormLinks(libraries, "get an Equitable Life beneficiary form").map((link) => link.label), ["Equitable Life Forms"]);
    const assumption = "i need change of beneficiary form from assumption life";
    assert.deepEqual(matchSavedFormLinks([{ label: "Assumption Life", url: "https://www.assumption.ca/en/advisor-corner" }], assumption).map((link) => link.label), ["Assumption Life"]);
    assert.deepEqual(matchSavedFormLinks([{ label: "Assomption Vie", url: "https://www.assomption.ca/en/advisor-corner" }], assumption).map((link) => link.label), ["Assomption Vie"]);
    const aviation = "want an aviation questionnaire from BMO";
    const bmoPage = { label: "BMO Forms", url: "https://www.bmo.com/en-ca/main/insurance-advisors/forms-and-materials/" };
    const bmoAviation = { label: "Aviation Questionnaire", url: "https://www.bmoinsurance.com/advisor/forms/aviation-questionnaire.pdf" };
    const otherAviation = { label: "Equitable Aviation Questionnaire", url: "https://advisor.equitable.ca/forms/aviation-questionnaire.pdf" };
    assert.deepEqual(matchSavedFormLinks([bmoPage, bmoAviation, otherAviation], aviation).map((link) => link.label), ["Aviation Questionnaire"]);
    assert.deepEqual(matchSavedFormLinks([bmoPage, { label: "Aviation Questionnaire", url: "https://files.example/aviation-questionnaire.pdf" }, otherAviation], aviation).map((link) => link.label), ["Aviation Questionnaire"]);
    assert.equal(formRequestText(aviation, "BMO forms"), aviation);
    assert.deepEqual(preferredSavedFormLinks([bmoPage, { label: "BMO Aviation Questionnaire 138E", url: "https://www.bmoinsurance.com/advisor/files/aviation-questionnaire-138e.pdf" }, otherAviation], aviation).map((link) => link.label), ["BMO Aviation Questionnaire 138E"]);
    let opened = false;
    const refused = await inspectSavedFormPage(rbc, libraries[0], (async () => {
      opened = true;
      return new Response("%PDF-1.4 form", { status: 200, headers: { "content-type": "application/pdf" } });
    }) as typeof fetch, async () => ["203.0.113.10"]);
    assert.equal(opened, false);
    assert.match(refused, /Would you like me to search online/);
    assert.match(refused, /Form requested: i need change of beneficiary form from RBC life/);
    assert.doesNotMatch(refused, /Equitable|671BCF|Form file:/i);
    assert.match(blockedReadNote(), /not treated as not found/);
    assert.match(webSearchBlockedNote(), /was not searched/);
    const blocked = explainFormLookup({
      links,
      request: "get an Equitable Life beneficiary form and save it in Dropbox",
      page: { ok: false, blocked: true },
    });
    assert.match(blocked, /Equitable forms/);
    assert.match(blocked, /https:\/\/example\.test\/equitable/);
    assert.match(blocked, /access limit/);
    assert.doesNotMatch(blocked, /could not find this form/);
    const miss = explainFormLookup({ links: [{ label: "Notes", url: "https://example.test/notes" }], request: "find the equitable beneficiary form" });
    assert.match(miss, /Would you like me to search online/);
    assert.match(savedLinkBlockedNote("Equitable forms", "https://example.test/equitable"), /not a missing form/);
    const ask = "get an Equitable Life beneficiary form, fill with fictional Avery Example info and save in Dropbox";
    assert.equal(isFormAsk(ask), true);
    assert.equal(contentHoldKind(ask), "form");
  });

  it("rejects private and non-https addresses and does not fetch while outbound is blocked", async () => {
    assert.equal(publicHttpsTarget("http://example.com/form").ok, false);
    assert.equal(publicHttpsTarget("https://127.0.0.1/form").ok, false);
    assert.equal(publicHttpsTarget("https://169.254.169.254/latest").ok, false);
    assert.equal(publicHttpsTarget("https://10.1.1.1/form").ok, false);
    assert.equal(publicHttpsTarget("https://forms.example.com/life.pdf").ok, true);
    assert.equal(publicHttpsTarget("https://2130706433/form").ok, false);
    assert.equal(publicHttpsTarget("https://127.0.1/form").ok, false);
    const previous = process.env.UA_OUTBOUND_BLOCK;
    process.env.UA_OUTBOUND_BLOCK = "1";
    let called = false;
    const blocked = await readPublicHttps("https://forms.example.com/life.pdf", (() => {
      called = true;
      return Promise.resolve(new Response("no"));
    }) as typeof fetch);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.blocked, true);
    assert.equal(called, false);
    const searched = await searchPublicFormPages("change of beneficiary form", (() => {
      called = true;
      return Promise.resolve(new Response("no"));
    }) as typeof fetch);
    assert.match(searched, /was not searched/);
    assert.equal(called, false);
    if (previous === undefined) delete process.env.UA_OUTBOUND_BLOCK;
    else process.env.UA_OUTBOUND_BLOCK = previous;
    const links = publicResultLinks('<a href="https://html.duckduckgo.com/l/?uddg=https%3A%2F%2Fforms.example.com%2Flife.pdf">Life form</a><a href="https://127.0.0.1/secret">Secret</a>');
    assert.deepEqual(links, [{ title: "Life form", href: "https://forms.example.com/life.pdf" }]);
  });

  it("reads an approved Useful Link while outbound stays blocked, and rejects private redirects", async () => {
    const previousBlock = process.env.UA_OUTBOUND_BLOCK;
    const previousRelease = process.env.UA_RELEASE_ENV;
    process.env.UA_OUTBOUND_BLOCK = "1";
    process.env.UA_RELEASE_ENV = "staging";
    const html = `<tr><td scope="row">0671BCF</td><td></td><td><a href="/advisor/getattachment/671BCF.pdf" class="f6 font-weight-bold">Beneficiary Change Request Form <span class="sr-only">File</span></a><br /><span>A digital version of this form is available on the Beneficiary tab</span></td><td><a href="/advisor/getattachment/671BCF-FR.pdf" class="f6 advisor-form-lang">FR</a></td></tr><tr><td scope="row">0594</td><td><a href="/advisor/getattachment/594.pdf" class="f6 font-weight-bold">Business Information Form <span class="sr-only">File</span></a></td></tr>`;
    const publicLookup = async () => ["203.0.113.10"];
    let calls: string[] = [];
    const opened = await readApprovedUsefulLink("https://advisor.example.com/forms", (async (url: string | URL) => {
      calls.push(String(url));
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch, publicLookup);
    assert.equal(opened.ok, true);
    if (opened.ok) {
      const forms = formsFromPage(opened.text, opened.finalUrl);
      const choice = chooseForm(forms, "find a change of beneficiary form from equitable and show me here");
      assert.equal(choice.kind, "one");
      if (choice.kind === "one") {
        assert.equal(choice.form.title, "Beneficiary Change Request Form (0671BCF)");
        assert.equal(choice.form.href, "https://advisor.example.com/advisor/getattachment/671BCF.pdf");
      }
    }
    const checked = await verifySavedDocument("https://advisor.example.com/advisor/getattachment/671BCF.pdf", (async () => new Response(null, { status: 200, headers: { "content-type": "application/pdf" } })) as typeof fetch, publicLookup);
    assert.equal(checked.ok, true);
    calls = [];
    const redirected = await readApprovedUsefulLink("https://advisor.example.com/forms", (async (url: string | URL) => {
      calls.push(String(url));
      return new Response(null, { status: 302, headers: { location: "https://10.1.1.1/secret" } });
    }) as typeof fetch, publicLookup);
    assert.equal(redirected.ok, false);
    if (!redirected.ok) assert.match("access" in redirected ? redirected.access : "", /private network/);
    assert.deepEqual(calls, ["https://advisor.example.com/forms"]);
    const searched = await searchPublicFormPages("change of beneficiary", (() => Promise.resolve(new Response("no"))) as typeof fetch);
    assert.match(searched, /was not searched/);
    assert.equal(sameLibrarySite("https://advisor.example.com/forms", "https://cdn.example.com/file.pdf"), false);
    assert.equal(publicHttpsTarget("https://user:secret@advisor.example.com/forms").ok, false);
    if (previousBlock === undefined) delete process.env.UA_OUTBOUND_BLOCK;
    else process.env.UA_OUTBOUND_BLOCK = previousBlock;
    if (previousRelease === undefined) delete process.env.UA_RELEASE_ENV;
    else process.env.UA_RELEASE_ENV = previousRelease;
  });
});

describe("explicit provider form web search", () => {
  const manulife = "Search the web for Manulife Canada’s official individual life insurance beneficiary-change form. Do not use the saved Equitable link. Return the official form link and the source page where you found it. If web search is unavailable, say so.";
  const samples = [
    manulife,
    "Look online for Sun Life's change of beneficiary form. Do not use a saved link.",
    "Find the official Canada Life beneficiary form on the web and give me the source page.",
    "Search the internet for the iA Financial individual life beneficiary-change form.",
  ];

  it("does not treat a provider form search as a contact lookup", () => {
    for (const line of samples) {
      assert.equal(asksExplicitWebFormSearch(line), true, line);
      assert.equal(asksContactRecord(line), false, line);
      assert.equal(isFormAsk(line), true, line);
      assert.equal(contentHoldKind(line), "form", line);
      assert.equal(orchestrationControl(line).conversational, false, line);
      assert.equal(orchestrationControl(line).desk, true, line);
    }
    assert.equal(asksExplicitWebFormSearch("Do not search the web for the Manulife form."), false);
    assert.equal(asksContactRecord("Show the saved contact record for Casey Sample, including email and phone."), true);
    assert.equal(declinedSavedLink(manulife, "Equitable forms"), true);
    assert.equal(declinedSavedLink(manulife, "Manulife forms"), false);
    assert.doesNotMatch(foundFormNote("Equitable forms", "https://example.test/eq", "Beneficiary"), /verified/);
    assert.match(foundFormNote("Equitable forms", "https://example.test/eq", "Beneficiary", true), /stored Useful Link/);
    assert.match(foundFormNote("Equitable forms", "https://example.test/eq", "Beneficiary", true), /not a new web search/);
  });

  it("reports a blocked web search instead of a saved link or a contact", async () => {
    const previous = process.env.UA_RELEASE_ENV;
    process.env.UA_RELEASE_ENV = "staging";
    let called = false;
    const reply = await officialFormWebSearch(manulife, (() => {
      called = true;
      return Promise.resolve(new Response("no"));
    }) as typeof fetch);
    assert.equal(called, false);
    assert.match(reply, /Web search is unavailable/);
    assert.match(reply, /was not searched/);
    assert.doesNotMatch(reply, /contacts table/);
    assert.doesNotMatch(reply, /Equitable/);
    const follow = await officialFormWebSearch("yes, search the web", (() => Promise.resolve(new Response("no"))) as typeof fetch);
    assert.equal(follow, "");
    if (previous === undefined) delete process.env.UA_RELEASE_ENV;
    else process.env.UA_RELEASE_ENV = previous;
  });
});

describe("official provider search", () => {
  const query = "Manulife individual life insurance beneficiary-change form. Search official Canadian provider websites only.";
  const pdf = "https://www.manulife.com/content/dam/consumer-portal/documents/en/forms/retail/NN0283.pdf";
  const source = "https://www.manulife.com/ca/en/personal/support/faq/how-to-change-a-beneficiary";
  const citations = [
    pdf,
    "https://www.manulife.com/content/dam/consumer-portal/documents/fr/forms/retail/NN0283.pdf",
    "https://advisor.manulife.ca/content/dam/manulife-advisor-portal/documents/en/forms/insurance/policy-service/manulife-insurance-beneficiary-designation-nn1001e.pdf",
    "https://www.manulife.com/content/dam/manulife-com/ca/personal/customer-support-and-self-service/forms/group-benefits/GL1435.pdf",
    source,
    "https://en.wikipedia.org/wiki/Manulife",
    "https://www.manulife.com/",
  ];

  it("keeps the official individual form and its source page, and drops other sites", () => {
    const picked = pickReportedLinks(query, citations.map((href) => ({ title: href, href })));
    assert.equal(picked.kind, "form");
    assert.deepEqual(picked.links.map((link) => link.href), [pdf, source]);
    const note = "The public search did not open (403). No form was returned.";
    const tool = `Provenance: public web search just now.\nForm file: ${pdf}\nSource page: ${source}\nNothing was invented.`;
    assert.equal(withSearchUrls(note, [tool]).includes(pdf), true);
    assert.equal(withSearchUrls(note, [tool]).includes("did not open"), false);
    const invented = `Form file: https://www.manulife.com/content/dam/manulife-com/ca/personal/customer-support-and-self-service/forms/insurance/retail/NN0283.pdf`;
    assert.equal(withSearchUrls(invented, [tool]).includes("manulife-com"), false);
    assert.match(withSearchUrls(invented, [tool]), new RegExp(pdf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  it("uses cited pages when the search engine answers 403", async () => {
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    const calls: string[] = [];
    const reply = await searchOpenWeb(query, (async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      calls.push(href);
      if (href.includes("api.x.ai")) {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("authorization"), "Bearer test-key");
        return new Response(JSON.stringify({
          output: [{ content: [{ annotations: citations.map((item) => ({ type: "url_citation", url: item, title: "1" })) }] }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (href === source) return new Response(`<html><a href="${pdf}">How to change a beneficiary</a></html>`, { status: 200, headers: { "content-type": "text/html" } });
      if (href === pdf) return new Response("%PDF-1.4\nNN0283E (09/2025)\nLife policies except Synergy\nChange of Beneficiary\n", { status: 200, headers: { "content-type": "application/pdf" } });
      return new Response("no", { status: 403, headers: { "content-type": "text/html" } });
    }) as typeof fetch);
    assert.equal(calls.some((href) => href.includes("duckduckgo")), false);
    assert.match(reply, new RegExp(`Form file: ${pdf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(reply, /how-to-change-a-beneficiary/);
    assert.match(reply, /HTTP status: 200/);
    assert.match(reply, /Content-Type: application\/pdf/);
    assert.match(reply, /Form number: NN0283E \(09\/2025\)/);
    assert.match(reply, /Product scope: Life policies except Synergy/);
    assert.match(reply, /Title: Change of Beneficiary/);
    assert.match(reply, /save this form in Dropbox/);
    assert.match(reply, /Nothing has been saved/);
    assert.doesNotMatch(reply, /wikipedia|GL1435|advisor\.manulife|did not open \(403\)|manulife-com/);
    assert.match(reply, /Nothing was invented/);
    if (previous === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previous;
  });

  it("falls through a refused citation search to the next public results", async () => {
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    const reply = await searchOpenWeb(query, (async (url: string | URL) => {
      const href = String(url);
      if (href.includes("api.x.ai") || href.includes("duckduckgo")) return new Response("no", { status: 403, headers: { "content-type": "text/html" } });
      if (href.includes("bing.com")) {
        return new Response(`<rss><channel><item><title>How to change a beneficiary</title><link>https://www.manulife.ca/personal/support/faq/how-to-change-a-beneficiary.html</link></item><item><title>Wiki</title><link>https://en.wikipedia.org/wiki/Manulife</link></item></channel></rss>`, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      return new Response("no", { status: 500 });
    }) as typeof fetch);
    assert.match(reply, /Provenance:/);
    assert.match(reply, /manulife\.ca\/personal\/support\/faq\/how-to-change-a-beneficiary/);
    assert.match(reply, /Source page:/);
    assert.match(reply, /None of these pages is the form file/);
    assert.doesNotMatch(reply, /Form file:/);
    assert.doesNotMatch(reply, /wikipedia|did not open \(403\)|The public search ran\./);
    if (previous === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previous;
  });

  it("says the search failed when every engine refuses, and still does not search while outbound is blocked", async () => {
    const previousKey = process.env.XAI_API_KEY;
    const previousBlock = process.env.UA_OUTBOUND_BLOCK;
    process.env.XAI_API_KEY = "test-key";
    const failed = await searchOpenWeb(query, (async () => new Response("no", { status: 403, headers: { "content-type": "text/html" } })) as typeof fetch);
    assert.match(failed, /access failure|did not open \(403\)/);
    assert.match(failed, /Nothing was invented/);
    assert.doesNotMatch(failed, /manulife\.com\/content/);
    process.env.UA_OUTBOUND_BLOCK = "1";
    let called = false;
    const blocked = await searchPublicFormPages(query, (() => {
      called = true;
      return Promise.resolve(new Response("no"));
    }) as typeof fetch);
    assert.equal(called, false);
    assert.match(blocked, /was not searched/);
    if (previousKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousKey;
    if (previousBlock === undefined) delete process.env.UA_OUTBOUND_BLOCK;
    else process.env.UA_OUTBOUND_BLOCK = previousBlock;
  });

  it("opens the matching official beneficiary file and does not list unrelated files", async () => {
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    const instruction = "Use Useful Links only. Find the Manulife Canada individual life insurance beneficiary designation form. Do not search the web. If the library is empty, say so and ask permission before any online search. Search official websites only after I agree. Do not send anything.";
    const file = "https://advisor.manulife.ca/content/dam/manulife-advisor-portal/documents/en/forms/insurance/policy-service/manulife-insurance-beneficiary-designation-nn1001e.pdf";
    const investor = "https://www.manulife.com/content/dam/investor/manulife-investor-report.pdf";
    const plan = "https://www.manulife.com/content/dam/forms/plan-change-form.pdf";
    const other = "https://www.empire.ca/forms/beneficiary-designation.pdf";
    const citations = [investor, plan, file, other, "https://en.wikipedia.org/wiki/Manulife"];
    try {
      let domains: string[] = [];
      const reply = await searchOpenWeb(instruction, (async (url: string | URL, init?: RequestInit) => {
        const href = String(url);
        if (href.includes("api.x.ai")) {
          const body = JSON.parse(String(init?.body || "{}")) as { tools?: Array<{ filters?: { allowed_domains?: string[] } }> };
          domains = body.tools?.[0]?.filters?.allowed_domains || [];
          return new Response(JSON.stringify({
            output: [{ content: [{ annotations: citations.map((item) => ({ type: "url_citation", url: item, title: item })) }] }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (href === file) return new Response("%PDF-1.4\nAdvisor portal\nBeneficiary designation\nNN1001E\n", { status: 200, headers: { "content-type": "application/pdf" } });
        return new Response("no", { status: 403, headers: { "content-type": "text/html" } });
      }) as typeof fetch);
      assert.deepEqual(domains, ["manulife.com", "manulife.ca"]);
      assert.match(reply, /Opened file:/);
      assert.match(reply, /nn1001e\.pdf/);
      assert.match(reply, /HTTP status: 200/);
      assert.match(reply, /Content-Type: application\/pdf/);
      assert.match(reply, /not marked as the match/);
      assert.match(reply, /scope was not in the file/);
      assert.match(reply, /advisor-portal or group file/);
      assert.match(reply, /was not saved/);
      assert.doesNotMatch(reply, /Form file:|save this form in Dropbox|not downloaded|investor-report|plan-change|empire\.ca|wikipedia/);
    } finally {
      if (previous === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previous;
    }
  });

  it("reports an access failure for the matching file instead of unrelated downloads", async () => {
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    const request = "Manulife Canada individual life insurance beneficiary designation form";
    const file = "https://advisor.manulife.ca/content/dam/manulife-advisor-portal/documents/en/forms/insurance/policy-service/manulife-insurance-beneficiary-designation-nn1001e.pdf";
    const investor = "https://www.manulife.com/content/dam/investor/manulife-investor-report.pdf";
    const plan = "https://www.manulife.com/content/dam/forms/plan-change-form.pdf";
    try {
      const reply = await searchOpenWeb(request, (async (url: string | URL) => {
        const href = String(url);
        if (href.includes("api.x.ai")) {
          return new Response(JSON.stringify({
            output: [{ content: [{ annotations: [investor, plan, file].map((item) => ({ type: "url_citation", url: item, title: item })) }] }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("no", { status: 403, headers: { "content-type": "text/html" } });
      }) as typeof fetch);
      assert.match(reply, /access failure, not a missing form/);
      assert.match(reply, new RegExp(`Candidate: ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      assert.match(reply, /Nothing was invented/);
      assert.match(reply, /was not saved/);
      assert.doesNotMatch(reply, /Form file:|not downloaded|investor-report|plan-change|save this form in Dropbox/);
    } finally {
      if (previous === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previous;
    }
  });

  it("reads a second insurer from the opened file and does not treat the form number as a hardcoded answer", async () => {
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    const request = "Please find the Canada Life individual life beneficiary form. Do not save it.";
    const pdf = "https://www.canadalife.com/content/forms/individual/CL5521E.pdf";
    const source = "https://www.canadalife.com/support/change-a-beneficiary";
    const group = "https://www.canadalife.com/group-benefits/GL9001.pdf";
    try {
      const reply = await searchOpenWeb(request, (async (url: string | URL) => {
        const href = String(url);
        if (href.includes("api.x.ai")) {
          return new Response(JSON.stringify({
            output: [{ content: [{ annotations: [pdf, source, group].map((item) => ({ type: "url_citation", url: item, title: item })) }] }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (href === source) return new Response(`<html><a href="${pdf}">Change of beneficiary</a><p>Individual life</p></html>`, { status: 200, headers: { "content-type": "text/html" } });
        if (href === pdf) return new Response("%PDF-1.4\nCL5521E (03/2024)\nIndividual life\nChange of beneficiary\n", { status: 200, headers: { "content-type": "application/pdf" } });
        if (href === group) return new Response("%PDF-1.4\nGL9001\nGroup benefits beneficiary\n", { status: 200, headers: { "content-type": "application/pdf" } });
        return new Response("no", { status: 403, headers: { "content-type": "text/html" } });
      }) as typeof fetch);
      assert.match(reply, new RegExp(`Form file: ${pdf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      assert.match(reply, /Form number: CL5521E \(03\/2024\)/);
      assert.match(reply, /Product scope: Individual life/);
      assert.match(reply, /Source page: https:\/\/www\.canadalife\.com\/support\/change-a-beneficiary/);
      assert.match(reply, /HTTP status: 200/);
      assert.match(reply, /Content-Type: application\/pdf/);
      assert.doesNotMatch(reply, /GL9001|save this form in Dropbox|manulife/i);
    } finally {
      if (previous === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previous;
    }
  });

  it("lists two opened individual files with different form numbers instead of picking one", async () => {
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    const request = "Empire Life individual life beneficiary designation form";
    const first = "https://www.empire.ca/forms/individual/EN1001.pdf";
    const second = "https://www.empire.ca/forms/individual/EN2002.pdf";
    try {
      const reply = await searchOpenWeb(request, (async (url: string | URL) => {
        const href = String(url);
        if (href.includes("api.x.ai")) {
          return new Response(JSON.stringify({
            output: [{ content: [{ annotations: [first, second].map((item) => ({ type: "url_citation", url: item, title: "Beneficiary designation" })) }] }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (href === first) return new Response("%PDF-1.4\nEN1001E\nIndividual life\nBeneficiary designation\n", { status: 200, headers: { "content-type": "application/pdf" } });
        if (href === second) return new Response("%PDF-1.4\nEN2002E\nRetail\nBeneficiary designation\n", { status: 200, headers: { "content-type": "application/pdf" } });
        return new Response("no", { status: 404, headers: { "content-type": "text/html" } });
      }) as typeof fetch);
      assert.match(reply, /more than one form/);
      assert.match(reply, /EN1001E/);
      assert.match(reply, /EN2002E/);
      assert.match(reply, /Individual life/);
      assert.match(reply, /Retail/);
      assert.doesNotMatch(reply, /Form file:|save this form in Dropbox/);
    } finally {
      if (previous === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previous;
    }
  });

  it("reads the opened file and does not call a registered-account form an individual life form", async () => {
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    const { PDFDocument, StandardFonts } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    ["Beneficiary and Successor Holder/Annuitant Designation", "AB0805E (09/2018)", "TFSA RRSP RRIF"].forEach((line, index) => {
      page.drawText(line, { x: 48, y: 720 - index * 22, size: 12, font });
    });
    const bytes = new Uint8Array(await doc.save());
    const request = "Manulife Canada individual life insurance beneficiary designation form";
    const bank = "https://www.manulifebank.ca/documents/general/manulife-bank-beneficiary-and-successor-holder-annuitant-designation-ab0805e.pdf";
    const source = "https://www.manulife.com/ca/en/personal/support/faq/how-to-change-a-beneficiary";
    const life = "https://www.manulife.com/content/dam/consumer-portal/documents/en/forms/retail/NN0283.pdf";
    const fetchImpl = (async (url: string | URL) => {
      const href = String(url);
      if (href.includes("api.x.ai")) {
        return new Response(JSON.stringify({
          output: [{ content: [{ annotations: [source, bank, life].map((item) => ({ type: "url_citation", url: item, title: item })) }] }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (href === source) return new Response(`<html><p>Individual life insurance. Retail beneficiary options.</p><a href="${bank}">Bank form</a><a href="${life}">Life form</a></html>`, { status: 200, headers: { "content-type": "text/html" } });
      if (href === bank) return new Response(bytes, { status: 200, headers: { "content-type": "application/pdf" } });
      if (href === life) return new Response("%PDF-1.4\nNN0283E (09/2025)\nLife policies except Synergy\nChange of Beneficiary\n", { status: 200, headers: { "content-type": "application/pdf" } });
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    try {
      const reply = await searchOpenWeb(request, fetchImpl);
      assert.match(reply, new RegExp(`Form file: ${life.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      assert.match(reply, /Form number: NN0283E \(09\/2025\)/);
      assert.match(reply, /Product scope: Life policies except Synergy/);
      assert.doesNotMatch(reply, /AB0805|manulifebank|M405|TFSA/);
      const onlyBank = await searchOpenWeb(request, (async (url: string | URL) => {
        const href = String(url);
        if (href.includes("api.x.ai")) {
          return new Response(JSON.stringify({
            output: [{ content: [{ annotations: [source, bank].map((item) => ({ type: "url_citation", url: item, title: item })) }] }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (href === source) return new Response(`<html><p>Individual life insurance retail page.</p><a href="${bank}">Bank form</a></html>`, { status: 200, headers: { "content-type": "text/html" } });
        if (href === bank) return new Response(bytes, { status: 200, headers: { "content-type": "application/pdf" } });
        return new Response("no", { status: 404 });
      }) as typeof fetch);
      assert.match(onlyBank, /Beneficiary and Successor Holder\/Annuitant Designation/);
      assert.match(onlyBank, /Form number: AB0805E \(09\/2018\)/);
      assert.match(onlyBank, /TFSA, RRSP, RRIF/);
      assert.match(onlyBank, /not called the individual life form/);
      assert.match(onlyBank, /Opened file:/);
      assert.doesNotMatch(onlyBank, /Form file:|M405|Product scope: retail|Product scope: individual life|save this form in Dropbox/i);
      const checked = await inspectCitedForm(bank, (async () => new Response(bytes, { status: 200, headers: { "content-type": "application/pdf" } })) as typeof fetch);
      assert.match(checked, /AB0805E \(09\/2018\)/);
      assert.match(checked, /Beneficiary and Successor Holder\/Annuitant Designation/);
      assert.match(checked, /TFSA, RRSP, RRIF/);
      assert.doesNotMatch(checked, /M405|not in the file/);
    } finally {
      if (previous === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previous;
    }
  });

  it("reads spaced PDF glyphs and does not call a failed extraction a missing title", async () => {
    const facts = formFactsFromText("C h a n g e  o f  B e n e f i c i a r y\nN N 0 2 8 3 E  ( 0 9 / 2 0 2 5 )\nL i f e  p o l i c i e s  e x c e p t  S y n e r g y").join("\n");
    assert.match(facts, /Form number: NN0283E \(09\/2025\)/);
    assert.match(facts, /Title: Change of Beneficiary/i);
    assert.match(facts, /Product scope: Life policies except Synergy/i);
    const empty = await inspectCitedForm("https://www.manulife.com/content/dam/forms/empty.pdf", (async () => new Response("%PDF-1.4\n1 0 obj << /Length 0 >> stream\nendstream\nendobj\n%%EOF", { status: 200, headers: { "content-type": "application/pdf" } })) as typeof fetch);
    assert.match(empty, /not read/);
    assert.match(empty, /not proof it is absent/);
    assert.doesNotMatch(empty, /not in the file/);
    const { PDFDocument, StandardFonts } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const drawGlyphs = (line: string, y: number) => {
      let x = 48;
      for (const glyph of line) {
        if (glyph === " ") {
          x += 10;
          continue;
        }
        page.drawText(glyph, { x, y, size: 12, font });
        x += font.widthOfTextAtSize(glyph, 12) + 0.35;
      }
    };
    drawGlyphs("Change of Beneficiary", 700);
    drawGlyphs("NN0283E (09/2025)", 676);
    drawGlyphs("Life policies except Synergy", 652);
    const bytes = new Uint8Array(await doc.save());
    const opened = await inspectCitedForm("https://www.manulife.com/content/dam/forms/glyph-beneficiary.pdf", (async () => new Response(bytes, { status: 200, headers: { "content-type": "application/pdf" } })) as typeof fetch);
    assert.match(opened, /Form number: NN0283E \(09\/2025\)/);
    assert.match(opened, /Title: Change of Beneficiary/i);
    assert.match(opened, /Product scope: Life policies except Synergy/i);
    assert.doesNotMatch(opened, /not in the file|not identified in the extracted text/);
  });

  it("reads the downloaded Manulife beneficiary PDF and reports an extraction failure without a scope contradiction", async () => {
    const href = "https://www.manulife.com/content/dam/consumer-portal/documents/en/forms/retail/NN0283.pdf";
    const bytes = readFileSync(new URL("../../fixtures/forms/manulife-nn0283.pdf", import.meta.url));
    const opened = await inspectCitedForm(href, (async () => new Response(bytes, { status: 200, headers: { "content-type": "application/pdf" } })) as typeof fetch);
    assert.match(opened, /HTTP status: 200/);
    assert.match(opened, /application\/pdf/);
    assert.match(opened, /Form number: NN0283E \(09\/2025\)/);
    assert.match(opened, /Title: Beneficiary designation/);
    assert.match(opened, /Product scope: Life policies \(except Synergy\)/);
    assert.doesNotMatch(opened, /not read|not in the file|does not state the product scope|Title: beneficiary change/i);
    const corrupt = "%PDF-1.4\n1 0 obj << /Filter /FlateDecode /Length 8 >> stream\nnotflate\nendstream\nendobj\n%%EOF";
    const failed = await inspectCitedForm(href, (async () => new Response(corrupt, { status: 200, headers: { "content-type": "application/pdf" } })) as typeof fetch);
    assert.match(failed, /not read/);
    assert.match(failed, /not proof it is absent/);
    assert.doesNotMatch(failed, /does not state the product scope|not in the file/);
    if (/PDF text extraction failed:/.test(failed)) assert.match(failed, /PDF text extraction failed: \S.{5,}/);
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    const request = "Manulife Canada individual life insurance beneficiary designation form";
    const source = "https://www.manulife.com/ca/en/personal/support/faq/how-to-change-a-beneficiary";
    try {
      const searched = await searchOpenWeb(request, (async (url: string | URL) => {
        const target = String(url);
        if (target.includes("api.x.ai")) {
          return new Response(JSON.stringify({
            output: [{ content: [{ annotations: [source, href].map((item) => ({ type: "url_citation", url: item, title: item })) }] }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (target === source) return new Response(`<html><p>Individual life insurance. Retail beneficiary options.</p><a href="${href}">Life form</a></html>`, { status: 200, headers: { "content-type": "text/html" } });
        if (target === href) return new Response(corrupt, { status: 200, headers: { "content-type": "application/pdf" } });
        return new Response("no", { status: 404 });
      }) as typeof fetch);
      assert.match(searched, /not extracted|extraction failed|not proof it is absent/i);
      assert.doesNotMatch(searched, /does not state the product scope|not in the file/);
      assert.doesNotMatch(searched, /Form file:/);
    } finally {
      if (previous === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previous;
    }
  });
});

describe("saved page before the authorized search", () => {
  const request = "Manulife Canada individual life insurance beneficiary-change form";
  const lookup = async () => ["203.0.113.10"];
  const link = { label: "Manulife forms", url: "https://www.manulife.com/ca/en/personal/support/find-a-form" };

  it("does not call a blocked saved page a missing form", async () => {
    const note = await inspectSavedFormPage(request, link, (async () => new Response("no", { status: 403, headers: { "content-type": "text/html" } })) as typeof fetch, lookup);
    assert.match(note, /did not open \(403\)/);
    assert.match(note, /access failure, not a missing form/);
    assert.match(note, /I did not search online/);
    assert.match(note, new RegExp(`Form requested: ${request}`));
    assert.doesNotMatch(note, /does not list|no form found/i);
  });

  it("asks to search when the opened page does not list the form", async () => {
    const html = `<a href="https://www.manulife.com/ca/en/personal/support/find-a-form">Find a form</a>`;
    const note = await inspectSavedFormPage(request, link, (async () => new Response(html, { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch, lookup);
    assert.match(note, /saved page was opened/);
    assert.match(note, /Manulife forms/);
    assert.match(note, /does not list the requested form/);
    assert.match(note, /Would you like me to search online/);
    assert.match(note, new RegExp(`Form requested: ${request}`));
    assert.doesNotMatch(note, /could not find this form in Useful Links/);
    assert.equal(formSpeechLine(note), "The saved page opened, but it does not list that form. Do you want me to search online?");
    const keptLink = withPendingForm("I checked.", [note]);
    assert.match(keptLink, /Saved Useful Link: Manulife forms/);
    assert.doesNotMatch(keptLink, /could not find this form in Useful Links/);
  });

  it("reads a change of beneficiary PDF from a document centre search", async () => {
    const request = "i need change of beneficiary form from assumption life";
    const page = "https://www.assumption.ca/en/advisor-corner/document-centre";
    const file = "https://www.assumption.ca/CMSPages/GetFile.aspx?guid=f1e150e6-5859-4ba9-9749-e27982c08958";
    const html = `<script src="/asvi/js/custom/DocumentCentre.js?v=1.0.3"></script>`;
    const posts: string[] = [];
    const note = await inspectSavedFormPage(request, { label: "Assumption life Forms", url: page }, (async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      if (init?.method === "POST" && href.includes("GetDocumentCentreDataWithFilters")) {
        posts.push(href);
        const body = {
          documentCentreItems: [
            { title: "Address change", codeName: "1000-00A", document: "/CMSPages/GetFile.aspx?guid=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", isSecured: false },
            { title: "Change of beneficiary form", codeName: "5251-00A", document: "/CMSPages/GetFile.aspx?guid=f1e150e6-5859-4ba9-9749-e27982c08958", isSecured: false },
            { title: "Change of beneficiary form", codeName: "9999-00A", document: "/CMSPages/GetFile.aspx?guid=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", isSecured: true },
          ],
        };
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json; charset=utf-8" } });
      }
      if (href.includes("GetFile.aspx")) return new Response("%PDF-1.4 form", { status: 200, headers: { "content-type": "application/pdf" } });
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch, lookup);
    assert.equal(posts.length, 1);
    assert.match(posts[0], /searchText=change%20of%20beneficiary/);
    assert.match(note, /Saved Useful Link: Assumption life Forms/);
    assert.match(note, /saved page was opened/);
    assert.match(note, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(note, /Form file:/);
    assert.match(note, /save this form in Dropbox/);
    assert.equal(formSpeechLine(note), FORM_SPEAK_FOUND);
    assert.doesNotMatch(note, /could not find this form in Useful Links/);
    assert.doesNotMatch(note, /does not list the requested form/);
    assert.doesNotMatch(note, /aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/);
    assert.doesNotMatch(note, /bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/);
  });

  it("asks which beneficiary file when the document centre lists more than one", async () => {
    const request = "i need change of beneficiary form from assumption life";
    const page = "https://www.assumption.ca/en/advisor-corner/document-centre";
    const html = `<script src="/asvi/js/custom/DocumentCentre.js?v=1.0.3"></script>`;
    const note = await inspectSavedFormPage(request, { label: "Assumption life Forms", url: page }, (async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      if (init?.method === "POST") {
        const body = {
          documentCentreItems: [
            { title: "Change of beneficiary form", codeName: "5251-00A", document: "/CMSPages/GetFile.aspx?guid=f1e150e6-5859-4ba9-9749-e27982c08958", isSecured: false },
            { title: "Change of beneficiary form - Substitute beneficiary option", codeName: "5623-00A", document: "/CMSPages/GetFile.aspx?guid=2c9c0d46-1cb7-4129-ac09-8794a076dcca", isSecured: false },
          ],
        };
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (href.includes("GetFile.aspx")) return new Response("%PDF-1.4 form", { status: 200, headers: { "content-type": "application/pdf" } });
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch, lookup);
    assert.match(note, /I am not sure which form you want/);
    assert.match(note, /5251-00A/);
    assert.match(note, /5623-00A/);
    assert.match(note, /f1e150e6-5859-4ba9-9749-e27982c08958/);
    assert.match(note, /2c9c0d46-1cb7-4129-ac09-8794a076dcca/);
    assert.doesNotMatch(note, /Form file:/);
    assert.doesNotMatch(note, /could not find this form in Useful Links/);
    assert.equal(formSpeechLine(note), "I found more than one form. They are on the screen. Which one do you want?");
  });

  it("returns the form listed on the saved page and does not start a web search", async () => {
    const html = `<a href="https://cdn.example.com/beneficiary-change.pdf">Individual life beneficiary change form</a>`;
    const note = await inspectSavedFormPage(request, { label: "Manulife forms", url: "https://www.manulife.com/forms" }, (async (url: string | URL) => {
      if (String(url).endsWith(".pdf")) return new Response("%PDF-1.4 form", { status: 200, headers: { "content-type": "application/pdf" } });
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch, lookup);
    assert.match(note, /https:\/\/cdn\.example\.com\/beneficiary-change\.pdf/);
    assert.match(note, /saved page was opened/);
    assert.match(note, /save this form in Dropbox/);
    assert.match(note, /Nothing has been saved/);
    assert.doesNotMatch(note, /Would you like me to search online/);
  });

  it("reads later numbered pages when the form is not on the first page", async () => {
    const request = "aviation questionnaire from BMO";
    const page = "https://www.bmo.com/en-ca/main/insurance-advisors/forms-and-materials/";
    const page2 = `${page}?page=2`;
    const page3 = `${page}?page=3`;
    const pdf = "https://www.bmo.com/advisor/canada/internet/us/files/aviation-questionnaire-138e.pdf";
    const first = `<p>Showing 1-20 of 60 Results</p><a href="${page2}">2</a><a href="${page3}">3</a><a href="https://www.bmo.com/advisor/canada/internet/us/files/alcohol-usage-questionnaire-135e.pdf">Alcohol Usage Questionnaire 135E</a><a href="https://cdn.example.com/other.pdf">2</a>`;
    assert.deepEqual(libraryPageHrefs(first, page), [
      "https://www.bmo.com/en-ca/main/insurance-advisors/forms-and-materials?page=2",
      "https://www.bmo.com/en-ca/main/insurance-advisors/forms-and-materials?page=3",
    ]);
    const opened: string[] = [];
    const note = await inspectSavedFormPage(request, { label: "BMO Forms", url: page }, (async (url: string | URL) => {
      const href = String(url);
      opened.push(href);
      if (href.endsWith(".pdf")) return new Response("%PDF-1.4 form", { status: 200, headers: { "content-type": "application/pdf" } });
      if (href.includes("page=2")) return new Response(`<a href="${pdf}">Aviation Questionnaire 138E</a>`, { status: 200, headers: { "content-type": "text/html" } });
      if (href.includes("page=3")) return new Response(`<a href="https://www.bmo.com/advisor/canada/internet/us/files/back-pain-questionnaire-147e.pdf">Back Pain Questionnaire 147E</a>`, { status: 200, headers: { "content-type": "text/html" } });
      return new Response(first, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch, lookup);
    assert.ok(opened.some((href) => href.includes("page=2")));
    assert.equal(opened.some((href) => href.includes("page=3")), false);
    assert.match(note, /aviation-questionnaire-138e\.pdf/);
    assert.match(note, /Form file:/);
    assert.doesNotMatch(note, /does not list the requested form/);
    assert.doesNotMatch(note, /alcohol-usage-questionnaire/);
  });

  it("opens the BMO aviation questionnaire instead of the French language link", async () => {
    const request = "I want an aviation questionnaire from BMO";
    const page = "https://www.bmo.com/en-ca/main/insurance-advisors/forms-and-materials/";
    const pdf = "https://www.bmo.com/advisor/canada/internet/us/files/aviation-questionnaire-138e.pdf";
    const french = "https://www.bmo.com/advisor/canada/internet/fr/files/questionnaire-sur-laviation-138f.pdf";
    const html = `<p>Showing 1-20 of 312 Results</p><a href="${pdf}"><span>Aviation Questionnaire 138E</span></a><a href="${french}">French</a>`;
    const agents: string[] = [];
    const note = await inspectSavedFormPage(request, { label: "BMO Forms", url: page }, (async (url: string | URL, init?: RequestInit) => {
      agents.push(String((init?.headers as { "User-Agent"?: string } | undefined)?.["User-Agent"] || ""));
      const href = String(url);
      if (href.endsWith(".pdf")) return new Response("%PDF-1.4 form", { status: 200, headers: { "content-type": "application/pdf" } });
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch, lookup);
    assert.match(note, /Form file: https:\/\/www\.bmo\.com\/advisor\/canada\/internet\/us\/files\/aviation-questionnaire-138e\.pdf/);
    assert.doesNotMatch(note, /questionnaire-sur-laviation/);
    assert.doesNotMatch(note, /did not open|does not list the requested form/);
    assert.ok(agents.some((agent) => agent === "UniqueAdvisorFormLookup/1.0"));
  });

  it("reads a BMO form from the public reader when the saved page will not open", async () => {
    const request = "i want a Drug Usage Questionnaire from bmo";
    const page = "https://www.bmo.com/en-ca/main/insurance-advisors/forms-and-materials/";
    const pdf = "https://www.bmo.com/advisor/canada/internet/us/files/drug-usage-questionnaire-144e.pdf";
    const note = await inspectSavedFormPage(request, { label: "BMO Forms", url: page }, (async (url: string | URL) => {
      const href = String(url);
      if (href.includes("r.jina.ai")) {
        return new Response(`[Drug Usage Questionnaire 144E](${pdf})\n[Alcohol Usage Questionnaire 135E](https://www.bmo.com/advisor/canada/internet/us/files/alcohol-usage-questionnaire-135e.pdf)`, { status: 200, headers: { "content-type": "text/plain" } });
      }
      if (href.endsWith(".pdf")) return new Response("Access Denied", { status: 403, headers: { "content-type": "text/html" } });
      throw new Error("connection reset");
    }) as typeof fetch, lookup);
    assert.match(note, /access failure, not a missing form/);
    assert.match(note, /Candidate: https:\/\/www\.bmo\.com\/advisor\/canada\/internet\/us\/files\/drug-usage-questionnaire-144e\.pdf/);
    assert.doesNotMatch(note, /Form file:|save this form in Dropbox|alcohol-usage|was not inspected/);
  });

  it("reports one access failure when two saved labels point at the same BMO page", () => {
    const page = "https://www.bmo.com/en-ca/main/insurance-advisors/forms-and-materials/";
    const first = `Saved Useful Link: BMO Forms\n${page}\nThe page did not open. That is an access failure, not a missing form. The saved page was not inspected.`;
    const second = `Saved Useful Link: BMO Life Forms\n${page}\nThe page did not open. That is an access failure, not a missing form. The saved page was not inspected.`;
    assert.equal(collapseSavedFormNotes([first, second]), first);
    assert.equal(collapseSavedFormNotes([first, "Form file: https://www.bmo.com/a.pdf"]), "");
  });

  it("does not show a moved page, and shows the file only after it opens", async () => {
    assert.equal(pageWasMoved("<title>The page has been moved</title>"), true);
    assert.equal(pageWasMoved("%PDF-1.4 drug questionnaire"), false);
    const moved = "https://www.sunlife.ca/old/drug-usage-questionnaire.pdf";
    const live = "https://www.sunlife.ca/forms/drug-usage-questionnaire.pdf";
    const found = await formFileFromPages("Drug Usage Questionnaire from Sun Life", [
      { title: "Drug Usage Questionnaire", href: moved },
      { title: "Drug Usage Questionnaire", href: live },
    ], (async (url: string | URL) => {
      const href = String(url);
      if (href === moved) return new Response("<html><title>The page has been moved</title></html>", { status: 200, headers: { "content-type": "text/html" } });
      return new Response("%PDF-1.4 drug usage questionnaire", { status: 200, headers: { "content-type": "application/pdf" } });
    }) as typeof fetch);
    assert.equal(found.some((link) => link.href === moved), false);
    assert.equal(found.some((link) => link.href === live), true);
  });

  it("does not list unrelated Sun Life pages when the drug questionnaire is the request", async () => {
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "test-key";
    const wrong = [
      "https://suncentral.sunlife.ca/content/dam/sunlife/regional/canada/documents/insurance-solutions/810-5167.pdf",
      "https://www.sunlife.ca/content/dam/sunlife/regional/canada/documents/gb/drug-benefits-flyer-gb9467.pdf",
      "https://workplace.sunlife.ca/en/group-benefits/forms/forms-for-business-with-under-50-employees/",
    ];
    const form = "https://www.sunnet.sunlife.com/public/slfformdataintegrate/req/public/displayForm?formId=12-E&lang=en_CA";
    try {
      const reply = await searchOpenWeb("i want a Drug Usage Questionnaire from sunlife", (async (url: string | URL) => {
        const href = String(url);
        if (href.includes("api.x.ai")) {
          return new Response(JSON.stringify({
            output: [{ content: [{ annotations: [...wrong, form].map((item) => ({ type: "url_citation", url: item, title: item.includes("displayForm") ? "Drug questionnaire" : item })) }] }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (href.startsWith(form)) return new Response("<html><title>LC Forms</title>Drug questionnaire</html>", { status: 200, headers: { "content-type": "text/html" } });
        return new Response("<html><title>The page has been moved</title></html>", { status: 200, headers: { "content-type": "text/html" } });
      }) as typeof fetch);
      assert.match(reply, /displayForm\?formId=12-E/);
      assert.doesNotMatch(reply, /810-5167|drug-benefits-flyer|under-50-employees|Source page:/);
    } finally {
      if (previous === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previous;
    }
  });

  it("keeps the pending form when a long reply is clipped", () => {
    const pending = `Form requested: ${request}`;
    const clipped = clipDeskHistory(`${"word ".repeat(900)}\n${FORM_WEB_ASK}\n${pending}`);
    assert.ok(clipped.length <= 2000);
    assert.match(clipped, /Would you like me to search online/);
    assert.match(clipped, new RegExp(pending.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  it("reads the individual ownership form from the official forms page and drops the homepage", async () => {
    const query = "Empire Life individual change of ownership form";
    const page = "https://www.example.com/forms-tools/investment-and-insurance-forms";
    const html = `<a href="/document/976">Transfer Of Ownership</a><a href="/document/966">Corporation Organization Owner Supplement</a><a href="/how-to-transfer">How do I transfer the ownership</a><a href="https://www.example.com/">Home</a>`;
    assert.equal(isJunkResult(query, { title: "Home", href: "https://www.empire.ca/" }), true);
    assert.equal(isJunkResult(query, { title: "Login", href: "https://pmw.empire.ca/pmwweb/login.jsp" }), true);
    const found = await formFileFromPages(query, [{ title: "Forms", href: page }], (async (url: string | URL) => {
      const href = String(url);
      if (href.endsWith("/document/976")) return new Response("%PDF-1.4 form", { status: 200, headers: { "content-type": "application/pdf" } });
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch);
    assert.equal(found[0]?.href, "https://www.example.com/document/976");
    assert.equal(found[0]?.title, "Transfer Of Ownership");
    assert.equal(found[1]?.href, page);
    assert.equal(pickLinkedForm(query, found)?.href, "https://www.example.com/document/976");
    const canada = [
      { title: "Beneficiary change", href: "https://www.canadalife.com/beneficiary-change.pdf" },
      { title: "Transfer of ownership", href: "https://www.canadalife.com/transfer-of-ownership.pdf" },
      { title: "Policy loan", href: "https://www.canadalife.com/policy-loan.pdf" },
    ];
    assert.equal(pickLinkedForm("i need change of owner form from canada life", canada)?.href, "https://www.canadalife.com/transfer-of-ownership.pdf");
    assert.equal(pickLinkedForm("i need change of owner form from canada life", [canada[0]]), undefined);
    assert.equal(pickLinkedForm("Canada Life policy loan form", canada)?.href, "https://www.canadalife.com/policy-loan.pdf");
    const reported = pickReportedLinks("i need change of owner form from canada life", canada);
    assert.equal(reported.kind, "form");
    assert.equal(pickReportedLinks("i need change of owner form from canada life", canada).links[0]?.href, "https://www.canadalife.com/transfer-of-ownership.pdf");
    assert.match(unclearFormAsk("I need a form from Canada Life"), /not sure which form/);
    assert.equal(unclearFormAsk("i need change of owner form from canada life"), "");
    const bmo = pickReportedLinks("i need change of owner form from bmo life", [
      { title: "Ownership transfers", href: "https://www.bmo.com/advisor/PDFs/ownership-transfers-813e.pdf" },
      { title: "Policy Owner Identification 576E", href: "https://advisorsupport.bmoinsurance.com/Policy%20Owner%20Identification%20576E.pdf" },
      { title: "Change of Policy Ownership Form 409E", href: "https://www.bmo.com/advisor/canada/internet/us/files/Change_of_Policy_Ownership_Form_409E.pdf" },
      { title: "Ownership Change", href: "https://www.unitedlife.com/UNL-3009_Ownership_Change_Form_Annuities.PDF" },
      { title: "Change of ownership", href: "https://www.chubb.com/change-of-ownership-form.pdf" },
    ]);
    assert.equal(bmo.kind, "form");
    assert.deepEqual(bmo.links.map((link) => link.href), ["https://www.bmo.com/advisor/canada/internet/us/files/Change_of_Policy_Ownership_Form_409E.pdf"]);
    const wrongOnly = pickReportedLinks("i need change of owner form from bmo life", [
      { title: "Policy Owner Identification 576E", href: "https://www.bmo.com/advisor/PDFs/Policy%20Owner%20Identification%20576E.pdf" },
      { title: "Ownership transfers", href: "https://www.bmo.com/advisor/PDFs/ownership-transfers-813e.pdf" },
    ]);
    assert.equal(wrongOnly.kind, "none");
    const acme = pickReportedLinks("change of address form from acme assurance", [
      { title: "Policy owner identification", href: "https://www.acmeassurance.com/policy-owner-identification.pdf" },
      { title: "Change of address", href: "https://www.acmeassurance.com/change-of-address.pdf" },
      { title: "Change of address", href: "https://www.otherlife.com/change-of-address.pdf" },
    ]);
    assert.equal(acme.kind, "form");
    assert.deepEqual(acme.links.map((link) => link.href), ["https://www.acmeassurance.com/change-of-address.pdf"]);
    assert.doesNotMatch(withDropboxSaveAsk("Which of these do you want?\nhttps://www.bmo.com/a.pdf\nhttps://www.bmo.com/b.pdf"), /Dropbox/);
    assert.equal(formFolderRequest("Yes, save it in the client folder Masoud Zangeneh"), "Masoud Zangeneh");
    assert.doesNotMatch(withDropboxSaveAsk("Dropbox is not connected, so the form was not saved. Nothing was filed.\nForm file: https://ivari.ca/files/PS367.pdf"), /Would you like me to save/);
    const filed = await fileFormInDropbox({
      token: "token",
      folderName: "Masoud Zangeneh",
      href: "https://ivari.ca/files/PS367.pdf",
      fetchImpl: async (url) => {
        const address = String(url);
        if (address.includes("search_v2")) {
          return new Response(JSON.stringify({ matches: [{ metadata: { ".tag": "metadata", metadata: { ".tag": "folder", name: "Masoud Zangeneh", path_lower: "/clients/masoud zangeneh", path_display: "/Clients/Masoud Zangeneh" } } }] }), { status: 200 });
        }
        if (address.includes("files/upload")) return new Response("{}", { status: 200 });
        return new Response("%PDF-1.4 form", { status: 200 });
      },
    });
    assert.match(filed, /Saved PS367\.pdf in \/Clients\/Masoud Zangeneh/);
    assert.doesNotMatch(filed, /Would you like me to save/);
    const missing = await fileFormInDropbox({ token: "", folderName: "Masoud Zangeneh", href: "https://ivari.ca/files/PS367.pdf" });
    assert.match(missing, /Dropbox is not connected/);
    assert.doesNotMatch(missing, /Would you like me to save/);
    const dead = await stripUnopenedFormLinks("The form is https://www.manulife.com/content/dam/manulife-com/ph/Beneficiary%20Change%20Form.pdf", async () => new Response("<html>missing</html>", { status: 404, headers: { "content-type": "text/html" } }));
    assert.match(dead, /did not open as a PDF/);
    assert.doesNotMatch(dead, /manulife\.com/);
    const articleOnly = await formFileFromPages(query, [{ title: "Article", href: "https://www.example.com/faq" }], (async () => new Response(`<a href="/how-to-transfer">How do I transfer the ownership</a>`, { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch);
    assert.equal(articleOnly.length, 0);
  });
});
