import assert from "node:assert/strict";
import test from "node:test";
import { normalizeZoomCredential, zoomProviderFailure } from "./zoom-provider-error.ts";

test("invalid_client is explained without echoing the provider body", () => {
  const raw = JSON.stringify({
    reason: "Invalid client_id or client_secret",
    error: "invalid_client",
    access_token: "supersecretvalue1234567890extra",
  });
  const message = zoomProviderFailure(raw);
  assert.match(message, /do not match/);
  assert.equal(message.includes("supersecret"), false);
  assert.equal(message.includes("access_token"), false);
  assert.equal(message.includes("{"), false);
});

test("a normal Zoom refusal is shortened and does not keep a long token", () => {
  const message = zoomProviderFailure("temporarily unavailable token=abcdefghijklmnopqrstuvwxyz0123456789");
  assert.match(message, /Nothing was connected/);
  assert.equal(message.includes("abcdefghijklmnopqrstuvwxyz"), false);
});

test("saved credentials are trimmed and a mask or email is refused", () => {
  const trimmed = normalizeZoomCredential(" lg0sIKwESLOJb2yo17cugQ ", "  development-secret  ");
  assert.equal(trimmed.ok, true);
  if (trimmed.ok) {
    assert.equal(trimmed.clientId, "lg0sIKwESLOJb2yo17cugQ");
    assert.equal(trimmed.clientSecret, "development-secret");
  }
  assert.equal(normalizeZoomCredential("lg0sIKwESLOJb2yo17cugQ", "advisor@example.com").ok, false);
  assert.equal(normalizeZoomCredential("lg0sIKwESLOJb2yo17cugQ", "••••••••abcd").ok, false);
  assert.equal(normalizeZoomCredential("lg0sIKwESLOJb2yo17cugQ", "lg0sIKwESLOJb2yo17cugQ").ok, false);
});
