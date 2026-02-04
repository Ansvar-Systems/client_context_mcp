# Client Context MCP - Implementation Checklist

## Quick Start for Developer

1. Read `DESIGN.md` - Full design specification
2. Read `README.md` - API reference and development guide
3. Test the extraction prompt manually (see Testing section below)
4. Implement in order below

---

## Implementation Order

### Phase 1: Core Infrastructure

- [ ] **1.1 Database Client** (`src/db/client.ts`)
  - Initialize SQLite with schema from `src/db/schema.sql`
  - Implement CRUD operations for documents and context_entries
  - Implement FTS5 search queries
  - Test: Insert/query/delete operations work

- [ ] **1.2 Express Server** (`src/server.ts`)
  - Basic Express app with health endpoint
  - JSON body parsing
  - Error handling middleware
  - Test: `GET /health` returns `{"status": "ok"}`

### Phase 2: Document Parsing

- [ ] **2.1 DOCX Parser** (`src/tools/parse.ts`)
  - Use `mammoth` to extract text from DOCX
  - Return sections/paragraphs
  - Test: Parse `docs/Nordic_Financial_Services_Client_Context.docx`

- [ ] **2.2 PDF Parser** (`src/tools/parse.ts`)
  - Use `pdf-parse` to extract text from PDF
  - Handle multi-page documents
  - Test: Parse a sample PDF

- [ ] **2.3 JSON Parser** (`src/tools/parse.ts`)
  - Direct JSON parsing (if pre-structured)
  - Validate expected structure
  - Test: Parse valid/invalid JSON

- [ ] **2.4 Parse Endpoint**
  - `POST /parse-content` - Accept base64-encoded file
  - Store document metadata in DB
  - Return `doc_id` for subsequent operations
  - Test: Upload DOCX via curl, get doc_id back

### Phase 3: LLM Extraction

- [ ] **3.1 Anthropic Client** (`src/extraction/extract.ts`)
  - Initialize Anthropic SDK with API key
  - Implement completion call with extraction prompt
  - Handle rate limits and errors
  - Test: Call with sample text, get JSON back

- [ ] **3.2 Extraction Logic** (`src/extraction/extract.ts`)
  - Load prompt from `src/extraction/prompt.ts`
  - Substitute `{{DOCUMENT_CONTENT}}` with parsed text
  - Parse JSON response
  - Validate extracted structure
  - Test: Extract from test document, verify structure

- [ ] **3.3 Chunked Extraction** (`src/extraction/chunking.ts`)
  - Implement token estimation
  - Split large documents into chunks
  - Extract from each chunk
  - Merge and deduplicate results
  - Test: Process document > 6000 tokens

- [ ] **3.4 Extract Endpoint**
  - `POST /extract` - Accept `doc_id`
  - Call extraction logic
  - Store results in DB
  - Return counts and categories
  - Test: Full parse → extract flow

### Phase 4: Query Interface

- [ ] **4.1 Search Function** (`src/tools/search.ts`)
  - FTS5 search with BM25 ranking
  - Optional category filter
  - Return relevance scores
  - Test: Search for "DLP", verify results

- [ ] **4.2 Has Control Function** (`src/tools/search.ts`)
  - Exact match on control_name
  - Alias matching via JSON metadata
  - Return boolean with details or suggestions
  - Test: `has_control("DLP")` → true, `has_control("XYZ")` → false with suggestions

- [ ] **4.3 Metadata Function** (`src/tools/metadata.ts`)
  - Count preferences, rules, controls
  - List controls with status
  - List unique scopes/categories
  - Test: Call after extraction, verify counts

- [ ] **4.4 Query Endpoints**
  - `POST /search` - Natural language search
  - `POST /has-control` - Boolean control check
  - `GET /metadata` - Discovery endpoint
  - Test: All three endpoints via curl

### Phase 5: Data Lifecycle

- [ ] **5.1 Update Extraction** (`src/tools/update.ts`)
  - Accept corrections dict
  - Replace/update context_entries
  - Re-index FTS
  - Test: Correct an extracted item, verify change

- [ ] **5.2 Clear All Data** (`src/tools/clear.ts`)
  - Delete all context_entries for doc_id
  - Delete document record
  - Vacuum database
  - Test: Clear and verify empty

- [ ] **5.3 Lifecycle Endpoints**
  - `POST /update-extraction` - Apply corrections
  - `POST /clear-all` - Clear all data
  - Test: Full lifecycle flow

### Phase 6: Production Readiness

- [ ] **6.1 Logging**
  - Structured logging (JSON format)
  - Log extraction stats, errors, queries
  - Don't log PII or document content

- [ ] **6.2 Error Handling**
  - Graceful handling of LLM failures
  - Return helpful error messages
  - Implement retry logic for transient failures

- [ ] **6.3 Docker Build**
  - Build with Dockerfile
  - Test tmpfs mount works
  - Verify health check passes

- [ ] **6.4 Integration Test**
  - Full flow: parse → extract → search → clear
  - Using test document
  - Document expected results

---

## Testing the Extraction Prompt

Before implementing, manually test the extraction prompt:

1. Open Claude.ai or use Anthropic Workbench
2. Paste the prompt from `src/extraction/prompt.ts`
3. Replace `{{DOCUMENT_CONTENT}}` with text from:
   ```bash
   textutil -convert txt -stdout docs/Nordic_Financial_Services_Client_Context.docx
   ```
4. Verify output matches expected extraction in `DESIGN.md` (Appendix)

**Expected results for test document:**
- 6-7 preferences (risk appetite, cloud provider, technology preferences)
- 7-10 rules (EU cloud, IaC, JIT access, vendor requirements, regulatory)
- 8 controls (DLP, EDR, WAF, SIEM, MFA, Network Seg, SAT, PAM)

---

## Key Files Reference

| File | Purpose |
|------|---------|
| `DESIGN.md` | Full design specification |
| `README.md` | API reference, development guide |
| `src/extraction/prompt.ts` | **Critical** - Extraction prompt |
| `src/db/schema.sql` | Database schema |
| `docs/Nordic_*.docx` | Test document for validation |
| `package.json` | Dependencies |
| `Dockerfile` | Container build |

---

## Integration with Ansvar Platform

After MCP is built:

1. **Python Client:** Copy from `DESIGN.md` Section 5 → `Ansvar_platform/common/mcp/client_context_client.py`
2. **Docker Compose:** Add service to `docker-compose.mcp.yml` (port 8302)
3. **Intake Form:** Add client context upload field
4. **Agent Prompts:** Update STRIDE agents per `DESIGN.md` agent integration section
5. **Completion Handler:** Call `clear_all_data()` on workflow completion

---

## Questions?

- Design decisions: See `DESIGN.md`
- API details: See `README.md`
- Ansvar integration: See `Ansvar_platform/docs/plans/2026-02-04-client-context-mcp-design.md`
