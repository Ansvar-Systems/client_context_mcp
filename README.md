# Client Context MCP

**Model Context Protocol (MCP) server for extracting and querying organization-specific security context (risk appetite, policies, existing controls).**

Enables AI agents in security assessment workflows to make contextually accurate recommendations based on client-specific constraints and capabilities.

---

## Quick Start

```bash
# Install dependencies
npm install

# Development mode
npm run dev

# Build
npm run build

# Run in production
npm start

# Docker
docker build -t client-context-mcp .
docker run -p 3000:3000 \
  -e ANTHROPIC_API_KEY=sk-... \
  --tmpfs /app/data:size=512M,mode=1777 \
  client-context-mcp
```

**Health check:**
```bash
curl http://localhost:3000/health
# {"status":"ok","server":"client-context-mcp"}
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
3. **Stores** in ephemeral SQLite database (tmpfs - clears after workflow)
4. **Provides** natural language query interface for agents

**Example:**
```
Agent: "Do we have data loss prevention controls?"
MCP: [{
  "control_name": "DLP",
  "status": "operational",
  "coverage": "all endpoints",
  "description": "Forcepoint DLP monitoring email/web/USB"
}]
Agent: "✓ DLP exists - mark data exfiltration threat as mitigated"
```

---

## Architecture

```
┌─────────────────────┐
│  Workflow Intake    │  User uploads client_context.docx
│       Form          │
└──────────┬──────────┘
           │ POST /parse-content (base64-encoded doc)
           ▼
┌─────────────────────┐
│  Client Context MCP │
│  (port 8302)        │
├─────────────────────┤
│ Parse → Extract via │  LLM extraction (Claude Sonnet 4.5)
│ Claude Sonnet 4.5   │  Prompt-based schema enforcement
└──────────┬──────────┘
           │ INSERT INTO context_entries
           ▼
┌─────────────────────┐
│  SQLite (tmpfs)     │  Ephemeral storage
│  - context_entries  │  Clears on container restart
│  - context_fts      │  FTS5 search index
└──────────┬──────────┘
           │ SELECT ... WHERE query MATCH
           ▼
┌─────────────────────┐
│  Workflow Agents    │  Natural language queries
│  (STRIDE, TPRM)     │  "What's our risk appetite for X?"
└─────────────────────┘
```

**Data Flow:**
1. **Upload:** User uploads document via intake form
2. **Parse:** Extract text sections from DOCX/PDF
3. **Extract:** LLM identifies Preferences/Rules/Controls
4. **Validate:** User reviews extracted context (summary UI)
5. **Query:** Agents search context during workflow execution
6. **Cleanup:** Data cleared on workflow completion (tmpfs)

---

## API Endpoints

### Health Check
```http
GET /health
Response: {"status": "ok", "server": "client-context-mcp"}
```

### Document Lifecycle

#### Parse Content
```http
POST /parse-content
Content-Type: application/json

{
  "filename": "client_context.docx",
  "content": "base64-encoded-bytes"
}

Response:
{
  "doc_id": "ctx_abc123",
  "sections_parsed": 3,
  "filename": "client_context.docx"
}
```

#### Extract Context
```http
POST /extract
Content-Type: application/json

{
  "doc_id": "ctx_abc123"
}

Response (success):
{
  "preferences": 4,
  "rules": 5,
  "controls": 3,
  "categories": ["cloud_provider", "risk_appetite", "compliance"]
}

Response (no context found):
{
  "status": "no_context_found",
  "message": "Document doesn't contain policies, preferences, or controls",
  "suggestions": ["Check document format", "Ensure relevant sections included"]
}
```

#### Update Extraction
```http
POST /update-extraction
Content-Type: application/json

{
  "doc_id": "ctx_abc123",
  "corrections": {
    "preferences": [...],
    "rules": [...],
    "controls": [...]
  }
}

Response:
{
  "status": "updated",
  "preferences": 4,
  "rules": 5,
  "controls": 3
}
```

### Query Interface

#### Search Client Context
```http
POST /search
Content-Type: application/json

{
  "query": "Do we have DLP deployed?",
  "category": "controls"  // optional: "preference" | "rule" | "control"
}

Response:
[
  {
    "type": "control",
    "statement": "Forcepoint DLP monitoring email, web, USB",
    "control_name": "DLP",
    "status": "operational",
    "coverage": "all endpoints",
    "relevance": 0.95,
    "source": "Section 3.2",
    "confidence": "high"
  }
]
```

#### Get Metadata
```http
GET /metadata

