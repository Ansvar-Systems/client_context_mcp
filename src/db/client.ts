/**
 * Database Client for Client Context MCP
 *
 * SQLite database with FTS5 full-text search support
 * Runs on tmpfs for ephemeral storage (data cleared on container restart)
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  Document,
  ContextEntry,
  Category,
  Preference,
  Rule,
  Control,
  ExtractionResult,
  SearchResult,
  ContextMetadata,
  ConfidenceLevel,
  DocumentNotFoundError,
} from '../types';

export class DatabaseClient {
  private db: Database.Database;

  constructor(dbPath?: string) {
    // Default to /app/data in production, ./data in development
    const defaultPath = process.env.NODE_ENV === 'production'
      ? '/app/data/context.db'
      : './data/context.db';

    this.db = new Database(dbPath || defaultPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.initialize();
  }

  /**
   * Initialize database schema
   */
  private initialize(): void {
    const schemaPath = join(__dirname, 'schema.sql');
    const schema = readFileSync(schemaPath, 'utf-8');
    this.db.exec(schema);
  }

  // ============================================
  // Document Operations
  // ============================================

  /**
   * Insert a new document record
   */
  insertDocument(doc_id: string, filename: string): Document {
    const stmt = this.db.prepare(`
      INSERT INTO documents (doc_id, filename)
      VALUES (?, ?)
      RETURNING *
    `);

    return stmt.get(doc_id, filename) as Document;
  }

  /**
   * Get document by ID
   */
  getDocument(doc_id: string): Document | undefined {
    const stmt = this.db.prepare(`
      SELECT * FROM documents WHERE doc_id = ?
    `);

    return stmt.get(doc_id) as Document | undefined;
  }

  /**
   * Delete document and all associated context entries (CASCADE)
   */
  deleteDocument(doc_id: string): void {
    const stmt = this.db.prepare(`
      DELETE FROM documents WHERE doc_id = ?
    `);

    stmt.run(doc_id);
  }

  // ============================================
  // Context Entry Operations
  // ============================================

  /**
   * Insert context entries from extraction result
   */
  insertContextEntries(doc_id: string, extraction: ExtractionResult): void {
    const stmt = this.db.prepare(`
      INSERT INTO context_entries (
        doc_id, category, statement, scope, source, confidence, conflicts_with, metadata
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insert = this.db.transaction((entries: Array<{
      category: Category;
      statement: string;
      scope?: string;
      source?: string;
      confidence: ConfidenceLevel;
      conflicts_with?: string;
      metadata: any;
    }>) => {
      for (const entry of entries) {
        stmt.run(
          doc_id,
          entry.category,
          entry.statement,
          entry.scope || null,
          entry.source || null,
          entry.confidence,
          entry.conflicts_with || null,
          JSON.stringify(entry.metadata)
        );
      }
    });

    // Convert preferences to entries
    const preferenceEntries = extraction.preferences.map(p => ({
      category: 'preference' as Category,
      statement: p.statement,
      scope: p.scope,
      source: p.source,
      confidence: p.confidence,
      conflicts_with: p.conflicts_with,
      metadata: {
        primary_choice: p.primary_choice,
        acceptable_alternatives: p.acceptable_alternatives,
        binding: p.binding,
      },
    }));

    // Convert rules to entries
    const ruleEntries = extraction.rules.map(r => ({
      category: 'rule' as Category,
      statement: r.statement,
      scope: r.scope,
      source: r.source,
      confidence: r.confidence,
      conflicts_with: r.conflicts_with,
      metadata: {
        binding: r.binding,
      },
    }));

    // Convert controls to entries
    const controlEntries = extraction.controls.map(c => ({
      category: 'control' as Category,
      statement: c.description,
      scope: undefined,
      source: undefined,
      confidence: c.confidence,
      conflicts_with: undefined,
      metadata: {
        control_name: c.control_name,
        control_type: c.control_type,
        coverage: c.coverage,
        status: c.status,
        aliases: c.aliases,
      },
    }));

    insert([...preferenceEntries, ...ruleEntries, ...controlEntries]);
  }

  /**
   * Get all context entries for a document
   */
  getContextEntries(doc_id: string, category?: Category): ContextEntry[] {
    let query = `SELECT * FROM context_entries WHERE doc_id = ?`;
    const params: any[] = [doc_id];

    if (category) {
      query += ` AND category = ?`;
      params.push(category);
    }

    query += ` ORDER BY created_at ASC`;

    const stmt = this.db.prepare(query);
    return stmt.all(...params) as ContextEntry[];
  }

  /**
   * Update context entries (for user corrections)
   */
  updateContextEntries(doc_id: string, extraction: ExtractionResult): void {
    // Delete existing entries
    const deleteStmt = this.db.prepare(`
      DELETE FROM context_entries WHERE doc_id = ?
    `);
    deleteStmt.run(doc_id);

    // Insert updated entries
    this.insertContextEntries(doc_id, extraction);
  }

  /**
   * Clear all context entries
   */
  clearAllEntries(): { preferences: number; rules: number; controls: number } {
    const countStmt = this.db.prepare(`
      SELECT category, COUNT(*) as count
      FROM context_entries
      GROUP BY category
    `);

    const counts = countStmt.all() as Array<{ category: Category; count: number }>;

    const result = {
      preferences: 0,
      rules: 0,
      controls: 0,
    };

    for (const { category, count } of counts) {
      if (category === 'preference') result.preferences = count;
      if (category === 'rule') result.rules = count;
      if (category === 'control') result.controls = count;
    }

    // Clear all entries
    this.db.prepare(`DELETE FROM context_entries`).run();
    this.db.prepare(`DELETE FROM documents`).run();

    // Vacuum to reclaim space
    this.db.pragma('vacuum');

    return result;
  }

  // ============================================
  // Search Operations
  // ============================================

  /**
   * Full-text search across context entries
   */
  search(query: string, category?: Category, limit: number = 10): SearchResult[] {
    let sql = `
      SELECT
        ce.id,
        ce.category,
        ce.statement,
        ce.scope,
        ce.source,
        ce.confidence,
        ce.metadata,
        fts.rank as relevance
      FROM context_fts fts
      JOIN context_entries ce ON ce.id = fts.rowid
    `;

    const params: any[] = [query];

    if (category) {
      sql += ` WHERE ce.category = ?`;
      params.push(category);
    }

    sql += `
      AND context_fts MATCH ?
      ORDER BY fts.rank
      LIMIT ?
    `;
    params.push(query, limit);

    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...params) as Array<ContextEntry & { relevance: number }>;

    return rows.map(row => {
      const metadata = JSON.parse(row.metadata);
      const result: SearchResult = {
        type: row.category,
        statement: row.statement,
        scope: row.scope || undefined,
        source: row.source || undefined,
        relevance: Math.abs(row.relevance), // Convert rank to positive score
        confidence: row.confidence,
      };

      // Add category-specific fields
      if (row.category === 'control') {
        result.control_name = metadata.control_name;
        result.status = metadata.status;
        result.coverage = metadata.coverage;
      } else if (row.category === 'preference') {
        result.primary_choice = metadata.primary_choice;
        result.acceptable_alternatives = metadata.acceptable_alternatives;
        result.binding = metadata.binding;
      } else if (row.category === 'rule') {
        result.binding = metadata.binding;
      }

      return result;
    });
  }

  /**
   * Check if a specific control exists
   */
  hasControl(name: string): {
    exists: boolean;
    control?: any;
    similar?: string[]
  } {
    // Try exact match on control_name
    const exactStmt = this.db.prepare(`
      SELECT * FROM context_entries
      WHERE category = 'control'
      AND json_extract(metadata, '$.control_name') = ?
      COLLATE NOCASE
    `);

    const exactMatch = exactStmt.get(name) as ContextEntry | undefined;

    if (exactMatch) {
      const metadata = JSON.parse(exactMatch.metadata);
      return {
        exists: true,
        control: {
          control_name: metadata.control_name,
          status: metadata.status,
          coverage: metadata.coverage,
          description: exactMatch.statement,
        },
      };
    }

    // Try alias match
    const aliasStmt = this.db.prepare(`
      SELECT * FROM context_entries
      WHERE category = 'control'
    `);

    const allControls = aliasStmt.all() as ContextEntry[];

    for (const control of allControls) {
      const metadata = JSON.parse(control.metadata);
      const aliases = metadata.aliases || [];

      if (aliases.some((alias: string) =>
        alias.toLowerCase() === name.toLowerCase()
      )) {
        return {
          exists: true,
          control: {
            control_name: metadata.control_name,
            status: metadata.status,
            coverage: metadata.coverage,
            description: control.statement,
          },
        };
      }
    }

    // No match - return similar controls
    const similar = allControls
      .map(c => {
        const metadata = JSON.parse(c.metadata);
        return metadata.control_name;
      })
      .filter((controlName: string) =>
        controlName.toLowerCase().includes(name.toLowerCase()) ||
        name.toLowerCase().includes(controlName.toLowerCase())
      )
      .slice(0, 3);

    return {
      exists: false,
      similar,
    };
  }

  /**
   * Get metadata about stored context
   */
  getMetadata(): ContextMetadata {
    // Count by category
    const countStmt = this.db.prepare(`
      SELECT category, COUNT(*) as count
      FROM context_entries
      GROUP BY category
    `);

    const counts = countStmt.all() as Array<{ category: Category; count: number }>;

    const metadata: ContextMetadata = {
      preferences_count: 0,
      rules_count: 0,
      controls: [],
      categories: [],
    };

    for (const { category, count } of counts) {
      if (category === 'preference') metadata.preferences_count = count;
      if (category === 'rule') metadata.rules_count = count;
    }

    // Get controls list
    const controlsStmt = this.db.prepare(`
      SELECT statement, metadata
      FROM context_entries
      WHERE category = 'control'
    `);

    const controls = controlsStmt.all() as Array<{ statement: string; metadata: string }>;

    metadata.controls = controls.map(c => {
      const meta = JSON.parse(c.metadata);
      return {
        name: meta.control_name,
        status: meta.status,
        type: meta.control_type,
      };
    });

    // Get unique scopes/categories
    const scopesStmt = this.db.prepare(`
      SELECT DISTINCT scope
      FROM context_entries
      WHERE scope IS NOT NULL
      ORDER BY scope
    `);

    metadata.categories = scopesStmt.all().map((row: any) => row.scope);

    return metadata;
  }

  // ============================================
  // Utility Methods
  // ============================================

  /**
   * Close database connection
   */
  close(): void {
    this.db.close();
  }

  /**
   * Check if database is healthy
   */
  healthCheck(): boolean {
    try {
      this.db.prepare('SELECT 1').get();
      return true;
    } catch {
      return false;
    }
  }
}

// Singleton instance
let dbInstance: DatabaseClient | null = null;

/**
 * Get or create database client instance
 */
export function getDatabase(dbPath?: string): DatabaseClient {
  if (!dbInstance) {
    dbInstance = new DatabaseClient(dbPath);
  }
  return dbInstance;
}

/**
 * Close database connection (for cleanup)
 */
export function closeDatabase(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
