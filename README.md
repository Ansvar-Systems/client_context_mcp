# Client Context MCP

**Model Context Protocol (MCP) server for extracting and querying organization-specific security context (risk appetite, policies, existing controls).**

Enables AI agents in security assessment workflows to make contextually accurate recommendations based on client-specific constraints and capabilities.

---

## Quick Start

```bash
# Install dependencies
npm install

# Build
npm run build

# Run (stdio transport - for Claude Desktop / MCP Inspector)
npm start

# Run (HTTP transport - for remote/containerised usage)
npm run start:http

# Docker
docker build -t client-context-mcp .
docker run -p 3000:3000 \
  -e ANTHROPIC_API_KEY=sk-... \
  --tmpfs /app/data:size=512M,mode=1777 \
  client-context-mcp
```

**Health check (HTTP transport):**
```bash
curl http://localhost:3000/health
# {"status":"ok","server":"client-context-mcp","version":"0.1.0","sessions":0}
```

**MCP Inspector:**
```bash
npx @modelcontextprotocol/inspector node dist/index.js
```

---

## What It Does

### Problem
Security assessments need organization-specific context to be accurate:
- **Risk Appetite:** "We accept internal network risks" vs "Zero tolerance for all threats"
- **Policies:** "Cloud must be EU-based" constrains recommendations
- **Existing Controls:** Don't recommend DLP if client already has it deployed

Without this context, AI agents make generic recommendations that may conflict with client policies.

### Solution
Client Context MCP:
1. **Parses** client policy documents (DOCX/PDF/JSON)
2. **Extracts** structured data: Preferences, Rules, Existing Controls
3. **Stores** in ephemeral SQLite database with FTS5 search (tmpfs - clears after workflow)
4. **Provides** 7 MCP tools for agents to query context

**Example:**
```
Agent calls: has_control({ name: "DLP" })
MCP returns: {
  "exists": true,
  "control_name": "DLP",
  "status": "operational",
  "coverage": "all endpoints",
  "description": "Forcepoint DLP monitoring email/web/USB"
}
Agent: "DLP exists - mark data exfiltration threat as mitigated"
```

---

## Architecture

```
                   Dual Transport
                  ┌──────────────────────────────┐
                  │  src/index.ts     (stdio)     │  Claude Desktop, MCP Inspector
                  │  src/http-server.ts (HTTP)    │  Remote clients, containers
                  └──────────┬───────────────────┘
                             │
                  ┌──────────▼───────────────────┐
                  │  src/tools/definitions.ts     │  7 MCP tools + dispatch
                  │  TOOLS[] + handleToolCall()   │
                  └──────────┬───────────────────┘
                             │
          ┌──────────────────┼──────────────────┐
          ▼                  ▼                  ▼
   ┌─────────────┐  ┌──────────────┐  ┌──────────────┐
   │  parse.ts   │  │  extract.ts  │  │  search.ts   │
   │  DOCX/PDF/  │  │  Anthropic   │  │  FTS5 search │
   │  JSON       │  │  LLM call    │  │  has_control  │
   └──────┬──────┘  └──────┬───────┘  └──────┬───────┘
          │                │                  │
          └────────────────┼──────────────────┘
                           ▼
                  ┌──────────────────────────────┐
                  │  src/database/db.ts           │  SQLite singleton
                  │  WAL mode, FTS5, transactions │
                  └──────────┬───────────────────┘
                             ▼
                  ┌──────────────────────────────┐
                  │  SQLite (tmpfs)               │  Ephemeral storage
                  │  - documents                  │
                  │  - context_entries             │
                  │  - context_fts (FTS5)          │
                  └──────────────────────────────┘
```

---

## MCP Tools

All 7 tools are available via both stdio and HTTP transports:

### Document Lifecycle

| Tool | Description |
|------|-------------|
| `parse_document` | Upload and parse a client context document (DOCX/PDF/JSON). Returns `doc_id`. |
| `extract_context` | Extract Preferences/Rules/Controls via LLM. Requires `parse_document` first. |
| `update_extraction` | Replace extracted data with user corrections. |
| `clear_all_data` | Delete all ephemeral data. |