Response:
{
  "preferences_count": 4,
  "rules_count": 5,
  "controls": [
    {"name": "DLP", "status": "operational", "type": "technical"},
    {"name": "WAF", "status": "partial", "type": "technical"},
    {"name": "MFA", "status": "planned", "type": "technical"}
  ],
  "categories": ["risk_appetite", "cloud_provider", "compliance"]
}
```

#### Has Control (Boolean Check)
```http
POST /has-control
Content-Type: application/json

{
  "name": "DLP"
}

Response (found):
{
  "exists": true,
  "control_name": "DLP",
  "status": "operational",
  "coverage": "all endpoints",
  "description": "Forcepoint DLP monitoring email, web, USB"
}

Response (not found):
{
  "exists": false,
  "searched_for": "SIEM",
  "similar_controls": ["Security Information & Event Management"]
}
```

**Note:** `has_control()` matches against control names and aliases, providing fuzzy suggestions when no exact match is found. This is the preferred method for agents checking if a specific control exists.

### Cleanup

#### Clear All Data
```http
POST /clear-all
Content-Type: application/json

{}

Response:
{
  "status": "cleared",
  "preferences_deleted": 4,
  "rules_deleted": 5,
  "controls_deleted": 3
}
```

---

## Database Schema

**SQLite on tmpfs (ephemeral storage)**

```sql
-- Documents table
CREATE TABLE documents (
    doc_id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Unified context entries table
CREATE TABLE context_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_id TEXT NOT NULL,
    category TEXT NOT NULL,  -- 'preference' | 'rule' | 'control'
    statement TEXT NOT NULL,
    scope TEXT,
    source TEXT,
    confidence TEXT,         -- 'high' | 'medium' | 'low'
    conflicts_with TEXT,
    metadata TEXT,           -- JSON for category-specific fields
    FOREIGN KEY (doc_id) REFERENCES documents(doc_id)
);

-- Indexes
CREATE INDEX idx_context_doc ON context_entries(doc_id);
CREATE INDEX idx_context_category ON context_entries(category);
CREATE INDEX idx_context_scope ON context_entries(scope);

-- Full-text search
CREATE VIRTUAL TABLE context_fts USING fts5(
    statement, scope, source,
    content='context_entries',
    content_rowid='id'
);
```

**Category-Specific Metadata (JSON):**

**Preferences:**
```json
{
  "primary_choice": "AWS",
  "acceptable_alternatives": ["Azure (non-critical)"],
  "binding": "soft"
}
```

**Rules:**
```json
{
  "binding": "mandatory"
}
```

**Controls:**
```json
{
  "control_name": "DLP",
  "control_type": "technical",
  "coverage": "all endpoints",
  "status": "operational",
  "aliases": ["Data Loss Prevention", "Forcepoint"]
}
```

---

## Extraction Process

### LLM-Based Extraction

**Model:** Claude Sonnet 4.5 (`claude-sonnet-4-5-20250929`)
**Temperature:** 0.0 (deterministic)
**Max Tokens:** 8000

**Prompt Structure:**
- Clear category definitions (Preferences, Rules, Controls)
- Required fields for each category
- Examples of good extractions
- Extraction rules (be conservative, preserve nuance, flag conflicts)
- What NOT to extract (company descriptions, historical info, aspirations)

**See:** `src/extraction/prompt.ts` for full prompt template

### Extraction Flow

```typescript
async function extractContext(docId: string): Promise<ExtractionResult> {
  // 1. Load parsed document sections
  const sections = await db.getDocumentSections(docId);

  // 2. Check if document exceeds context window
  if (estimateTokens(sections) > 6000) {
    return await extractChunked(docId, sections);
  }

  // 3. Call LLM
  const response = await llm.complete({
    model: "claude-sonnet-4-5-20250929",
    temperature: 0.0,
    max_tokens: 8000,
    system: EXTRACTION_PROMPT,
    messages: [{ role: "user", content: sections.join("\n\n") }]
  });

  // 4. Parse JSON
  const extracted = JSON.parse(response.content);

  // 5. Check for empty extraction
  if (extracted.preferences.length === 0 &&
      extracted.rules.length === 0 &&
      extracted.controls.length === 0) {
    return {
      status: "no_context_found",
      message: "Document doesn't contain extractable context",
      suggestions: ["Check format", "Ensure relevant sections included"]
    };
  }

  // 6. Validate schema
  validateExtraction(extracted);

  // 7. Store in database
  await db.insertContextEntries(docId, extracted);

  // 8. Index for search
  await db.indexForSearch(docId);

  return {
    preferences: extracted.preferences.length,
    rules: extracted.rules.length,
    controls: extracted.controls.length,
    categories: getUniqueScopes(extracted)
  };
}
```

### Chunked Extraction (Large Documents)

For documents > 6000 tokens:
1. Split into chunks of ~5000 tokens
2. Extract each chunk independently
3. Merge results
4. Deduplicate controls by name/aliases

**See:** `src/extraction/chunking.ts`

---

## Development

### Project Structure

```
client-context-mcp/
├── src/
│   ├── server.ts              # MCP server (SSE/stdio transport)
│   ├── tools/
│   │   ├── parse.ts           # Document parsing (DOCX/PDF/JSON)
│   │   ├── extract.ts         # LLM-based extraction
│   │   ├── search.ts          # Query interface
│   │   ├── metadata.ts        # Discovery endpoint
│   │   └── update.ts          # User corrections
│   ├── db/
│   │   ├── schema.sql         # SQLite schema
│   │   └── client.ts          # Database operations
│   ├── extraction/
│   │   ├── prompt.ts          # Extraction prompt template
│   │   ├── validators.ts      # Schema validation
│   │   └── chunking.ts        # Large document handling
│   └── types.ts               # TypeScript interfaces
├── data/                      # tmpfs mount (ephemeral)
├── tests/                     # Unit & integration tests
├── Dockerfile
├── package.json
├── tsconfig.json
├── DESIGN.md                  # Full design document
└── README.md                  # This file
```

### Environment Variables

```bash
# Required
ANTHROPIC_API_KEY=sk-...        # For LLM extraction

