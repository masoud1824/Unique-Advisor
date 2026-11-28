import { useEffect, useState } from "react";
import { deleteDrip, hideLibraryDrip, listDrips, saveDrip, startDrip } from "@/lib/advisor.functions";
import { contactDeliveryBlock } from "@/lib/desk-workflows";
import { DRIP_INTERVALS, dripLabel, readDripPack } from "@/lib/drips";
import { ELETTER_DESIGNS, ELETTER_SWATCH, renderEletter, type EletterDesign } from "@/lib/eletter";
import type { Contact, DeskData } from "@/lib/site-types";

type DeskPing = (text: string) => void;
type DeskStep = { title: string; body: string; waitDays?: number };
type DeskCampaign = {
  id: string | number;
  name: string;
  steps: DeskStep[];
  design?: string;
  active?: boolean;
  everyDays: number;
  nextIndex: number;
  nextAt?: string;
};
type SharedCampaign = { id: string | number; name: string; body: string };
type LibraryRow = {
  key: string;
  source: "library" | "desk";
  libraryId?: string | number;
  campaign?: DeskCampaign;
  name: string;
  steps: DeskStep[];
  active?: boolean;
  everyDays?: number;
  nextIndex?: number;
  nextAt?: string;
};

const blank = () => ({ title: "", body: "" });

function previewHtml(desk: DeskData, design: string) {
  const chosen: EletterDesign = ELETTER_DESIGNS.find((item) => item.id === design)?.id ?? "plum";
  return renderEletter({
    letter: {
      kind: "eletter",
      design: chosen,
      kicker: "A note",
      title: "Campaign preview",
      subject: "Campaign preview",
      body: "Each article in this campaign is sent in this design.",
      social: { linkedin: "", instagram: "", facebook: "", youtube: "" },
    },
    contact: {
      name: desk.advisorName,
      title: desk.contactTitle || "",
      phone: desk.contactPhone || "",
      email: desk.contactEmail || "",
      place: desk.contactCompany || "",
      website: desk.contactWebsite || "",
    },
    logoSrc: "",
    mode: "preview",
  });
}

