PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','owner')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_zmai_single_owner ON users(role) WHERE role = 'owner';

CREATE TABLE IF NOT EXISTS system_config (
  config_key TEXT PRIMARY KEY,
  config_value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_sessions_user ON sessions(user_id, expires_at);

CREATE TABLE IF NOT EXISTS catalog_entries (
  kind TEXT NOT NULL CHECK(kind IN ('features','providers','connectors','agents')),
  item_key TEXT NOT NULL,
  label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(kind,item_key)
);

CREATE TABLE IF NOT EXISTS complimentary_grants (
  id TEXT PRIMARY KEY,
  grantor_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  revoked_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(grantor_id) REFERENCES users(id),
  FOREIGN KEY(recipient_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_zmai_grants_recipient ON complimentary_grants(recipient_id, starts_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_zmai_grants_grantor ON complimentary_grants(grantor_id, created_at);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_zmai_audit_created ON audit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_zmai_audit_target ON audit_events(target_type,target_id,created_at DESC);

INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled) VALUES
 ('features','assistant.chat','AI chat',1),
 ('features','assistant.reasoning','Advanced reasoning',1),
 ('features','assistant.coding','Coding assistant',1),
 ('features','research.search','Web research',1),
 ('features','files.analyze','Document analysis',1),
 ('features','files.office.export','Office export',1),
 ('features','images.generate','Image generation',1),
 ('features','audio.voice','Voice features',1),
 ('features','agents.run','Agent runs',1),
 ('features','connectors.manage','Connected apps',1),
 ('features','services.center','Services centre',1);


-- Minimal operational telemetry for AI calls. Prompt and response contents are never stored.
CREATE TABLE IF NOT EXISTS ai_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  input_chars INTEGER NOT NULL DEFAULT 0,
  output_chars INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('started','success','failed')),
  latency_ms INTEGER NOT NULL DEFAULT 0,
  -- Kept on the server only (migration 0012); the app gets one plain Arabic line.
  error_detail TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_ai_requests_user_time ON ai_requests(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS ai_latency_samples (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  difficulty TEXT NOT NULL DEFAULT '',
  streamed INTEGER NOT NULL DEFAULT 0,
  first_token_ms INTEGER NOT NULL DEFAULT 0,
  total_ms INTEGER NOT NULL DEFAULT 0,
  output_chars INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_zmai_ai_latency_samples_time ON ai_latency_samples(created_at DESC);

INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','cloudflare-workers-ai','Cloudflare Workers AI',1);
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','wikipedia-public-api','Wikipedia Public API',1);
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','crossref-public-api','Crossref Scholarly Metadata API',1);

CREATE TABLE IF NOT EXISTS research_rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  PRIMARY KEY(user_id, window_start),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_research_rate_limits_window ON research_rate_limits(window_start);

CREATE TABLE IF NOT EXISTS service_rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  PRIMARY KEY(user_id, window_start),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_service_rate_limits_window ON service_rate_limits(window_start);

CREATE TABLE IF NOT EXISTS ai_rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  PRIMARY KEY(user_id, window_start),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_ai_rate_limits_window ON ai_rate_limits(window_start);

-- Cloud-synced conversation history is opt-in at the client. Rows are account-scoped.
CREATE TABLE IF NOT EXISTS user_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  messages_json TEXT NOT NULL,
  message_count INTEGER NOT NULL CHECK(message_count BETWEEN 1 AND 40),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_conversations_user_updated
  ON user_conversations(user_id, updated_at DESC);


INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','openalex-public-api','OpenAlex Scholarly Works API',1);

INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','gdelt-doc-api','GDELT News Search API',1);

INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','tavily-web-search','Tavily General Web Search',1);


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
