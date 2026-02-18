/**
 * Database Layer Tests
 *
 * Tests SQLite operations, FTS5 search, sanitization, and hasControl.
 * Uses an in-memory database by setting DB_PATH before import.
 */

// Force in-memory database for tests — must be set before module loads
process.env.DB_PATH = ':memory:';

import {
  getDatabase,
  closeDatabase,
  insertDocument,
  getDocument,
  deleteDocument,
  insertPreference,
  insertRule,
  insertControl,
  insertExtractionResult,
  searchContext,
  hasControl,
  getContextMetadata,
  deleteEntriesForDocument,
  clearAllData,
  getEntriesForDocument,
} from '../database/db.js';

afterEach(() => {
  const db = getDatabase();
  db.prepare('DELETE FROM context_entries').run();
  db.prepare('DELETE FROM documents').run();
});

afterAll(() => {
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Document operations
// ---------------------------------------------------------------------------

describe('Document operations', () => {
  test('insertDocument creates and returns a document', () => {
    const doc = insertDocument('doc-1', 'test.docx');
    expect(doc.doc_id).toBe('doc-1');
    expect(doc.filename).toBe('test.docx');
    expect(doc.uploaded_at).toBeDefined();
  });

  test('getDocument retrieves an existing document', () => {
    insertDocument('doc-2', 'policy.pdf');
    const doc = getDocument('doc-2');
    expect(doc).toBeDefined();
    expect(doc!.filename).toBe('policy.pdf');
  });

  test('getDocument returns undefined for non-existent document', () => {
    const doc = getDocument('nonexistent');
    expect(doc).toBeUndefined();
  });

  test('deleteDocument removes a document', () => {
    insertDocument('doc-3', 'temp.json');
    deleteDocument('doc-3');
    expect(getDocument('doc-3')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Context entry operations
// ---------------------------------------------------------------------------

describe('Context entry operations', () => {
  test('insertPreference stores a preference entry', () => {
    insertDocument('doc-pref', 'test.docx');
    const id = insertPreference('doc-pref', {
      statement: 'Prefer AWS over Azure',
      scope: 'cloud',
      primary_choice: 'AWS',
      acceptable_alternatives: ['GCP'],
      binding: 'soft',
      source: 'CTO directive',
      confidence: 'high',
    });
    expect(id).toBeGreaterThan(0);
  });

  test('insertRule stores a rule entry', () => {
    insertDocument('doc-rule', 'test.docx');
    const id = insertRule('doc-rule', {
      statement: 'All data must be encrypted at rest',
      scope: 'data-protection',
      binding: 'mandatory',
      source: 'Security Policy v3',
      confidence: 'high',
    });
    expect(id).toBeGreaterThan(0);
  });

  test('insertControl stores a control entry', () => {
    insertDocument('doc-ctrl', 'test.docx');
    const id = insertControl('doc-ctrl', {
      control_name: 'MFA',
      control_type: 'technical',
      coverage: 'all-users',
      status: 'operational',
      description: 'Multi-factor authentication via Okta',
      aliases: ['2FA', 'Two-Factor Authentication'],
      confidence: 'high',
    });
    expect(id).toBeGreaterThan(0);
  });

  test('insertExtractionResult bulk-inserts in a transaction', () => {
    insertDocument('doc-bulk', 'test.docx');
    insertExtractionResult('doc-bulk', {
      preferences: [
        { statement: 'Prefer open-source tools', scope: 'tooling', binding: 'soft', confidence: 'medium' },
      ],
      rules: [
        { statement: 'Must use approved vendors', scope: 'procurement', binding: 'mandatory', confidence: 'high' },
      ],
      controls: [
        {
          control_name: 'WAF', control_type: 'technical', coverage: 'web-apps',
          status: 'operational', description: 'Web Application Firewall',
          aliases: ['Web Firewall'], confidence: 'high',
        },
      ],
    });

    const entries = getEntriesForDocument('doc-bulk');
    expect(entries).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// FTS5 search
// ---------------------------------------------------------------------------

describe('FTS5 search', () => {
  beforeEach(() => {
    insertDocument('doc-search', 'test.docx');
    insertExtractionResult('doc-search', {
      preferences: [
        { statement: 'Prefer cloud-native encryption solutions', scope: 'security', binding: 'soft', confidence: 'high' },
      ],
      rules: [
        { statement: 'All production servers must have endpoint protection', scope: 'infrastructure', binding: 'mandatory', confidence: 'high' },
      ],
      controls: [
        {
          control_name: 'DLP', control_type: 'technical', coverage: 'email',
          status: 'operational', description: 'Data Loss Prevention system for email scanning',
          aliases: ['Data Leak Prevention'], confidence: 'high',
        },
      ],
    });
  });

  test('search returns relevant results', () => {
    const results = searchContext('encryption');
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].statement).toContain('encryption');
  });

  test('search with category filter', () => {
    const results = searchContext('encryption', 'preference');
    expect(results.length).toBeGreaterThan(0);
    results.forEach((r) => expect(r.type).toBe('preference'));
  });

  test('search with limit', () => {
    const results = searchContext('encryption', undefined, 1);
    expect(results.length).toBeLessThanOrEqual(1);
  });

  test('search with no results returns empty array', () => {
    const results = searchContext('xyznonexistent');
    expect(results).toEqual([]);
  });

  test('search with empty query returns empty array', () => {
    const results = searchContext('');
    expect(results).toEqual([]);
  });

  test('search with FTS5 special characters does not throw', () => {
    expect(() => searchContext('"unmatched quote')).not.toThrow();
    expect(() => searchContext('AND OR NOT')).not.toThrow();
    expect(() => searchContext('test*')).not.toThrow();
    expect(() => searchContext('(bad) {syntax}')).not.toThrow();
    expect(() => searchContext('NEAR/3')).not.toThrow();
  });

  test('search results include category-specific fields', () => {
    const results = searchContext('Data Loss Prevention');
    const controlResult = results.find((r) => r.type === 'control');
    if (controlResult) {
      expect(controlResult.control_name).toBe('DLP');
      expect(controlResult.status).toBe('operational');
    }
  });

  test('search relevance scores are positive', () => {
    const results = searchContext('encryption');
    results.forEach((r) => expect(r.relevance).toBeGreaterThan(0));
  });
});

// ---------------------------------------------------------------------------
// hasControl
// ---------------------------------------------------------------------------

describe('hasControl', () => {
  beforeEach(() => {
    insertDocument('doc-ctrl-test', 'test.docx');
    insertControl('doc-ctrl-test', {
      control_name: 'MFA', control_type: 'technical', coverage: 'all-users',
      status: 'operational', description: 'Multi-factor authentication',
      aliases: ['2FA', 'Two-Factor Authentication'], confidence: 'high',
    });
    insertControl('doc-ctrl-test', {
      control_name: 'WAF', control_type: 'technical', coverage: 'web-apps',
      status: 'partial', description: 'Web Application Firewall',
      aliases: ['Web Firewall'], confidence: 'medium',
    });
  });

  test('match by name returns exists: true', () => {
    const result = hasControl('MFA');
    expect(result.exists).toBe(true);
    if (result.exists) {
      expect(result.control_name).toBe('MFA');
      expect(result.status).toBe('operational');
    }
  });

  test('case-insensitive match', () => {
    const result = hasControl('mfa');
    expect(result.exists).toBe(true);
  });

  test('alias match returns exists: true', () => {
    const result = hasControl('2FA');
    expect(result.exists).toBe(true);
    if (result.exists) {
      expect(result.control_name).toBe('MFA');
    }
  });

  test('not found returns exists: false with suggestions', () => {
    const result = hasControl('Firewall');
    expect(result.exists).toBe(false);
    if (!result.exists) {
      expect(result.searched_for).toBe('Firewall');
      expect(result.similar_controls.length).toBeGreaterThan(0);
    }
  });

  test('empty name returns exists: false', () => {
    const result = hasControl('');
    expect(result.exists).toBe(false);
  });

  test('completely unknown control returns empty suggestions', () => {
    const result = hasControl('xyznonexistent');
    expect(result.exists).toBe(false);
    if (!result.exists) {
      expect(result.similar_controls).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

describe('getContextMetadata', () => {
  test('returns zero counts on empty database', () => {
    const meta = getContextMetadata();
    expect(meta.preferences_count).toBe(0);
    expect(meta.rules_count).toBe(0);
    expect(meta.controls).toEqual([]);
    expect(meta.categories).toEqual([]);
  });

  test('returns accurate counts after insertion', () => {
    insertDocument('doc-meta', 'test.docx');
    insertExtractionResult('doc-meta', {
      preferences: [
        { statement: 'p1', scope: 'security', binding: 'soft', confidence: 'high' },
        { statement: 'p2', scope: 'cloud', binding: 'soft', confidence: 'medium' },
      ],
      rules: [
        { statement: 'r1', scope: 'security', binding: 'mandatory', confidence: 'high' },
      ],
      controls: [
        {
          control_name: 'SIEM', control_type: 'technical', coverage: 'infra',
          status: 'operational', description: 'Security monitoring',
          aliases: [], confidence: 'high',
        },
      ],
    });

    const meta = getContextMetadata();
    expect(meta.preferences_count).toBe(2);
    expect(meta.rules_count).toBe(1);
    expect(meta.controls).toHaveLength(1);
    expect(meta.controls[0].name).toBe('SIEM');
    expect(meta.categories).toContain('security');
    expect(meta.categories).toContain('cloud');
  });
});

// ---------------------------------------------------------------------------
// Clear all & delete
// ---------------------------------------------------------------------------

describe('clearAllData', () => {
  test('clears all data and returns counts', () => {
    insertDocument('doc-clear', 'test.docx');
    insertExtractionResult('doc-clear', {
      preferences: [{ statement: 'p', scope: 's', binding: 'soft', confidence: 'low' }],
      rules: [],
      controls: [],
    });

    const result = clearAllData();
    expect(result.status).toBe('cleared');
    expect(result.preferences_deleted).toBe(1);
    expect(getDocument('doc-clear')).toBeUndefined();
  });

  test('clearing empty database returns zero counts', () => {
    const result = clearAllData();
    expect(result.status).toBe('cleared');
    expect(result.preferences_deleted).toBe(0);
  });
});

describe('deleteEntriesForDocument', () => {
  test('deletes only entries for specified document', () => {
    insertDocument('doc-a', 'a.docx');
    insertDocument('doc-b', 'b.docx');
    insertPreference('doc-a', { statement: 'pref-a', scope: 'test', binding: 'soft', confidence: 'high' });
    insertRule('doc-b', { statement: 'rule-b', scope: 'test', binding: 'mandatory', confidence: 'high' });

    const counts = deleteEntriesForDocument('doc-a');
    expect(counts.preferences_deleted).toBe(1);
    expect(getEntriesForDocument('doc-b')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// db_metadata table
// ---------------------------------------------------------------------------

describe('db_metadata table', () => {
  test('metadata table is populated with seed values', () => {
    const db = getDatabase();
    const rows = db.prepare('SELECT * FROM db_metadata').all() as { key: string; value: string }[];
    const meta = Object.fromEntries(rows.map((r) => [r.key, r.value]));

    expect(meta.schema_version).toBe('1');
    expect(meta.server_name).toBe('client-context-mcp');
    expect(meta.data_type).toBe('ephemeral');
    expect(meta.domain).toBe('client-security-context');
  });
});
