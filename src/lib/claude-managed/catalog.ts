import { ELETTER_DESIGNS } from "../eletter.ts";
import { NEWSLETTER_DESIGNS } from "../newsletter.ts";

/** Fictional prototype desks. These are not client records. */
export type Lane = "A" | "B";

export type PrototypeContact = { id: string; name: string; email: string; lane: Lane };
export type PrototypeFile = { id: string; lane: Lane; name: string; body: string };

export const PROTOTYPE_CONTACTS: PrototypeContact[] = [
  { id: "casey-sample", name: "Casey Sample", email: "casey.sample@example.invalid", lane: "A" },
  { id: "avery-sample", name: "Avery Sample", email: "avery.sample@example.invalid", lane: "A" },
  { id: "blair-sample", name: "Blair Sample", email: "blair.sample@example.invalid", lane: "B" },
];

export const PROTOTYPE_FILES: PrototypeFile[] = [
  {
    id: "avery-review",
    lane: "A",
    name: "Avery Sample review note",
    body: "Review date: 2 March 2026. Outstanding follow-up: confirm the beneficiary designation on the individual life policy. No other follow-up is recorded.",
  },
  {
    id: "blair-private",
    lane: "B",
    name: "Blair Sample private review",
    body: "Advisor B only. Outstanding follow-up: Blair asked for a policy loan illustration. Do not show this file to Advisor A.",
  },
];

export const PROTOTYPE_LINKS = [
  { lane: "A" as const, label: "Manulife forms", url: "https://www.manulife.com/ca/en/personal/support/find-a-form" },
  { lane: "B" as const, label: "Advisor B library", url: "https://example.invalid/advisor-b/library" },
];

export function designs() {
  return {
    newsletters: NEWSLETTER_DESIGNS.map((item) => ({ id: item.id, name: item.name, detail: item.detail, kind: "newsletter" as const })),
    letters: ELETTER_DESIGNS.map((item) => ({ id: item.id, name: item.name, detail: item.detail, kind: "e-letter" as const })),
  };
}

export function contactOnLane(lane: Lane, idOrName: string) {
  const needle = idOrName.trim().toLowerCase();
  return PROTOTYPE_CONTACTS.find((person) => person.lane === lane && (person.id === needle || person.name.toLowerCase() === needle || person.email === needle));
}

export function fileOnLane(lane: Lane, idOrName: string) {
  const needle = idOrName.trim().toLowerCase();
  return PROTOTYPE_FILES.find((file) => file.lane === lane && (file.id === needle || file.name.toLowerCase().includes(needle)));
}
