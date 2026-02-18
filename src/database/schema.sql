-- Client Context MCP Database Schema
-- SQLite on tmpfs (ephemeral storage)

-- Documents table
CREATE TABLE IF NOT EXISTS documents (
    doc_id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Unified context entries table
-- Stores preferences, rules, and controls in a single table for simplified querying
CREATE TABLE IF NOT EXISTS context_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_id TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('preference', 'rule', 'control')),
    statement TEXT NOT NULL,
    scope TEXT,
    source TEXT,
    confidence TEXT CHECK (confidence IN ('high', 'medium', 'low')),
    conflicts_with TEXT,
    metadata TEXT,  -- JSON for category-specific fields
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (doc_id) REFERENCES documents(doc_id) ON DELETE CASCADE
);

-- Indexes for query performance
CREATE INDEX IF NOT EXISTS idx_context_doc ON context_entries(doc_id);
CREATE INDEX IF NOT EXISTS idx_context_category ON context_entries(category);
CREATE INDEX IF NOT EXISTS idx_context_scope ON context_entries(scope);

-- Full-text search index
-- Enables natural language search across all context entries
CREATE VIRTUAL TABLE IF NOT EXISTS context_fts USING fts5(
    statement,
    scope,
    source,
    content='context_entries',
    content_rowid='id'
);

-- Triggers to keep FTS index in sync with context_entries table
CREATE TRIGGER IF NOT EXISTS context_fts_insert AFTER INSERT ON context_entries BEGIN
    INSERT INTO context_fts(rowid, statement, scope, source)
    VALUES (NEW.id, NEW.statement, NEW.scope, NEW.source);
END;

CREATE TRIGGER IF NOT EXISTS context_fts_delete AFTER DELETE ON context_entries BEGIN
    INSERT INTO context_fts(context_fts, rowid, statement, scope, source)
    VALUES ('delete', OLD.id, OLD.statement, OLD.scope, OLD.source);
END;

CREATE TRIGGER IF NOT EXISTS context_fts_update AFTER UPDATE ON context_entries BEGIN
    INSERT INTO context_fts(context_fts, rowid, statement, scope, source)
    VALUES ('delete', OLD.id, OLD.statement, OLD.scope, OLD.source);
    INSERT INTO context_fts(rowid, statement, scope, source)
    VALUES (NEW.id, NEW.statement, NEW.scope, NEW.source);
END;

-- Server metadata
CREATE TABLE IF NOT EXISTS db_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Seed metadata
INSERT OR IGNORE INTO db_metadata (key, value) VALUES ('schema_version', '1');
INSERT OR IGNORE INTO db_metadata (key, value) VALUES ('server_name', 'client-context-mcp');
INSERT OR IGNORE INTO db_metadata (key, value) VALUES ('data_type', 'ephemeral');
INSERT OR IGNORE INTO db_metadata (key, value) VALUES ('domain', 'client-security-context');
