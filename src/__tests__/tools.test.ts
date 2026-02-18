/**
 * Tool Dispatcher Tests
 *
 * Tests the handleToolCall dispatcher and golden contract tests.
 * Validates MCP tool responses match expected shapes.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Force in-memory database for tests
process.env.DB_PATH = ':memory:';

import { handleToolCall } from '../tools/definitions.js';
import { getDatabase, closeDatabase, insertDocument, insertExtractionResult } from '../database/db.js';

afterEach(() => {
  const db = getDatabase();
  db.prepare('DELETE FROM context_entries').run();
  db.prepare('DELETE FROM documents').run();
});

afterAll(() => {
  closeDatabase();
});

function parseResult(result: { content: { type: string; text: string }[] }): unknown {
  return JSON.parse(result.content[0].text);
}

// ---------------------------------------------------------------------------
// handleToolCall dispatcher
// ---------------------------------------------------------------------------

describe('handleToolCall dispatcher', () => {
  test('unknown tool returns isError', async () => {
    const result = await handleToolCall('nonexistent_tool', {});
    expect(result.isError).toBe(true);
    const parsed = parseResult(result as never) as { error: string };
    expect(parsed.error).toContain('Unknown tool');
  });

  test('search_context with empty query returns empty results', async () => {
    const result = await handleToolCall('search_context', { query: '' });
    expect(result.isError).toBeUndefined();
    const parsed = parseResult(result as never) as { results: unknown[]; total: number };
    expect(parsed.results).toEqual([]);
    expect(parsed.total).toBe(0);
  });

  test('has_control with empty name returns exists: false', async () => {
    const result = await handleToolCall('has_control', { name: '' });
    expect(result.isError).toBeUndefined();
    const parsed = parseResult(result as never) as { exists: boolean };
    expect(parsed.exists).toBe(false);
  });

  test('get_context_metadata returns zero counts on empty db', async () => {
    const result = await handleToolCall('get_context_metadata', {});
    expect(result.isError).toBeUndefined();
    const parsed = parseResult(result as never) as { preferences_count: number; rules_count: number; controls: unknown[] };
    expect(parsed.preferences_count).toBe(0);
    expect(parsed.rules_count).toBe(0);
    expect(parsed.controls).toEqual([]);
  });

  test('clear_all_data on empty db succeeds', async () => {
    const result = await handleToolCall('clear_all_data', {});
    expect(result.isError).toBeUndefined();
    const parsed = parseResult(result as never) as { status: string };
    expect(parsed.status).toBe('cleared');
  });

  test('search_context with FTS5 special characters does not error', async () => {
    const result = await handleToolCall('search_context', { query: '"AND OR NOT*' });
    expect(result.isError).toBeUndefined();
  });

  test('update_extraction with invalid doc_id returns error', async () => {
    const result = await handleToolCall('update_extraction', {
      doc_id: 'nonexistent',
      corrections: { preferences: [] },
    });
    expect(result.isError).toBe(true);
  });

  test('extract_context with invalid doc_id returns error', async () => {
    const result = await handleToolCall('extract_context', { doc_id: 'nonexistent' });
    expect(result.isError).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tool responses with seeded data
// ---------------------------------------------------------------------------

describe('Tools with seeded data', () => {
  beforeEach(() => {
    insertDocument('test-doc', 'policy.docx');
    insertExtractionResult('test-doc', {
      preferences: [
        { statement: 'Organization prefers cloud-native encryption solutions', scope: 'security', binding: 'soft', confidence: 'high' },
      ],
      rules: [
        { statement: 'All systems must enforce multi-factor authentication', scope: 'access-control', binding: 'mandatory', confidence: 'high' },
      ],
      controls: [
        {
          control_name: 'EDR', control_type: 'technical', coverage: 'endpoints',
          status: 'operational', description: 'Endpoint Detection and Response via CrowdStrike',
          aliases: ['Endpoint Protection', 'CrowdStrike'], confidence: 'high',
        },
      ],
    });
  });

  test('search_context finds seeded data', async () => {
    const result = await handleToolCall('search_context', { query: 'encryption' });
    const parsed = parseResult(result as never) as { total: number; results: { statement: string }[] };
    expect(parsed.total).toBeGreaterThan(0);
    expect(parsed.results[0].statement).toContain('encryption');
  });

  test('has_control finds seeded control', async () => {
    const result = await handleToolCall('has_control', { name: 'EDR' });
    const parsed = parseResult(result as never) as { exists: boolean; control_name: string };
    expect(parsed.exists).toBe(true);
    expect(parsed.control_name).toBe('EDR');
  });

  test('has_control finds by alias', async () => {
    const result = await handleToolCall('has_control', { name: 'CrowdStrike' });
    const parsed = parseResult(result as never) as { exists: boolean; control_name: string };
    expect(parsed.exists).toBe(true);
    expect(parsed.control_name).toBe('EDR');
  });

  test('get_context_metadata reflects seeded counts', async () => {
    const result = await handleToolCall('get_context_metadata', {});
    const parsed = parseResult(result as never) as { preferences_count: number; rules_count: number; controls: unknown[] };
    expect(parsed.preferences_count).toBe(1);
    expect(parsed.rules_count).toBe(1);
    expect(parsed.controls).toHaveLength(1);
  });

  test('clear_all_data removes seeded data', async () => {
    const result = await handleToolCall('clear_all_data', {});
    const parsed = parseResult(result as never) as { preferences_deleted: number; rules_deleted: number; controls_deleted: number };
    expect(parsed.preferences_deleted).toBe(1);
    expect(parsed.rules_deleted).toBe(1);
    expect(parsed.controls_deleted).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Golden contract tests
// ---------------------------------------------------------------------------

describe('Golden contract tests', () => {
  // Use process.cwd() which Jest sets to project root
  const goldenPath = join(process.cwd(), 'fixtures', 'golden-tests.json');
  const golden = JSON.parse(readFileSync(goldenPath, 'utf-8'));

  for (const t of golden.tests) {
    test(`golden: ${t.id}`, async () => {
      const result = await handleToolCall(t.tool, t.input);

      if (t.expectedError) {
        expect(result.isError).toBe(true);
        return;
      }

      expect(result.isError).toBeUndefined();
      const parsed = parseResult(result as never) as Record<string, unknown>;

      if (t.expectedShape) {
        for (const [key, value] of Object.entries(t.expectedShape)) {
          expect(parsed).toHaveProperty(key);
          if (value !== undefined && value !== null) {
            expect(parsed[key]).toEqual(value);
          }
        }
      }

      if (t.expectedKeys) {
        for (const key of t.expectedKeys) {
          expect(parsed).toHaveProperty(key);
        }
      }
    });
  }
});