### Query Interface

| Tool | Description |
|------|-------------|
| `search_context` | Natural language search across all context (FTS5 + BM25 ranking). |
| `has_control` | Boolean check: does a specific control exist? Matches names + aliases. |
| `get_context_metadata` | Discovery: counts, control inventory, scope categories. |

### Recommended Agent Workflow

```
1. parse_document    → Upload client doc, get doc_id
2. extract_context   → LLM extracts structured context
3. get_context_metadata → See what's available
4. search_context    → Query during assessment
5. has_control       → Check specific controls
6. clear_all_data    → Cleanup when done
```

### Tool Schemas

#### parse_document
```json
{
  "filename": "client_context.docx",
  "content": "<base64-encoded-bytes>"
}
// Returns: { "doc_id": "uuid", "filename": "...", "sections_parsed": 12 }
```

#### extract_context
```json
{
  "doc_id": "uuid-from-parse"
}
// Returns: { "preferences": 4, "rules": 5, "controls": 3, "categories": [...] }
```

#### search_context
```json
{
  "query": "cloud provider requirements",
  "category": "rule",
  "limit": 10
}
// Returns: { "results": [...], "total": 3, "query": "..." }
```

#### has_control
```json
{
  "name": "DLP"
}
// Returns: { "exists": true, "control_name": "DLP", "status": "operational", ... }
// Or:      { "exists": false, "searched_for": "SIEM", "similar_controls": [...] }
```

#### get_context_metadata
```json
{}
// Returns: { "preferences_count": 4, "rules_count": 5, "controls": [...], "categories": [...] }
```

#### update_extraction
```json
{
  "doc_id": "uuid",
  "corrections": {
    "preferences": [...],
    "rules": [...],
    "controls": [...]
  }
}
```

#### clear_all_data
```json
{}
// Returns: { "status": "cleared", "preferences_deleted": 4, "rules_deleted": 5, "controls_deleted": 3 }
```

---

## Data Categories

### Preferences (Soft Guidance)
Preferred approaches, risk appetite, business priorities. Can be overridden with justification.
```json
{
  "statement": "We prefer AWS but Azure is acceptable for non-critical workloads",
  "scope": "cloud_provider",
  "primary_choice": "AWS",
  "acceptable_alternatives": ["Azure (non-critical only)"],
  "binding": "soft",
  "confidence": "high"
}
```

### Rules (Hard Constraints)
Mandatory policies, regulatory requirements. Must be followed.
```json
{
  "statement": "All cloud providers must be EU-based and GDPR-compliant",
  "scope": "cloud_infrastructure",
  "binding": "mandatory",
  "source": "Data Protection Policy 2024",
  "confidence": "high"
}
```

### Controls (Existing Security)
Controls already deployed. Agents should not recommend what already exists.
```json
{
  "control_name": "DLP",
  "control_type": "technical",
  "coverage": "all endpoints",
  "status": "operational",
  "description": "Forcepoint DLP monitoring email, web browsing, and USB transfers",
  "aliases": ["Data Loss Prevention", "Forcepoint"]
}
```

---

## Project Structure

```
client-context-mcp/
├── src/
│   ├── index.ts              # MCP stdio entry point
│   ├── http-server.ts        # MCP HTTP entry point (sessions + /health)
│   ├── types.ts              # TypeScript type definitions
│   ├── database/
│   │   ├── schema.sql        # SQLite schema with FTS5
│   │   └── db.ts             # Database singleton + all operations
│   ├── tools/
│   │   ├── definitions.ts    # 7 MCP tool definitions + dispatch
│   │   ├── parse.ts          # Document parsing (DOCX/PDF/JSON)
│   │   ├── extract.ts        # LLM extraction pipeline
│   │   ├── search.ts         # FTS5 search + has_control
│   │   ├── metadata.ts       # Context metadata
│   │   ├── update.ts         # User corrections
│   │   └── clear.ts          # Data cleanup
│   └── extraction/
│       ├── prompt.ts         # LLM extraction prompt template
│       ├── validators.ts     # Extraction result validation
│       └── chunking.ts       # Large document chunking
├── docs/
│   └── Nordic_Financial_Services_Client_Context.docx  # Test document
├── data/                     # SQLite database (tmpfs in Docker)
├── Dockerfile
├── DESIGN.md                 # Full design specification
├── package.json
└── tsconfig.json
```

