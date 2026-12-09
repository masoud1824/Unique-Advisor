import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assistantPieces } from "./assistant-reply.ts";
import { deskBuildLabel, loadedDeskCommit } from "./desk-build.ts";

describe("desk build chip", () => {
  it("shows the loaded commit before a server answer", () => {
    assert.equal(deskBuildLabel("463d6f88da55"), "Build 463d6f88da55");
    assert.equal(loadedDeskCommit(), "local");
  });

  it("shows the server commit when it is not the loaded bundle", () => {
    assert.equal(deskBuildLabel("463d6f88da55", { commit: "9a64d2add466", env: "production" }), "Build 463d6f88da55 · server 9a64d2add466");
  });

  it("shows the server environment when the commits match", () => {
    assert.equal(deskBuildLabel("463d6f88da55", { commit: "463d6f88da55", env: "production" }), "Build 463d6f88da55 · production");
  });
});

describe("reply display", () => {
  it("does not remove a Ref line", () => {
    const raw = "That file was not returned.\n\nRef 463d6f88da55 abcd1234 env=production host=unique-advisor-pilot-unique-advisor.vercel.app handler=dispatchTypedAdvisor";
    const visible = assistantPieces(raw).map((piece) => "text" in piece ? piece.text : piece.label).join("");
    assert.equal(visible, raw);
  });
});