# Optional
NODE_ENV=production             # production | development
PORT=3000                       # Server port
LOG_LEVEL=info                  # debug | info | warn | error
```

### Dependencies

**Core:**
- `@anthropic-ai/sdk` - Claude API client
- `sqlite3` - SQLite database
- `mammoth` - DOCX parsing
- `pdf-parse` - PDF parsing
- `express` - HTTP server

**Dev:**
- `typescript`
- `ts-node`
- `@types/node`
- `jest` - Testing

### Scripts

```json
{
  "scripts": {
    "dev": "ts-node src/server.ts",
    "build": "tsc",
    "start": "node dist/server.js",
    "test": "jest",
    "test:watch": "jest --watch",
    "lint": "eslint src/",
    "format": "prettier --write src/"
  }
}
```

---

## Testing

### Unit Tests

```bash
npm test
```

**Coverage:**
- Document parsing (DOCX/PDF/JSON)
- Extraction validation
- Database operations
- FTS5 search queries
- Deduplication logic

### Integration Tests

```bash
npm run test:integration
```

**Scenarios:**
- Full workflow: upload → extract → query → cleanup
- Large document chunked extraction
- Empty document handling
- Conflicting statements detection
- User corrections flow

### Manual Testing

```bash
# Start server
npm run dev

# Upload test document
curl -X POST http://localhost:3000/parse-content \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "test_context.docx",
    "content": "'$(base64 < tests/fixtures/sample_context.docx)'"
  }'

# Extract
curl -X POST http://localhost:3000/extract \
  -H "Content-Type: application/json" \
  -d '{"doc_id": "ctx_abc123"}'

# Search
curl -X POST http://localhost:3000/search \
  -H "Content-Type: application/json" \
  -d '{"query": "Do we have DLP?", "category": "controls"}'

# Cleanup
curl -X POST http://localhost:3000/clear-all \
  -H "Content-Type: application/json" \
  -d '{}'
```

---

## Integration with Ansvar Platform

### Docker Compose Configuration

```yaml
# Ansvar_platform/docker-compose.mcp.yml

services:
  client-context-mcp:
    build:
      context: ../client-context-mcp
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
      - /app/data:size=512M,mode=1777  # Ephemeral storage
    restart: unless-stopped
```

### Python Client

**Location:** `Ansvar_platform/common/mcp/client_context_client.py`

```python
from common.mcp.client_context_client import (
    get_client_context_client,
    clear_client_context_data
)

# In workflow intake
client = get_client_context_client()
parse_result = await client.parse_content(filename, content)
extraction = await client.extract_context(parse_result["doc_id"])

# In agent execution
results = await client.search_client_context(
    query="Do we have DLP deployed?",
    category="controls"
)

# On workflow completion
await clear_client_context_data()
```

### Workflow Integration Points

**1. Intake Form (`services/workflow_service/api/intake.py`):**
- Add `client_context: UploadFile` parameter
- Parse and extract on upload
- Return validation summary to frontend

**2. Agent System Prompts:**
```
You have access to client_context MCP for organization-specific context.

