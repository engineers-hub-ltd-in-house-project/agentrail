-- Migration: 0001_initial_schema
-- agentrail initial database schema

-- Lucia Auth: ユーザー
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  google_id TEXT UNIQUE NOT NULL,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Lucia Auth: セッション
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- エージェントセッション（コーディングセッション）
CREATE TABLE agent_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  agent_type TEXT NOT NULL DEFAULT 'claude-code',
  project_path TEXT,
  started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME,
  metadata_json TEXT
);

-- フックイベント
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(id),
  event_type TEXT NOT NULL,
  tool_name TEXT,
  action TEXT NOT NULL,
  input_summary TEXT,
  output_summary TEXT,
  duration_ms INTEGER,
  guardrail_rule_id TEXT,
  guardrail_category TEXT,
  guardrail_severity TEXT,
  timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
  metadata_json TEXT
);

-- ガードレールルール（DB 管理、ダッシュボードから CRUD）
CREATE TABLE guardrail_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  agent_type TEXT NOT NULL DEFAULT '*',
  event_type TEXT NOT NULL,
  matcher_pattern TEXT NOT NULL,
  rule_type TEXT NOT NULL,
  rule_config_json TEXT NOT NULL,
  priority INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 品質スコア
CREATE TABLE quality_scores (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  file_path TEXT NOT NULL,
  security_score REAL NOT NULL,
  complexity_score REAL NOT NULL,
  type_safety_score REAL NOT NULL,
  overall_score REAL NOT NULL,
  issues_json TEXT,
  computed_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- インデックス
CREATE INDEX idx_agent_sessions_user ON agent_sessions(user_id);
CREATE INDEX idx_agent_sessions_started ON agent_sessions(started_at);
CREATE INDEX idx_events_session ON events(session_id);
CREATE INDEX idx_events_timestamp ON events(timestamp);
CREATE INDEX idx_events_tool ON events(tool_name);
CREATE INDEX idx_events_action ON events(action);
CREATE INDEX idx_guardrail_rules_user ON guardrail_rules(user_id);
CREATE INDEX idx_quality_scores_event ON quality_scores(event_id);
CREATE INDEX idx_quality_scores_overall ON quality_scores(overall_score);