---

## Environment Variables

```bash
# Required for extraction
ANTHROPIC_API_KEY=sk-...        # Anthropic API key for LLM extraction

# Optional
PORT=3000                       # HTTP server port (default: 3000)
DB_PATH=./data/context.db       # Database file path
EXTRACTION_MODEL=claude-sonnet-4-20250514  # Model for extraction
```

---

## Transports

### Stdio (Local / Claude Desktop)

Single-session, communicates over stdin/stdout. Use for local development or Claude Desktop integration.

```bash
npm start
# or
node dist/index.js
```

**Claude Desktop config (`claude_desktop_config.json`):**
```json
{
  "mcpServers": {
    "client-context": {
      "command": "node",
      "args": ["/path/to/client-context-mcp/dist/index.js"],
      "env": {
        "ANTHROPIC_API_KEY": "sk-..."
      }
    }
  }
}
```

### HTTP (Remote / Containers)

Multi-session with `mcp-session-id` header tracking. Serves MCP at `/mcp` and health check at `/health`.

```bash
npm run start:http
# or
node dist/http-server.js
```

**Endpoints:**
- `GET /health` — Health check
- `POST /mcp` — MCP protocol (Streamable HTTP)
- `GET /mcp` — SSE stream (existing session)
- `DELETE /mcp` — Close session

---

## Database Schema

SQLite on tmpfs with FTS5 full-text search. See `src/database/schema.sql` for full schema.

Key tables:
- `documents` — Document metadata (doc_id, filename, uploaded_at)
- `context_entries` — All preferences, rules, controls (unified table)
- `context_fts` — FTS5 virtual table for full-text search

FTS5 triggers automatically keep the search index in sync with `context_entries`.

---

## Dependencies

**Runtime:**
- `@modelcontextprotocol/sdk` — MCP protocol implementation
- `@anthropic-ai/sdk` — Claude API client for extraction
- `better-sqlite3` — SQLite with FTS5 support
- `mammoth` — DOCX text extraction
- `pdf-parse` — PDF text extraction
- `uuid` — Document ID generation
- `zod` — Schema validation (MCP SDK dependency)

**Dev:**
- `typescript` — Type checking
- `tsx` — Development mode with watch

---

## Docker

```dockerfile
# Build
docker build -t client-context-mcp .

# Run with tmpfs (ephemeral storage)
docker run -p 3000:3000 \
  -e ANTHROPIC_API_KEY=sk-... \
  --tmpfs /app/data:size=512M,mode=1777 \
  client-context-mcp
```

The Dockerfile runs the HTTP transport (`dist/http-server.js`) for remote access. Data stored on tmpfs is cleared on container restart.

---

## Integration with Ansvar Platform

### Docker Compose

```yaml
services:
  client-context-mcp:
    build:
      context: ../client_context_mcp
      dockerfile: Dockerfile
    container_name: ansvar-client-context-mcp
    environment:
      NODE_ENV: production
      PORT: "3000"
      ANTHROPIC_API_KEY: "${ANTHROPIC_API_KEY}"
    ports:
      - "8302:3000"
    networks:
      - ansvar-network
    tmpfs:
      - /app/data:size=512M,mode=1777
    restart: unless-stopped
```

### Agent System Prompt

```
You have access to client_context MCP for organization-specific context.

Workflow:
1. Call get_context_metadata() to see what's available
2. Use search_context(query) to find relevant policies/preferences
3. Use has_control(name) to check if controls exist before recommending them

Always check client context before making security recommendations.
```

---

## References

- **Full Design:** [DESIGN.md](DESIGN.md)
- **MCP Specification:** https://modelcontextprotocol.io
- **SQLite FTS5:** https://www.sqlite.org/fts5.html

---

## License

UNLICENSED - Ansvar Systems
