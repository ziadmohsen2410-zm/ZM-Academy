-- Firebase-backed sign-in identities. A Firebase UID is the stable identity across linked providers.
CREATE TABLE IF NOT EXISTS auth_identities (
  provider TEXT NOT NULL CHECK(provider IN ('firebase')),
  provider_uid TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  email_verified INTEGER NOT NULL DEFAULT 1 CHECK(email_verified IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(provider, provider_uid),
  UNIQUE(provider, user_id),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_auth_identities_user ON auth_identities(user_id);
CREATE INDEX IF NOT EXISTS idx_zmai_auth_identities_email ON auth_identities(email COLLATE NOCASE);