Use search_client_context(query) to:
- Check if controls exist before recommending them
- Understand risk appetite when rating threats
- Verify if approaches comply with client rules

Call get_context_metadata() first to see what's available.
```

**3. Completion Handlers (`services/workflow_service/domain/completion_handlers.py`):**
```python
async def on_workflow_complete(workflow_run_id: str):
    await clear_client_context_data()
```

---

## Data Isolation & Security

### Ephemeral Storage (tmpfs)

**Critical:** Client context is confidential. Must not persist across workflow runs.

**Docker tmpfs:**
```yaml
tmpfs:
  - /app/data:size=512M,mode=1777
```

- Data stored in RAM, not disk
- Clears automatically on container restart
- No persistent volumes mounted

### Cleanup Strategies

**Multi-strategy cleanup** (from `clear_all_data()`):

1. **API endpoint** (`POST /clear-all`) - Normal case
2. **Docker exec** - Direct database deletion if API fails
3. **Container restart** - tmpfs clears all data
4. **Manual intervention** - Logged error if all fail

### Audit Trail

Workflow metadata logs context summary (not content):

```python
{
  "client_context_validated": True,
  "client_context_hash": "sha256...",  # Reproducibility
  "client_context_summary": {
    "preferences": 4,
    "rules": 5,
    "controls": 3
  }
}
```

Deliverables can reference: "Assessment performed with 5 client rules, 3 existing controls" without storing actual data.

---

## Troubleshooting

### Server Not Starting

**Check:**
```bash
# Port already in use?
lsof -i :3000

# Environment variables set?
echo $ANTHROPIC_API_KEY

# Dependencies installed?
npm install
```

### Extraction Fails

**Causes:**
- LLM API key invalid/missing
- Document format unsupported
- Document contains no extractable context

**Debug:**
```bash
# Check logs
docker logs ansvar-client-context-mcp

# Test with sample document
curl -X POST http://localhost:3000/parse-content \
  -H "Content-Type: application/json" \
  -d @tests/fixtures/sample_request.json
```

### Empty Search Results

**Causes:**
- FTS5 index not populated
- Query doesn't match extracted text
- Data cleared (tmpfs reset)

**Debug:**
```sql
-- Check if data exists
sqlite3 /app/data/context.db
SELECT COUNT(*) FROM context_entries;

-- Check FTS index
SELECT * FROM context_fts WHERE statement MATCH 'DLP';
```

### Cleanup Fails

**Causes:**
- Docker not accessible from container
- Permissions issue
- Container name mismatch

**Manual cleanup:**
```bash
docker restart ansvar-client-context-mcp
# tmpfs clears all data on restart
```

---

## Performance Considerations

### Context Window Limits

- **Standard extraction:** 6000 tokens (~4-5 pages)
- **Chunked extraction:** Unlimited (processed in 5000-token chunks)
- **Search results:** Limited to top 10 results (configurable)

### FTS5 vs Semantic Search

**MVP:** FTS5 keyword search (fast, no embeddings needed)

**Post-MVP:** Add embeddings for semantic search
- Better synonym handling ("data theft" → "DLP prevents exfiltration")
- Requires embedding generation during extraction
- Use cosine similarity for search

### Database Size

**Typical:** ~1-2 MB per client context document
**tmpfs limit:** 512 MB (supports 250+ documents, far exceeds single-workflow needs)

---

## Future Enhancements

**Structured Query Helpers** (post-MVP):
- `list_controls(status="operational")` - if frequent
- `check_rule(scope="cloud")` - if common
- `get_risk_appetite(threat_type="...")` - if patterns emerge

**Multi-Document Context:**
- Upload policies + controls inventory + risk register
- Merge extractions with conflict detection
- Tag source document per item

**Context Versioning:**
- Track policy changes over time
- Compare assessments across versions
- Audit: "Assessment used v2.3 of policies"

**Compliance Mapping:**
- Map client rules to ISO 27001, NIST CSF
- Auto-suggest rules from regulations
- Gap analysis: "Policies don't address X control"

---

## References

- **Full Design:** [DESIGN.md](DESIGN.md)
- **MCP Specification:** https://modelcontextprotocol.io
- **Ansvar Platform:** https://github.com/yourusername/Ansvar_platform
- **Document-Logic MCP:** Similar pattern for vendor documents
- **SQLite FTS5:** https://www.sqlite.org/fts5.html

---

## Support

**Issues:** https://github.com/yourusername/client-context-mcp/issues
**Docs:** [DESIGN.md](DESIGN.md)
**Integration:** See `Ansvar_platform/docs/MCP_INTEGRATION_GUIDE.md`

---

## License

[Your License Here]
