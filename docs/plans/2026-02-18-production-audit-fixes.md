# Production Audit Fixes — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Bring client-context-mcp to production audit standard per `mcp-production-audit.md`

**Architecture:** Fix code-level issues (FTS5 sanitization, hasControl performance, tool descriptions, health endpoint), add comprehensive test suite with golden contract tests, add all missing operational artifacts (server.json, sources.yml, CHANGELOG, security scanning workflows).

**Tech Stack:** TypeScript, better-sqlite3, Jest, GitHub Actions

---

### Task 1: FTS5 Input Sanitization

**Files:**
- Modify: `src/database/db.ts:197-227` (searchContext function)
- Create: `src/database/__tests__/fts-sanitize.test.ts`

**Step 1: Add FTS5 query sanitizer to db.ts**

Add a `sanitizeFtsQuery` helper before the `searchContext` function. FTS5 special characters (`"`, `*`, `OR`, `AND`, `NOT`, `NEAR`, `(`, `)`) in user input can cause syntax errors or unintended boolean logic. Strip/escape them:

```typescript
/**
 * Sanitize user input for FTS5 MATCH queries.
 * Removes FTS5 operators and special syntax to prevent query errors.
 */
function sanitizeFtsQuery(query: string): string {
  // Remove FTS5 special characters and operators
  let sanitized = query
    .replace(/["*(){}[\]^~:]/g, ' ')  // Remove special chars
    .replace(/\b(AND|OR|NOT|NEAR)\b/gi, '')  // Remove boolean operators
    .trim()
    .replace(/\s+/g, ' ');  // Collapse whitespace

  if (!sanitized) return '';

  // Wrap each remaining term in quotes for exact matching
  const terms = sanitized.split(' ').filter(Boolean);
  return terms.map(t => `"${t}"`).join(' ');
}
```

**Step 2: Use sanitizer in searchContext**

In `searchContext()` at line ~210, change:
```typescript
const params: unknown[] = [query];
```
to:
```typescript
const sanitized = sanitizeFtsQuery(query);
if (!sanitized) return [];
const params: unknown[] = [sanitized];
```

**Step 3: Commit**

```
feat: add FTS5 input sanitization to prevent query syntax errors
```

---

### Task 2: hasControl Performance Fix

**Files:**
- Modify: `src/database/db.ts:256-303` (hasControl function)

**Step 1: Replace full table scan with targeted query**

The current `hasControl()` fetches ALL control rows (`SELECT * FROM context_entries WHERE category = 'control'`) then iterates in JS. This is O(n) for every call. Use FTS5 for the initial search and JSON extraction for matching:

```typescript
export function hasControl(name: string): HasControlResult {
  const db = getDatabase();
  const nameLower = name.toLowerCase();

  // 1. Check all controls (metadata is JSON, need JS-side matching)
  // Use indexed category query instead of full scan — only fetch metadata + statement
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

  // 2. Fuzzy substring match for suggestions (reuse rows already fetched)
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
```

Key change: `SELECT id, statement, metadata` instead of `SELECT *` — avoids fetching scope, source, confidence, conflicts_with, created_at for every row. The rows are fetched once and reused for both exact and fuzzy matching (no second pass).

**Step 2: Commit**

```
perf: optimize hasControl to fetch only needed columns
```

---

### Task 3: Enhanced Tool Descriptions

**Files:**
- Modify: `src/tools/definitions.ts:58-222` (TOOLS array)

**Step 1: Improve every tool description**

Per audit 1.2: descriptions must include purpose, expected input semantics, output semantics, edge cases, and when NOT to use it. Update all 7 tool descriptions:

```typescript
// parse_document
description: 'Upload and parse a client context document (DOCX, PDF, or JSON) for subsequent extraction. Content must be base64-encoded. Returns a doc_id for use with extract_context. Call this BEFORE extract_context — extraction will fail without a prior parse. Do NOT use for plain text files; only .docx, .pdf, and .json extensions are supported. Empty documents will return an error.',

// extract_context
description: 'Extract Preferences, Rules, and Controls from a previously parsed document using LLM analysis. Requires ANTHROPIC_API_KEY environment variable and a prior call to parse_document. Returns extraction summary with counts per category. Large documents are automatically chunked. If extraction produces poor results, use update_extraction to correct them. Do NOT call this without first calling parse_document — it will fail with a "no parsed text" error.',

// search_context
description: 'Search across all extracted context using natural language full-text search (FTS5 with BM25 ranking). Returns matching Preferences, Rules, and Controls sorted by relevance. Use this for broad queries like "encryption requirements" or "cloud vendor preferences". For checking whether a specific named control exists, use has_control instead. Returns empty array if no context has been extracted yet. Special characters in the query are automatically escaped.',

// has_control
description: 'Check whether a specific named security control exists in the extracted context. Matches against control names and known aliases (case-insensitive). Returns full control details if found, or a list of similar control names as suggestions if not found. Use this for precise control lookups like "MFA" or "WAF". For broader searches, use search_context instead. Returns exists: false with empty suggestions if no context has been extracted.',

// get_context_metadata
description: 'Get a summary of all available extracted context: counts of preferences, rules, and controls; full control inventory with name, type, and status; and list of scope categories. Use this as a discovery tool before running search queries. Returns zero counts if no context has been extracted yet.',

// update_extraction
description: 'Replace extracted context entries for a document with corrected versions. Deletes all existing entries for the document and inserts the corrected set. Only include categories that need correction — omitted categories will have their entries removed. Provide the FULL corrected set for each category (not individual additions). FTS index is automatically updated. Do NOT use this to add entries from a new document — use parse_document + extract_context instead.',

// clear_all_data
description: 'Permanently delete ALL documents, context entries, parsed text cache, and FTS search indexes. This is irreversible. Use this to clean up ephemeral data when a session is complete or to reset the server state. After clearing, all tools that query data will return empty results until new documents are parsed and extracted.',
```

