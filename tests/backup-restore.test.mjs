import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createDatabaseBackup, restoreDatabaseBackup, validateDatabaseBackup } from "../worker.js";

function fakeD1(db) {
  const prepare = (sql) => {
    let values = [];
    const statement = {
      sql,
      bind(...next) { values = next; return statement; },
      async all() { return { results: db.prepare(sql).all(...values) }; },
      async first() { return db.prepare(sql).get(...values) || null; },
      async run() {
        const result = db.prepare(sql).run(...values);
        return { success: true, meta: { changes: Number(result.changes || 0) } };
      },
      execute() { return db.prepare(sql).run(...values); }
    };
    return statement;
  };
  return {
    prepare,
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map(statement => statement.execute());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  };
}

function seededEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE admin_users (id INTEGER PRIMARY KEY, username TEXT NOT NULL, password_hash TEXT NOT NULL);
    CREATE TABLE subjects (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, subject_id INTEGER NOT NULL REFERENCES subjects(id), title TEXT NOT NULL);
    CREATE TABLE admin_sessions (id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL);
    CREATE TABLE app_secrets (id INTEGER PRIMARY KEY, secret_value TEXT NOT NULL);
    CREATE TABLE backup_runs (id INTEGER PRIMARY KEY, type TEXT NOT NULL);
    INSERT INTO admin_users VALUES (1, 'owner', 'pbkdf2$hash');
    INSERT INTO subjects VALUES (10, 'Logic');
    INSERT INTO materials VALUES (100, 10, 'Lesson');
    INSERT INTO admin_sessions VALUES (1, 'live-session');
    INSERT INTO app_secrets VALUES (1, 'must-not-export');
    INSERT INTO backup_runs VALUES (1, 'export');
  `);
  return { db, env: { DB: fakeD1(db) } };
}

test("database backup round-trips account hashes and related rows without secrets or sessions", async () => {
  const { db, env } = seededEnv();
  const backup = await createDatabaseBackup(env, "2026-12-29T00:00:00.000Z");
  assert.equal(backup.format, "zm-academy-restorable-backup");
  assert.equal(backup.version, 4);
  assert.equal(backup.restorable, true);
  assert.equal(backup.tables.admin_users[0].password_hash, "pbkdf2$hash");
  assert.equal(backup.tables.admin_sessions, undefined);
  assert.equal(backup.tables.app_secrets, undefined);
  assert.ok(!JSON.stringify(backup).includes("must-not-export"));
  assert.ok(!JSON.stringify(backup).includes("live-session"));
  await validateDatabaseBackup(backup);

  db.exec("DELETE FROM materials; UPDATE subjects SET name='Changed'; DELETE FROM admin_users;");
  const result = await restoreDatabaseBackup(env, backup);
  assert.equal(result.restored_tables, 3);
  assert.equal(db.prepare("SELECT username FROM admin_users WHERE id=1").get().username, "owner");
  assert.equal(db.prepare("SELECT name FROM subjects WHERE id=10").get().name, "Logic");
  assert.equal(db.prepare("SELECT title FROM materials WHERE id=100").get().title, "Lesson");
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM admin_sessions").get().c, 0);
  assert.equal(db.prepare("SELECT secret_value FROM app_secrets WHERE id=1").get().secret_value, "must-not-export");
});

test("tampered backup is rejected before restore deletes current data", async () => {
  const { db, env } = seededEnv();
  const backup = await createDatabaseBackup(env);
  backup.tables.subjects[0].name = "Tampered";
  await assert.rejects(() => restoreDatabaseBackup(env, backup), /checksum mismatch/);
  assert.equal(db.prepare("SELECT name FROM subjects WHERE id=10").get().name, "Logic");
});

test("preview deterministically disables exam AI and is the only restore-enabled config", () => {
  const worker = fs.readFileSync("worker.js", "utf8");
  const preview = fs.readFileSync("wrangler.preview.toml", "utf8");
  const production = fs.readFileSync("wrangler.toml", "utf8");
  assert.match(worker, /env\.DISABLE_EXAM_AI === '1'/);
  assert.match(preview, /DISABLE_EXAM_AI = "1"/);
  assert.match(preview, /ALLOW_BACKUP_RESTORE = "1"/);
  assert.doesNotMatch(production, /DISABLE_EXAM_AI|ALLOW_BACKUP_RESTORE/);
  assert.match(worker, /env\.ALLOW_BACKUP_RESTORE!=='1'/);
  assert.match(worker, /admin\.role!=='super_admin'/);
});
