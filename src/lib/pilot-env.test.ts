import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPilot, pilotDestinationLine, pilotDropboxAllowed, pilotJobsArmed, pilotMailRefusal, pilotRecipientAllowed, pilotTestRecipients } from "./pilot-env.ts";

const pilot = { UA_HOST_ENV: "pilot", UA_RELEASE_ENV: "pilot", UA_PILOT_TEST_RECIPIENTS: "Owner@Example.com, other@example.com" };

describe("private pilot", () => {
  it("is not the staging host and does not arm jobs by default", () => {
    assert.equal(isPilot({ UA_HOST_ENV: "staging", UA_RELEASE_ENV: "staging" }), false);
    assert.equal(isPilot({ UA_HOST_ENV: "pilot", UA_RELEASE_ENV: "staging" }), false);
    assert.equal(isPilot(pilot), true);
    assert.equal(pilotJobsArmed({ ...pilot, UA_JOBS_EXECUTE: "1" }), false);
    assert.equal(pilotJobsArmed({ ...pilot, UA_JOBS_EXECUTE: "1", UA_PILOT_JOBS: "1" }), true);
    assert.equal(pilotJobsArmed({ ...pilot, UA_JOBS_EXECUTE: "1", UA_PILOT_JOBS: "1", UA_OUTBOUND_BLOCK: "1" }), false);
  });

  it("sends only to named test destinations and saves only in the pilot folder", () => {
    assert.deepEqual(pilotTestRecipients(pilot), ["owner@example.com", "other@example.com"]);
    assert.equal(pilotRecipientAllowed("owner@example.com", pilot).ok, true);
    assert.equal(pilotRecipientAllowed("client@example.com", pilot).ok, false);
    assert.match(pilotRecipientAllowed("owner@example.com", { ...pilot, UA_PILOT_TEST_RECIPIENTS: "" }).error || "", /Set the pilot test destinations/);
    assert.equal(pilotRecipientAllowed("client@example.com", { UA_HOST_ENV: "staging", UA_RELEASE_ENV: "staging" }).ok, true);
    assert.equal(pilotDropboxAllowed("/Pilot Tests/Casey", pilot).ok, true);
    assert.equal(pilotDropboxAllowed("/Clients/Casey", pilot).ok, false);
    assert.equal(pilotDropboxAllowed("/Clients/Casey", { UA_HOST_ENV: "staging", UA_RELEASE_ENV: "staging" }).ok, true);
    assert.equal(pilotMailRefusal("owner@example.com", pilot), "");
    assert.match(pilotMailRefusal("client@example.com", pilot), /not a pilot test destination/);
    assert.match(pilotMailRefusal("owner@example.com", { ...pilot, UA_OUTBOUND_BLOCK: "1" }), /Outbound mail is blocked/);
    assert.match(pilotMailRefusal("owner@example.com", { ...pilot, UA_BUDGET_HALT_OPENAI: "1" }), /^$/);
    assert.match(pilotMailRefusal("owner@example.com", { ...pilot, UA_BUDGET_HALT_MAIL: "1" }), /mail budget/);
    assert.equal(pilotDestinationLine(" Info@Zangenehlaw.ca ", pilot), "Pilot test destination: info@zangenehlaw.ca is not allowed. Approval would not create the meeting or send an invitation. Nothing was changed.");
    assert.equal(pilotDestinationLine("info@zangenehlaw.ca", { ...pilot, UA_PILOT_TEST_RECIPIENTS: "info@zangenehlaw.ca" }), "Pilot test destination: info@zangenehlaw.ca is allowed.");
    assert.equal(pilotDestinationLine("info@zangenehlaw.ca", { UA_HOST_ENV: "staging", UA_RELEASE_ENV: "staging" }), "");
    assert.doesNotMatch(pilotDestinationLine("info@zangenehlaw.ca", pilot), /owner@example.com|other@example.com/);
  });
});