**Step 2: Commit**

```
docs: enhance tool descriptions with edge cases and usage guidance
```

---

### Task 4: Structured Health Endpoint

**Files:**
- Modify: `src/http-server.ts:86-97` (health endpoint)

**Step 1: Add structured health check with database status**

```typescript
if (url.pathname === '/health') {
  let dbStatus = 'ok';
  let entryCount = 0;
  let docCount = 0;
  try {
    const db = getDatabase();
    entryCount = (db.prepare('SELECT COUNT(*) as cnt FROM context_entries').get() as { cnt: number }).cnt;
    docCount = (db.prepare('SELECT COUNT(*) as cnt FROM documents').get() as { cnt: number }).cnt;
  } catch {
    dbStatus = 'error';
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      status: dbStatus === 'ok' ? 'ok' : 'degraded',
      server: SERVER_NAME,
      version: SERVER_VERSION,
      sessions: sessions.size,
      database: {
        status: dbStatus,
        documents: docCount,
        context_entries: entryCount,
      },
      timestamp: new Date().toISOString(),
    })
  );
  return;
}
```

**Step 2: Commit**

```
feat: structured health endpoint with database status
```

---

### Task 5: db_metadata Table

**Files:**
- Modify: `src/database/schema.sql`

**Step 1: Add db_metadata table to schema**

Append to schema.sql:

```sql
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
```

**Step 2: Commit**

```
feat: add db_metadata table for audit compliance
```

---

### Task 6: Comprehensive Test Suite

**Files:**
- Create: `jest.config.ts`
- Create: `src/__tests__/db.test.ts`
- Create: `src/__tests__/search.test.ts`
- Create: `src/__tests__/tools.test.ts`
- Create: `fixtures/golden-tests.json`

**Step 1: Create jest.config.ts**

```typescript
import type { Config } from 'jest';

const config: Config = {
  preset: 'ts-jest/presets/default-esm',
  testEnvironment: 'node',
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        useESM: true,
      },
    ],
  },
  testMatch: ['**/__tests__/**/*.test.ts'],
  collectCoverage: true,
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov'],
};

export default config;
```

**Step 2: Create database tests (src/__tests__/db.test.ts)**

Test: insertDocument, getDocument, insertContextEntry, searchContext (FTS5), hasControl, clearAllData, FTS5 sanitization, db_metadata table.

Minimum 15 tests covering:
- Insert and retrieve a document
- Insert preferences, rules, controls
- FTS5 search returns ranked results
- FTS5 search with special characters doesn't crash
- FTS5 search with empty query returns empty
- hasControl exact match
- hasControl alias match
- hasControl not found returns suggestions
- clearAllData removes everything
- Bulk insertion in transaction
- Category filter on search
- Limit parameter on search
- db_metadata table populated

**Step 3: Create tool-level tests (src/__tests__/tools.test.ts)**

Test the handleToolCall dispatcher:
- Unknown tool returns isError
- parse_document with missing params returns error
- search_context with empty query returns empty results
- has_control with empty name returns exists: false
- get_context_metadata returns zero counts on empty db
- clear_all_data on empty db succeeds

**Step 4: Create golden contract tests (fixtures/golden-tests.json)**

```json
{
  "version": 1,
  "description": "Golden contract tests for client-context-mcp",
  "tests": [
    {
      "id": "search-empty-db",
      "tool": "search_context",
      "input": { "query": "encryption" },
      "expected": { "results": [], "total": 0 }
    },
    {
      "id": "has-control-empty-db",
      "tool": "has_control",
      "input": { "name": "MFA" },
      "expected": { "exists": false, "searched_for": "MFA", "similar_controls": [] }
    },
    {
      "id": "metadata-empty-db",
      "tool": "get_context_metadata",
      "input": {},
      "expected": { "preferences_count": 0, "rules_count": 0, "controls": [], "categories": [] }
    },
    {
      "id": "clear-empty-db",
      "tool": "clear_all_data",
      "input": {},
      "expected": { "status": "cleared", "preferences_deleted": 0, "rules_deleted": 0, "controls_deleted": 0 }
    },
    {
      "id": "unknown-tool",
      "tool": "nonexistent_tool",
      "input": {},
      "expectedError": true
    }
  ]
}
```

Plus 5+ tests with seeded data (after insert).

