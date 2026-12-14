import test from "node:test";
import assert from "node:assert/strict";
import { grantStatus, isEntitlementAllowed, normalizeGrantScope, resolveEntitlements } from "../zm-control-room/backend/policy.js";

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

test("an all-features grant covers providers, connectors and agents too", () => {
  // The owner's panel offers one tick called "all features". A chat answer needs
  // the provider as well as the feature, so that tick has to mean every kind.
  const result = resolveEntitlements({
    grants: [{ scope: { allFeatures: true, features: [], providers: [], connectors: [], agents: [] } }],
    catalogFeatures: ["assistant.chat", "images.generate"],
    catalogProviders: ["google-ai-studio", "cloudflare-workers-ai"],
    catalogConnectors: ["github.read"],
    catalogAgents: ["research-agent"]
  });
  assert.equal(result.features["assistant.chat"], true);
  assert.equal(result.features["images.generate"], true);
  assert.equal(result.providers["google-ai-studio"], true);
  assert.equal(result.providers["cloudflare-workers-ai"], true);
  assert.equal(result.connectors["github.read"], true);
  assert.equal(result.agents["research-agent"], true);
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

test("provider, connector, and agent grants remain limited to their selected catalog IDs", () => {
  const result = resolveEntitlements({
    grants: [{ scope: { providers: ["openai"], connectors: ["github.read"], agents: [] } }],
    catalogProviders: ["openai", "anthropic"],
    catalogConnectors: ["github.read", "google.drive"],
    catalogAgents: ["research-agent"]
  });
  assert.equal(result.providers.openai, true);
  assert.equal(result.providers.anthropic, false);
  assert.equal(result.connectors["github.read"], true);
  assert.equal(result.connectors["google.drive"], false);
  assert.equal(result.agents["research-agent"], false);
});

test("owner scoped provider, connector, and agent access still obeys emergency and hard denies", () => {
  const result = resolveEntitlements({
    isOwner: true,
    catalogProviders: ["provider.safe", "provider.blocked"],
    catalogConnectors: ["connector.read", "connector.disabled"],
    catalogAgents: ["agent.safe", "agent.denied"],
    hardDenied: ["provider.blocked", "agent.denied"],
    emergencyDisabled: ["connector.disabled"]
  });
  assert.equal(result.providers["provider.safe"], true);
  assert.equal(result.providers["provider.blocked"], false);
  assert.equal(result.connectors["connector.read"], true);
  assert.equal(result.connectors["connector.disabled"], false);
  assert.equal(result.agents["agent.safe"], true);
  assert.equal(result.agents["agent.denied"], false);
  assert.equal(result.zmProductLimits.unlimited, true);
});

test("expired and revoked grants do not label an account as complimentary", () => {
  const result = resolveEntitlements({
    grants: [{ scope: { allFeatures: true }, expired: true }],
    catalogFeatures: ["assistant.chat"]
  });
  assert.equal(result.accessMode, "free");
  assert.equal(result.features["assistant.chat"], false);
});


test("grant status distinguishes scheduled, active, expired, and revoked records", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  assert.equal(grantStatus({ startsAt: "2026-12-07T00:00:00.000Z" }, now), "scheduled");
  assert.equal(grantStatus({ startsAt: "2026-12-06T00:00:00.000Z" }, now), "active");
  assert.equal(grantStatus({ startsAt: "2026-12-01T00:00:00.000Z", expiresAt: "2026-12-06T11:59:59.000Z" }, now), "expired");
  assert.equal(grantStatus({ revokedAt: "2026-12-05T00:00:00.000Z" }, now), "revoked");
});
