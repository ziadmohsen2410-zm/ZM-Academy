import test from "node:test";
import assert from "node:assert/strict";
import { isEntitlementAllowed, normalizeGrantScope, resolveEntitlements } from "../zm-control-room/backend/policy.js";

test("owner bypasses ZM product limits but not emergency disables or hard denies", () => {
  const result = resolveEntitlements({
    isOwner: true,
    catalogFeatures: ["assistant.chat", "agents.run", "billing.checkout"],
    hardDenied: ["billing.checkout"],
    emergencyDisabled: ["agents.run"]
  });
  assert.equal(result.accessMode, "owner_full_access");
  assert.equal(result.zmProductLimits.unlimited, true);
  assert.equal(result.features["assistant.chat"], true);
  assert.equal(result.features["agents.run"], false);
  assert.equal(result.features["billing.checkout"], false);
  assert.equal(result.externalConstraints.upstreamProviderQuotasApply, true);
});

test("complimentary grants unlock only their explicit features", () => {
  const grants = [{ scope: { features: ["assistant.chat"], allFeatures: false } }];
  assert.equal(isEntitlementAllowed("assistant.chat", { grants }), true);
  assert.equal(isEntitlementAllowed("assistant.coding", { grants }), false);
});

test("expired, future, and revoked grants do not unlock features", () => {
  for (const grant of [
    { scope: { allFeatures: true }, expired: true },
    { scope: { allFeatures: true }, notStarted: true },
    { scope: { allFeatures: true }, revokedAt: "2026-12-06T00:00:00Z" }
  ]) {
    assert.equal(isEntitlementAllowed("assistant.chat", { grants: [grant] }), false);
  }
});

test("security denies and emergency disables take precedence over owner and grants", () => {
  assert.equal(isEntitlementAllowed("assistant.chat", { isOwner: true, hardDenied: ["assistant.chat"] }), false);
  assert.equal(isEntitlementAllowed("assistant.chat", { isOwner: true, emergencyDisabled: ["assistant.chat"] }), false);
});

test("grant scopes reject malformed identifiers and ambiguous all-feature combinations", () => {
  assert.deepEqual(normalizeGrantScope({ features: ["assistant.chat"] }), {
    allFeatures: false, features: ["assistant.chat"], providers: [], connectors: [], agents: []
  });
  assert.throws(() => normalizeGrantScope({ features: ["../owner"] }));
  assert.throws(() => normalizeGrantScope({ allFeatures: true, features: ["assistant.chat"] }));
  assert.throws(() => normalizeGrantScope({}));
});