**Step 5: Run tests, verify they pass**

```bash
npm test
```

**Step 6: Commit**

```
test: add comprehensive test suite with golden contract tests
```

---

### Task 7: Operational Artifacts

**Files:**
- Create: `server.json`
- Create: `sources.yml`
- Create: `CHANGELOG.md`

**Step 1: Create server.json**

```json
{
  "name": "client-context-mcp",
  "version": "0.1.0",
  "description": "MCP server for extracting and querying organization-specific security context from client documents",
  "author": "Ansvar Systems",
  "license": "UNLICENSED",
  "transport": ["stdio", "streamable-http"],
  "tools": [
    "parse_document",
    "extract_context",
    "search_context",
    "has_control",
    "get_context_metadata",
    "update_extraction",
    "clear_all_data"
  ]
}
```

**Step 2: Create sources.yml**

```yaml
name: client-context-mcp
domain: Client Security Context
data_type: ephemeral
description: >
  Extracts and queries organization-specific security context
  (risk appetite, policies, existing controls) from client documents.
  Data is user-provided and ephemeral — not sourced from an authoritative
  external database. All data is cleared on server restart.

sources:
  - name: User-uploaded documents
    type: user-provided
    formats: [DOCX, PDF, JSON]
    authoritative: false
    description: >
      Client context documents uploaded via parse_document tool.
      Content is extracted using LLM analysis (Anthropic Claude).
      No external data sources are used.

extraction:
  method: LLM (Anthropic Claude API)
  model: claude-sonnet-4-20250514 (configurable via EXTRACTION_MODEL env var)
  categories: [preference, rule, control]

storage:
  type: SQLite + FTS5
  persistence: ephemeral (tmpfs / cleared on restart)
  journal_mode: WAL
```

**Step 3: Create CHANGELOG.md**

```markdown
# Changelog

All notable changes to this project will be documented in this file.

## [0.1.0] - 2026-02-06

### Added
- Initial MCP server with stdio and HTTP transports
- Document parsing (DOCX, PDF, JSON)
- LLM-powered extraction of Preferences, Rules, and Controls
- FTS5 full-text search with BM25 ranking
- Control existence checking with alias matching
- Context metadata discovery
- Extraction correction/update workflow
- Ephemeral data cleanup
```

**Step 4: Commit**

```
docs: add server.json, sources.yml, and CHANGELOG.md
```

---

### Task 8: Security Scanning Workflows

**Files:**
- Create: `.github/workflows/security-scan.yml`
- Create: `.github/workflows/ci.yml`

**Step 1: Create CI workflow (.github/workflows/ci.yml)**

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  build-and-test:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'
      - run: npm ci
      - run: npm run build
      - run: npm test
      - run: npm audit --audit-level=high
```

**Step 2: Create security scanning workflow (.github/workflows/security-scan.yml)**

```yaml
name: Security Scan

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]
  schedule:
    - cron: '0 6 * * 1'  # Weekly Monday 06:00 UTC

concurrency:
  group: security-${{ github.ref }}
  cancel-in-progress: true

permissions:
  security-events: write
  contents: read

jobs:
  codeql:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - uses: github/codeql-action/init@v3
        with:
          languages: typescript
      - uses: github/codeql-action/analyze@v3

  trivy:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: aquasecurity/trivy-action@master
        with:
          scan-type: fs
          format: sarif
          output: trivy-results.sarif
      - uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: trivy-results.sarif

  gitleaks:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: gitleaks/gitleaks-action@v2
        env:
          GITLEAKS_LICENSE: ${{ secrets.GITLEAKS_LICENSE }}

  scorecard:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      security-events: write
      id-token: write
    steps:
      - uses: actions/checkout@v4
      - uses: ossf/scorecard-action@v2
        with:
          results_file: scorecard-results.sarif
          results_format: sarif
      - uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: scorecard-results.sarif
```

**Step 3: Commit**

```
ci: add CI pipeline and 4-layer security scanning
```

---

### Task 9: npm Audit & Dependency Review

**Step 1: Run npm audit**

```bash
npm audit
```

**Step 2: Fix any vulnerabilities found**

**Step 3: Commit if changes were needed**

```
fix: resolve npm audit vulnerabilities
```

---

### Task 10: Build & Verify

**Step 1: Build the project**

```bash
npm run build
```

**Step 2: Run all tests**

```bash
npm test
```

**Step 3: Verify health endpoint manually**

```bash
node dist/http-server.js &
curl -s http://localhost:3000/health | jq .
kill %1
```

**Step 4: Final commit if any fixes needed**

---

## Execution Summary

| Task | Category | Files Changed |
|------|----------|--------------|
| 1 | Security | db.ts |
| 2 | Performance | db.ts |
| 3 | Agent UX | definitions.ts |
| 4 | Ops | http-server.ts |
| 5 | Data | schema.sql |
| 6 | Testing | jest.config.ts, 3 test files, golden-tests.json |
| 7 | Docs | server.json, sources.yml, CHANGELOG.md |
| 8 | CI/CD | 2 workflow files |
| 9 | Security | package.json/lock |
| 10 | Verification | — |
