import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const migration = (name) => readFileSync(
  new URL(`../zm-control-room/worker-deploy/migrations/${name}`, import.meta.url),
  "utf8",
);

test("isolated ZM AI D1 migrations create the complete schema and are repeat-safe", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration("0001_initial.sql"));
    db.exec(migration("0002_ai_gateway.sql"));
    db.exec(migration("0003_atomic_ai_rate_limits.sql"));
    db.exec(migration("0004_cloud_conversations.sql"));
    db.exec(migration("0005_public_research.sql"));
    db.exec(migration("0006_openalex_research.sql"));
    db.exec(migration("0007_gdelt_news_search.sql"));
    db.exec(migration("0008_tavily_web_search.sql"));
    db.exec(migration("0009_firebase_auth_identities.sql"));
    db.exec(migration("0009_firebase_auth_identities.sql"));

    const tables = new Set(db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'"
    ).all().map((row) => row.name));

    for (const table of [
      "users", "system_config", "sessions", "auth_identities", "catalog_entries",
      "complimentary_grants", "audit_events", "ai_requests", "ai_rate_limits", "user_conversations", "research_rate_limits",
    ]) {
      assert.ok(tables.has(table), `missing table: ${table}`);
    }

    const provider = db.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='providers' AND item_key='cloudflare-workers-ai'"
    ).get();
    assert.equal(provider?.enabled, 1);
    const researchProvider = db.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='providers' AND item_key='wikipedia-public-api'"
    ).get();
    assert.equal(researchProvider?.enabled, 1);
    const openAlexProvider = db.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='providers' AND item_key='openalex-public-api'"
    ).get();
    assert.equal(openAlexProvider?.enabled, 1);
    const gdeltProvider = db.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='providers' AND item_key='gdelt-doc-api'"
    ).get();
    assert.equal(gdeltProvider?.enabled, 1);
    const tavilyProvider = db.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='providers' AND item_key='tavily-web-search'"
    ).get();
    assert.equal(tavilyProvider?.enabled, 1);

    const ownerIndex = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_zmai_single_owner'"
    ).get();
    assert.ok(ownerIndex, "single-owner uniqueness index must exist");
  } finally {
    db.close();
  }
});