export function DripLibrary({ code, desk, ping }: { code: string; desk: DeskData; ping: DeskPing }) {
  const [campaigns, setCampaigns] = useState<DeskCampaign[]>([]);
  const [shared, setShared] = useState<SharedCampaign[]>([]);
  const [openKey, setOpenKey] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | number | null>(null);
  const [name, setName] = useState("");
  const [boxes, setBoxes] = useState(1);
  const [steps, setSteps] = useState<DeskStep[]>([blank()]);
  const [design, setDesign] = useState("");
  const [tag, setTag] = useState("");
  const [everyDays, setEveryDays] = useState(7);
  const [picked, setPicked] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);

  function load(rows: DeskCampaign[], defaults?: SharedCampaign[]) {
    setCampaigns(rows);
    if (defaults) setShared(defaults);
  }

  useEffect(() => {
    let alive = true;
    listDrips({ data: { slug: desk.slug, code, readOnly: false } }).then((result) => {
      if (!alive) return;
      if (!result.ok) return ping(result.error || "Campaigns could not be loaded.");
      load(result.campaigns || [], result.defaults || []);
      if (result.warning) ping(result.warning);
      else if (result.sent) ping(`Emailed the next article in ${result.sent} campaign${result.sent === 1 ? "" : "s"}.`);
    });
    return () => {
      alive = false;
    };
  }, [desk.slug, code]);

  const library: LibraryRow[] = [];
  const usedDesk = new Set<string | number>();
  for (const item of shared) {
    const own = campaigns.find((campaign) => campaign.name.trim().toLowerCase() === item.name.trim().toLowerCase());
    const packed = readDripPack(item.body);
    if (own) {
      usedDesk.add(own.id);
      library.push({
        key: `desk-${own.id}`,
        source: "desk",
        libraryId: item.id,
        campaign: own,
        name: own.name,
        steps: own.steps,
        active: own.active,
        everyDays: own.everyDays,
        nextIndex: own.nextIndex,
        nextAt: own.nextAt,
      });
    } else {
      library.push({
        key: `library-${item.id}`,
        source: "library",
        libraryId: item.id,
        name: item.name,
        steps: packed?.steps || [],
      });
    }
  }
  for (const campaign of [...campaigns].reverse()) {
    if (usedDesk.has(campaign.id)) continue;
    library.push({
      key: `desk-${campaign.id}`,
      source: "desk",
      campaign,
      name: campaign.name,
      steps: campaign.steps,
      active: campaign.active,
      everyDays: campaign.everyDays,
      nextIndex: campaign.nextIndex,
      nextAt: campaign.nextAt,
    });
  }

  const selected = library.find((row) => row.key === selectedKey) || null;

  function openCount(count: number) {
    const next = Math.min(12, Math.max(1, count));
    setBoxes(next);
    setSteps((current) => Array.from({ length: next }, (_, index) => current[index] ?? blank()));
  }

  function startAdd() {
    setAdding(true);
    setEditingId(null);
    setName("");
    setBoxes(1);
    setSteps([blank()]);
  }

  function startEdit(row: LibraryRow) {
    setAdding(true);
    setEditingId(row.campaign?.id ?? null);
    setName(row.name);
    const articles = row.steps.length ? row.steps : [blank()];
    setBoxes(articles.length);
    setSteps(articles);
    setOpenKey(row.key);
  }

  async function keep() {
    const ready = steps.slice(0, boxes).map((step) => ({ title: step.title.trim(), body: step.body.trim() }));
    if (name.trim().length < 2) return ping("Name the campaign.");
    setBusy(true);
    const result = await saveDrip({ data: { slug: desk.slug, code, id: editingId, name: name.trim(), steps: ready, design: "" } });
    setBusy(false);
    if (!result.ok) return ping(result.error);
    load(result.campaigns || []);
    setAdding(false);
    setEditingId(null);
    ping("Campaign saved in the library.");
  }

  async function remove(row: LibraryRow) {
    if (!window.confirm(`Remove ${row.name}?`)) return;
    if (row.campaign) {
      const result = await deleteDrip({ data: { slug: desk.slug, code, id: row.campaign.id } });
      if (!result.ok) return ping(result.error || "Could not remove that campaign.");
      load(result.campaigns || []);
    }
    if (row.libraryId) {
      const hidden = await hideLibraryDrip({ data: { slug: desk.slug, code, id: row.libraryId } });
      if (!hidden.ok) return ping(hidden.error || "Could not remove that campaign.");
      setShared((current) => current.filter((item) => item.id !== row.libraryId));
    }
    if (selectedKey === row.key) setSelectedKey("");
    if (openKey === row.key) setOpenKey("");
    ping("Campaign removed.");
  }

  async function sendChosen() {
    if (!selected) return ping("Select a campaign.");
    if (!design) return ping("Choose a template before sending.");
    if (picked.length === 0) return ping("Choose the contacts who should receive it.");
    setBusy(true);
    let id = Number(selected.campaign?.id) || 0;
    if (!id) {
      const saved = await saveDrip({
        data: { slug: desk.slug, code, name: selected.name, steps: selected.steps.length ? selected.steps : [blank()], design },
      });
      if (!saved.ok) {
        setBusy(false);
        return ping(saved.error);
      }
      load(saved.campaigns || []);
      id = Number(saved.campaigns?.find((item: DeskCampaign) => item.name === selected.name)?.id || saved.campaigns?.[0]?.id) || 0;
    }
    if (!id) {
      setBusy(false);
      return ping("Choose a campaign.");
    }
    const result = await startDrip({ data: { slug: desk.slug, code, id, tag, everyDays, contactIds: picked, design } });
    setBusy(false);
    if (!result.ok) return ping(result.error);
    load(result.campaigns || []);
    if (result.warning) ping(result.warning);
    else ping(`The first article was emailed to ${picked.length} contact${picked.length === 1 ? "" : "s"}. The next articles go ${dripLabel(everyDays).toLowerCase()}.`);
  }

  const shown = desk.contacts.filter((contact) => !tag || (contact.tags || []).includes(tag));
  const blockedReason = (contact: Contact) => contactDeliveryBlock((contact.tags || []).join(", "), contact.email || "");
  const eligible = shown.filter((contact) => !blockedReason(contact));

  return (
    <div className="grid gap-6">
      <section className="ua-panel p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Campaign library</h2>
            <p className="mt-1 text-sm" style={{ color: "#5a6a7a" }}>
              The first campaigns come from Superadmin. Open one to read the articles. Add a campaign and it stays in this library.
            </p>
          </div>
          <button type="button" className="ua-btn" onClick={startAdd}>Add campaign</button>
        </div>
        <div className="grid gap-3">
          {library.map((row) => {
            const open = openKey === row.key;
            const selectedRow = selectedKey === row.key;
            return (
              <article key={row.key} className="rounded-lg border p-4" style={{ borderColor: selectedRow ? "#0f4c81" : "#e1e8ef", background: selectedRow ? "#f3f8fc" : "#fff" }}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <button type="button" className="text-left" onClick={() => setOpenKey(open ? "" : row.key)}>
                    <h3 className="font-semibold">{row.name}</h3>
                    <p className="mt-1 text-sm" style={{ color: "#5a6a7a" }}>
                      {row.steps.length} article{row.steps.length === 1 ? "" : "s"}
                      {" · "}
                      {row.libraryId && !row.campaign ? "From Superadmin" : "In this library"}
                      {row.active ? ` · Sending ${dripLabel(row.everyDays || 7).toLowerCase()}. Next is article ${Math.min((row.nextIndex || 0) + 1, row.steps.length)}` : ""}
                    </p>
                  </button>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="ua-btn-line" onClick={() => setOpenKey(open ? "" : row.key)}>{open ? "Close" : "Open"}</button>
                    <button type="button" className="ua-btn" onClick={() => { setSelectedKey(row.key); setDesign(row.campaign?.design || ""); setPicked([]); }}>Select</button>
                    <button type="button" className="ua-btn-line" onClick={() => startEdit(row)}>Edit</button>
                    <button type="button" className="ua-btn-line" onClick={() => void remove(row)}>Remove</button>
                  </div>
                </div>
                {open && (
                  <ol className="mt-3 list-decimal pl-5 text-sm">
                    {row.steps.length === 0 && <li>No articles yet. Use Edit to add them.</li>}
                    {row.steps.map((step, index) => (
                      <li key={`${row.key}-${index}`} className="mt-2 whitespace-pre-wrap">
                        <strong>{step.title || `Article ${index + 1}`}</strong>
                        {step.body ? ` — ${step.body}` : " — blank for now"}
                      </li>
                    ))}
                  </ol>
                )}
              </article>
            );
          })}
          {library.length === 0 && <p className="text-sm" style={{ color: "#5a6a7a" }}>No campaigns in the library yet. Add one, or add it in Superadmin.</p>}
        </div>
      </section>

      {adding && (
        <section className="ua-panel p-6">
          <h2 className="text-lg font-semibold">{editingId ? "Edit campaign" : "Add campaign"}</h2>
          <p className="mt-1 mb-4 text-sm" style={{ color: "#5a6a7a" }}>Saved campaigns stay in the library above.</p>
          <label className="mb-3 grid gap-1 text-sm font-semibold">
            Campaign name
            <input value={name} onChange={(event) => setName(event.target.value)} className="ua-field font-normal" />
          </label>
          <label className="mb-4 grid gap-1 text-sm font-semibold">
            How many articles
            <select value={boxes} onChange={(event) => openCount(Number(event.target.value))} className="ua-field font-normal">
              {Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
            </select>
          </label>
          {steps.slice(0, boxes).map((step, index) => (
            <div key={index} className="mb-4 rounded-lg border p-3" style={{ borderColor: "#e1e8ef" }}>
              <label className="grid gap-1 text-sm font-semibold">
                Article {index + 1} title
                <input value={step.title} onChange={(event) => setSteps(steps.map((item, itemIndex) => itemIndex === index ? { ...item, title: event.target.value } : item))} className="ua-field font-normal" />
              </label>
              <label className="mt-2 grid gap-1 text-sm font-semibold">
                Article {index + 1} body
                <textarea value={step.body} rows={4} onChange={(event) => setSteps(steps.map((item, itemIndex) => itemIndex === index ? { ...item, body: event.target.value } : item))} className="ua-field font-normal" />
              </label>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ua-btn" disabled={busy} onClick={() => void keep()}>Save campaign</button>
            <button type="button" className="ua-btn-line" onClick={() => { setAdding(false); setEditingId(null); }}>Cancel</button>
          </div>
        </section>
      )}

      {selected && (
        <section className="ua-panel p-6">
          <h2 className="text-lg font-semibold">Send {selected.name}</h2>
          <p className="mt-1 mb-4 text-sm" style={{ color: "#5a6a7a" }}>Choose a template, the contacts, and how often. The first article sends now. The rest follow that schedule.</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {ELETTER_DESIGNS.map((item) => (
              <button key={item.id} type="button" className="ua-cardart p-4 text-left" style={{ borderColor: design === item.id ? "#c9a227" : undefined }} onClick={() => setDesign(item.id)}>
                <span className="mb-2 block h-2 rounded-full" style={{ background: ELETTER_SWATCH[item.id] }} />
                <h3 className="font-semibold">{item.name}</h3>
                <p className="text-sm" style={{ color: "#5a6a7a" }}>{item.detail}</p>
              </button>
            ))}
          </div>
          {design && <iframe title="Campaign email preview" className="mt-4 h-80 w-full rounded-lg border bg-white" style={{ borderColor: "#e1e8ef" }} srcDoc={previewHtml(desk, design)} />}
          <label className="mb-3 mt-4 grid gap-1 text-sm font-semibold">
            Filter by tag
            <select value={tag} onChange={(event) => setTag(event.target.value)} className="ua-field font-normal">
              <option value="">All contacts</option>
              {desk.tags.map((item) => <option key={item}>{item}</option>)}
            </select>
          </label>
          <div className="mb-4 max-h-48 overflow-auto rounded-lg border p-2" style={{ borderColor: "#e1e8ef" }}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">{picked.length} chosen</p>
              <button type="button" className="ua-btn-line" onClick={() => setPicked(eligible.map((contact) => contact.id))}>Select shown</button>
            </div>
            {shown.map((contact) => {
              const reason = blockedReason(contact);
              return (
                <label key={contact.id} className="flex items-center gap-2 py-1 text-sm">
                  <input type="checkbox" checked={picked.includes(contact.id) && !reason} disabled={Boolean(reason)} onChange={() => {
                    if (reason) return;
                    setPicked((current) => current.includes(contact.id) ? current.filter((id) => id !== contact.id) : [...current, contact.id]);
                  }} />
                  <span>{contact.fullName}</span>
                  {reason && <span style={{ color: "#b42318" }}>{reason}</span>}
                </label>
              );
            })}
          </div>
          <label className="mb-4 grid gap-1 text-sm font-semibold">
            How often
            <select value={everyDays} onChange={(event) => setEveryDays(Number(event.target.value))} className="ua-field font-normal">
              {DRIP_INTERVALS.map(([days, label]) => <option key={days} value={days}>{label}</option>)}
            </select>
          </label>
          <button type="button" className="ua-btn" disabled={busy} onClick={() => void sendChosen()}>Start sending</button>
        </section>
      )}
    </div>
  );
}
