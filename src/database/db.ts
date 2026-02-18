/**
 * Database Layer – SQLite singleton with FTS5 support
 *
 * Provides all CRUD operations for documents and context entries.
 * Uses WAL mode for concurrent read performance and FTS5 for full-text search.
 */

import Database from 'better-sqlite3';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  Category,
  ConfidenceLevel,
  ContextEntry,
  Document,
  SearchResult,
  HasControlResult,
  ContextMetadata,
  ClearAllResponse,
  Preference,
  Rule,
  Control,
} from '../types.js';

const _dbModuleFile = fileURLToPath(import.meta.url);
const _dbModuleDir = dirname(_dbModuleFile);

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

let db: Database.Database | null = null;

const DB_PATH = process.env.DB_PATH || join(process.cwd(), 'data', 'context.db');

export function getDatabase(): Database.Database {
  if (db) return db;

  // Ensure the data directory exists
  const dir = dirname(DB_PATH);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  db = new Database(DB_PATH);

  // Performance pragmas
  db.pragma('journal_mode = WAL');
  db.pragma('cache_size = -65536'); // 64 MB
  db.pragma('temp_store = MEMORY');
  db.pragma('foreign_keys = ON');

  // Initialize schema
  const schema = readFileSync(join(_dbModuleDir, 'schema.sql'), 'utf-8');
  db.exec(schema);

  return db;
}

export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Safely parse a JSON metadata string, returning {} on failure. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function safeParseMeta(raw: string | null | undefined): Record<string, any> {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Document operations
// ---------------------------------------------------------------------------

export function insertDocument(docId: string, filename: string): Document {
  const db = getDatabase();
  db.prepare('INSERT INTO documents (doc_id, filename) VALUES (?, ?)').run(docId, filename);
  return db.prepare('SELECT * FROM documents WHERE doc_id = ?').get(docId) as Document;
}

export function getDocument(docId: string): Document | undefined {
  return getDatabase()
    .prepare('SELECT * FROM documents WHERE doc_id = ?')
    .get(docId) as Document | undefined;
}

export function deleteDocument(docId: string): void {
  getDatabase().prepare('DELETE FROM documents WHERE doc_id = ?').run(docId);
}

// ---------------------------------------------------------------------------
// Context entry operations
// ---------------------------------------------------------------------------

export function insertContextEntry(entry: {
  doc_id: string;
  category: Category;
  statement: string;
  scope?: string;
  source?: string;
  confidence: ConfidenceLevel;
  conflicts_with?: string;
  metadata: string; // JSON
}): number {
  const result = getDatabase()
    .prepare(
      `INSERT INTO context_entries (doc_id, category, statement, scope, source, confidence, conflicts_with, metadata)
       VALUES (@doc_id, @category, @statement, @scope, @source, @confidence, @conflicts_with, @metadata)`
    )
    .run(entry);
  return result.lastInsertRowid as number;
}

export function insertPreference(docId: string, pref: Preference): number {
  return insertContextEntry({
    doc_id: docId,
    category: 'preference',
    statement: pref.statement,
    scope: pref.scope,
    source: pref.source,
    confidence: pref.confidence,
    conflicts_with: pref.conflicts_with,
    metadata: JSON.stringify({
      primary_choice: pref.primary_choice,
      acceptable_alternatives: pref.acceptable_alternatives,
      binding: pref.binding,
    }),
  });
}

export function insertRule(docId: string, rule: Rule): number {
  return insertContextEntry({
    doc_id: docId,
    category: 'rule',
    statement: rule.statement,
    scope: rule.scope,
    source: rule.source,
    confidence: rule.confidence,
    conflicts_with: rule.conflicts_with,
    metadata: JSON.stringify({
      binding: rule.binding,
    }),
  });
}

export function insertControl(docId: string, control: Control): number {
  return insertContextEntry({
    doc_id: docId,
    category: 'control',
    statement: control.description,
    scope: control.coverage,
    source: undefined,
    confidence: control.confidence,
    conflicts_with: undefined,
    metadata: JSON.stringify({
      control_name: control.control_name,
      control_type: control.control_type,
      coverage: control.coverage,
      status: control.status,
      aliases: control.aliases,
    }),
  });
}

/**
 * Bulk-insert an extraction result for a document.
 * Wraps all inserts in a single transaction for performance.
 */
export function insertExtractionResult(
  docId: string,
  result: { preferences: Preference[]; rules: Rule[]; controls: Control[] }
): void {
  const db = getDatabase();
  const tx = db.transaction(() => {
    for (const pref of result.preferences) insertPreference(docId, pref);
    for (const rule of result.rules) insertRule(docId, rule);
    for (const ctrl of result.controls) insertControl(docId, ctrl);
  });
  tx();
}

// ---------------------------------------------------------------------------
// Query operations
// ---------------------------------------------------------------------------

/**
 * Sanitize user input for FTS5 MATCH queries.
 * Removes FTS5 operators and special syntax to prevent query errors.
 */
function sanitizeFtsQuery(query: string): string {
  let sanitized = query
    .replace(/["*(){}[\]^~:/\\]/g, ' ')
    .replace(/\b(AND|OR|NOT|NEAR)\b/gi, '')
    .trim()
    .replace(/\s+/g, ' ');

  if (!sanitized) return '';

  const terms = sanitized.split(' ').filter(Boolean);
  return terms.map(t => `"${t}"`).join(' ');
}

export function searchContext(
  query: string,
  category?: Category,
  limit = 20
): SearchResult[] {
  // Guard against extremely long inputs
  if (query.length > 1000) query = query.slice(0, 1000);

  const sanitized = sanitizeFtsQuery(query);
  if (!sanitized) return [];

  const db = getDatabase();

  let sql = `
    SELECT ce.*, bm25(context_fts) AS rank
    FROM context_fts fts
    JOIN context_entries ce ON ce.id = fts.rowid
    WHERE context_fts MATCH ?
  `;
  const params: unknown[] = [sanitized];

  if (category) {
    sql += ' AND ce.category = ?';
    params.push(category);
  }

  sql += ' ORDER BY rank LIMIT ?';
  params.push(limit);

  let rows: (ContextEntry & { rank: number })[];
  try {
    rows = db.prepare(sql).all(...params) as (ContextEntry & { rank: number })[];
  } catch {
    // FTS5 MATCH can fail on edge-case syntax; return empty results gracefully
    return [];
  }

  return rows.map((row) => {
    const meta = safeParseMeta(row.metadata);
    const base: SearchResult = {
      type: row.category,
      statement: row.statement,
      scope: row.scope,
      source: row.source,
      relevance: Math.abs(row.rank), // BM25 returns negative scores; abs() makes higher = more relevant
      confidence: row.confidence,
    };

    if (row.category === 'control') {
      base.control_name = meta.control_name;
      base.status = meta.status;
      base.coverage = meta.coverage;
    } else if (row.category === 'preference') {
      base.primary_choice = meta.primary_choice;
      base.acceptable_alternatives = meta.acceptable_alternatives;
      base.binding = meta.binding;
    } else if (row.category === 'rule') {
      base.binding = meta.binding;
    }

    return base;
  });
}

export function hasControl(name: string): HasControlResult {
  // Guard against extremely long inputs
  if (name.length > 500) name = name.slice(0, 500);

  const db = getDatabase();
  const nameLower = name.toLowerCase();

  // 1. Exact match on control_name (via metadata JSON)
  const rows = db
    .prepare(
      `SELECT id, statement, metadata FROM context_entries WHERE category = 'control'`
    )
    .all() as Pick<ContextEntry, 'id' | 'statement' | 'metadata'>[];

  for (const row of rows) {
    const meta = safeParseMeta(row.metadata);
    const controlName = (meta.control_name || '').toLowerCase();
    const aliases: string[] = (meta.aliases || []).map((a: string) => a.toLowerCase());

    if (controlName === nameLower || aliases.includes(nameLower)) {
      return {
        exists: true,
        control_name: meta.control_name,
        status: meta.status,
        coverage: meta.coverage,
        description: row.statement,
      };
    }
  }

  // 2. Fuzzy substring match for suggestions
  const similar: string[] = [];
  for (const row of rows) {
    const meta = safeParseMeta(row.metadata);
    const controlName = (meta.control_name || '').toLowerCase();
    const aliases: string[] = (meta.aliases || []).map((a: string) => a.toLowerCase());
    const all = [controlName, ...aliases];

    for (const term of all) {
      if (term.includes(nameLower) || nameLower.includes(term)) {
        similar.push(meta.control_name);
        break;
      }
    }
  }

  return {
    exists: false,
    searched_for: name,
    similar_controls: [...new Set(similar)],
  };
}

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

export function getContextMetadata(): ContextMetadata {
  const db = getDatabase();

  const prefCount = (
    db.prepare(`SELECT COUNT(*) as cnt FROM context_entries WHERE category = 'preference'`).get() as { cnt: number }
  ).cnt;

  const ruleCount = (
    db.prepare(`SELECT COUNT(*) as cnt FROM context_entries WHERE category = 'rule'`).get() as { cnt: number }
  ).cnt;

  const controlRows = db
    .prepare(`SELECT metadata FROM context_entries WHERE category = 'control'`)
    .all() as { metadata: string }[];

  const controls = controlRows.map((r) => {
    const m = safeParseMeta(r.metadata);
    return { name: m.control_name, status: m.status, type: m.control_type };
  });

  const categories = [
    ...new Set(
      db
        .prepare(`SELECT DISTINCT scope FROM context_entries WHERE scope IS NOT NULL`)
        .all()
        .map((r) => (r as { scope: string }).scope)
    ),
  ];

  return {
    preferences_count: prefCount,
    rules_count: ruleCount,
    controls,
    categories,
  };
}

// ---------------------------------------------------------------------------
// Update / correct extraction
// ---------------------------------------------------------------------------

export function deleteEntriesForDocument(docId: string): {
  preferences_deleted: number;
  rules_deleted: number;
  controls_deleted: number;
} {
  const db = getDatabase();
  const counts = {
    preferences_deleted: (
      db
        .prepare(`SELECT COUNT(*) as cnt FROM context_entries WHERE doc_id = ? AND category = 'preference'`)
        .get(docId) as { cnt: number }
    ).cnt,
    rules_deleted: (
      db
        .prepare(`SELECT COUNT(*) as cnt FROM context_entries WHERE doc_id = ? AND category = 'rule'`)
        .get(docId) as { cnt: number }
    ).cnt,
    controls_deleted: (
      db
        .prepare(`SELECT COUNT(*) as cnt FROM context_entries WHERE doc_id = ? AND category = 'control'`)
        .get(docId) as { cnt: number }
    ).cnt,
  };
  db.prepare('DELETE FROM context_entries WHERE doc_id = ?').run(docId);
  return counts;
}

// ---------------------------------------------------------------------------
// Clear all
// ---------------------------------------------------------------------------

export function clearAllData(): ClearAllResponse {
  const db = getDatabase();

  const prefCount = (
    db.prepare(`SELECT COUNT(*) as cnt FROM context_entries WHERE category = 'preference'`).get() as { cnt: number }
  ).cnt;
  const ruleCount = (
    db.prepare(`SELECT COUNT(*) as cnt FROM context_entries WHERE category = 'rule'`).get() as { cnt: number }
  ).cnt;
  const controlCount = (
    db.prepare(`SELECT COUNT(*) as cnt FROM context_entries WHERE category = 'control'`).get() as { cnt: number }
  ).cnt;

  db.exec('DELETE FROM context_entries');
  db.exec('DELETE FROM documents');

  return {
    status: 'cleared',
    preferences_deleted: prefCount,
    rules_deleted: ruleCount,
    controls_deleted: controlCount,
  };
}

export function getEntriesForDocument(docId: string): ContextEntry[] {
  return getDatabase()
    .prepare('SELECT * FROM context_entries WHERE doc_id = ?')
    .all(docId) as ContextEntry[];
}
