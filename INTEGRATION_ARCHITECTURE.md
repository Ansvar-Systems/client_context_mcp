# Client Context MCP - Integration Architecture

## System Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                         Ansvar Platform                             │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  ┌──────────────────────┐                                          │
│  │  Frontend            │  1. User uploads client_context.docx     │
│  │  (Intake Form)       │  ────────────────────────────────────▶   │
│  └──────────┬───────────┘                                          │
│             │                                                       │
│             │ HTTP POST /workflows/{id}/intake                     │
│             │ FormData: client_context file                        │
│             ▼                                                       │
│  ┌──────────────────────┐                                          │
│  │  Workflow Service    │                                          │
│  │  (Backend API)       │                                          │
│  └──────────┬───────────┘                                          │
│             │                                                       │
│             │ 2. Parse & extract via Python client                 │
│             │                                                       │
│  ┌──────────▼───────────┐                                          │
│  │  Python MCP Client   │                                          │
│  │  (client_context_    │                                          │
│  │   client.py)         │                                          │
│  └──────────┬───────────┘                                          │
│             │                                                       │
└─────────────┼───────────────────────────────────────────────────────┘
              │ HTTP POST http://ansvar-client-context-mcp:3000
              │
              ▼
┌─────────────────────────────────────────────────────────────────────┐
│              Client Context MCP (Docker Container)                  │
│              Port: 8302 → 3000                                      │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  POST /parse-content   ──▶  Parse DOCX/PDF/JSON                    │
│  POST /extract         ──▶  Call Claude Sonnet 4.5                 │
│  POST /search          ──▶  FTS5 full-text search                  │
│  POST /has-control     ──▶  Boolean control check                  │
│  GET  /metadata        ──▶  Discovery endpoint                     │
│  POST /clear-all       ──▶  Cleanup (tmpfs)                        │
│                                                                     │
│  ┌─────────────────────────────────────────────────┐               │
│  │  SQLite Database (tmpfs - ephemeral)            │               │
│  │  /app/data/context.db                           │               │
│  │                                                  │               │
│  │  ┌──────────────┐  ┌──────────────────────┐    │               │
│  │  │ documents    │  │  context_entries      │    │               │
│  │  │              │  │  - preferences        │    │               │
│  │  │ - doc_id     │  │  - rules              │    │               │
│  │  │ - filename   │  │  - controls           │    │               │
│  │  └──────────────┘  └──────────────────────┘    │               │
│  │                                                  │               │
│  │  ┌──────────────────────────────────────┐      │               │
│  │  │  context_fts (FTS5 search index)     │      │               │
│  │  │  Auto-synced via triggers            │      │               │
│  │  └──────────────────────────────────────┘      │               │
│  └─────────────────────────────────────────────────┘               │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
              │
              │ 3. Agents query during workflow execution
              │
┌─────────────┼───────────────────────────────────────────────────────┐
│             ▼                                                       │
│  ┌──────────────────────┐                                          │
│  │  Workflow Agents     │                                          │
│  │                      │                                          │
│  │  ┌────────────────┐  │   Query Examples:                       │
│  │  │ STRIDE Agent   │  │   ─────────────────                     │
│  │  │                │  │   • has_control("DLP")                   │
│  │  │ • Check DLP    │  │   • search("risk appetite")             │
│  │  │ • Get risk     │  │   • get_metadata()                       │
│  │  │   appetite     │  │                                          │
│  │  └────────────────┘  │   Results inform:                       │
│  │                      │   ─────────────                          │
│  │  ┌────────────────┐  │   • Threat severity ratings            │
│  │  │ Risk Agent     │  │   • Recommendation filtering           │
│  │  │                │  │   • Policy compliance checks           │
│  │  │ • Apply risk   │  │                                          │
│  │  │   tolerance    │  │                                          │
│  │  └────────────────┘  │                                          │
│  │                      │                                          │
│  │  ┌────────────────┐  │                                          │
│  │  │ Mitigation     │  │                                          │
│  │  │ Agent          │  │                                          │
│  │  │                │  │                                          │
│  │  │ • Don't        │  │                                          │
│  │  │   recommend    │  │                                          │
│  │  │   existing     │  │                                          │
│  │  │   controls     │  │                                          │
│  │  └────────────────┘  │                                          │
│  └──────────────────────┘                                          │
│                                                                     │
│  4. Workflow completes                                             │
│                                                                     │
│  ┌──────────────────────┐                                          │
│  │ Completion Handler   │ ──▶ clear_client_context_data()         │
│  └──────────────────────┘                                          │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

## Data Flow Sequence

### 1. Document Upload & Extraction

```
User
  │
  │ Upload client_context.docx
  ▼
Frontend (Intake Form)
  │
  │ POST /workflows/{id}/intake
  │ FormData: client_context
  ▼
Backend (Workflow Service)
  │
  │ from common.mcp.client_context_client import get_client_context_client
  │ client = get_client_context_client()
  │
  │ result = await client.parse_content("file.docx", bytes)
  │   │
  │   │ HTTP POST http://ansvar-client-context-mcp:3000/parse-content
  │   │ Body: {"filename": "file.docx", "content": "base64..."}
  │   │
  │   ▼
  │ MCP Server
  │   - Decode base64
  │   - Parse DOCX with mammoth
  │   - Split into sections
  │   - Store in memory cache
  │   - Generate doc_id
  │   │
  │   ◀─ Response: {"doc_id": "ctx_abc123", "sections_parsed": 5}
  │
  │ extraction = await client.extract_context("ctx_abc123")
  │   │
  │   │ HTTP POST http://ansvar-client-context-mcp:3000/extract
  │   │ Body: {"doc_id": "ctx_abc123"}
  │   │
  │   ▼
  │ MCP Server
  │   - Load sections from cache
  │   - Call Claude Sonnet 4.5 with extraction prompt
  │   - Parse JSON response
  │   - Validate schema
  │   - Store in SQLite:
  │       INSERT INTO context_entries (category, statement, metadata, ...)
  │   - Index in FTS5 (auto-triggered)
  │   │
  │   ◀─ Response: {"preferences": 4, "rules": 5, "controls": 3, ...}
  │
  │ Store summary in workflow metadata
  │ Return to frontend for validation
  ▼
```

### 2. Agent Queries During Execution

```
STRIDE Agent
  │
  │ Threat identified: "Data exfiltration via email"
  │ Check if we have DLP control
  │
  │ has_dlp = await client.has_control("DLP")
  │   │
  │   │ HTTP POST http://ansvar-client-context-mcp:3000/has-control
  │   │ Body: {"name": "DLP"}
  │   │
  │   ▼
  │ MCP Server
  │   - Query SQLite:
  │       SELECT * FROM context_entries
  │       WHERE category = 'control'
  │       AND json_extract(metadata, '$.control_name') = 'DLP'
  │   - Check aliases if no exact match
  │   - Return control details
  │   │
  │   ◀─ Response: {
  │         "exists": true,
  │         "control_name": "DLP",
  │         "status": "operational",
  │         "coverage": "all endpoints",
  │         "description": "Forcepoint DLP monitoring..."
  │       }
  │
  │ Decision: DLP already deployed
  │ ✓ Mark threat as mitigated
  │ ✗ Don't recommend DLP in report
  ▼

Risk Rating Agent
  │
  │ Need to rate "Internal network threat"
  │ Check client's risk appetite
  │
  │ results = await client.search_client_context(
  │     "What's our risk appetite for internal network threats?"
  │ )
  │   │
  │   │ HTTP POST http://ansvar-client-context-mcp:3000/search
  │   │ Body: {"query": "risk appetite internal network"}
  │   │
  │   ▼
  │ MCP Server
  │   - FTS5 search:
  │       SELECT ce.*, fts.rank
  │       FROM context_fts fts
  │       JOIN context_entries ce ON ce.id = fts.rowid
  │       WHERE context_fts MATCH 'risk appetite internal network'
  │       ORDER BY fts.rank
  │       LIMIT 10
  │   - Return top results with relevance scores
  │   │
  │   ◀─ Response: [{
  │         "type": "preference",
  │         "statement": "We accept residual risk for internal network...",
  │         "relevance": 0.92,
  │         "confidence": "high"
  │       }]
  │
  │ Decision: Client accepts residual risk for internal threats
  │ ✓ Adjust severity from HIGH to MEDIUM
  ▼
```

### 3. Cleanup After Workflow

```
Workflow Complete
  │
  │ on_workflow_complete(workflow_run_id)
  │
  ▼
Completion Handler
  │
  │ from common.mcp.client_context_client import clear_client_context_data
  │ await clear_client_context_data()
  │   │
  │   │ Strategy 1: Try API endpoint
  │   │ HTTP POST http://ansvar-client-context-mcp:3000/clear-all
  │   │
  │   ▼
  │ MCP Server
  │   - DELETE FROM context_entries
  │   - DELETE FROM documents
  │   - VACUUM
  │   │
  │   ◀─ Response: {"status": "cleared", "preferences_deleted": 4, ...}
  │
  │ If API fails:
  │   │
  │   │ Strategy 2: Docker exec
  │   │ docker exec ansvar-client-context-mcp rm -f /app/data/*.db
  │   │
  │   │ If that fails:
  │   │
  │   │ Strategy 3: Container restart
  │   │ docker restart ansvar-client-context-mcp
  │   │ (tmpfs clears on restart)
  │
  │ Log cleanup result
  ▼
Data cleared from tmpfs
```

## Network Architecture

```
Docker Networks:
┌─────────────────────────────────────────────────────────────┐
│  ansvar-network & ansvar_platform_default                   │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  ┌──────────────────────┐    ┌────────────────────────┐    │
│  │  Workflow Service    │◀──▶│ Client Context MCP     │    │
│  │  (Python)            │    │ (Node.js/TypeScript)   │    │
│  │                      │    │                        │    │
│  │  Port: 8000          │    │  Internal: 3000        │    │
│  │  Host: workflow-svc  │    │  External: 8302        │    │
│  │                      │    │  Host: ansvar-client-  │    │
│  │  Uses Python client  │    │         context-mcp    │    │
│  │  to call MCP via:    │    │                        │    │
│  │  ansvar-client-      │    │  Storage: tmpfs        │    │
│  │  context-mcp:3000    │    │  (/app/data - 512MB)   │    │
│  └──────────────────────┘    └────────────────────────┘    │
│            │                           │                    │
│            │                           │                    │
│            ▼                           ▼                    │
│  ┌──────────────────────┐    ┌────────────────────────┐    │
│  │  All Workflow Agents │    │  External Access       │    │
│  │  (STRIDE, TPRM, etc.)│    │  localhost:8302        │    │
│  │                      │    │  (for testing)         │    │
│  │  Import from:        │    └────────────────────────┘    │
│  │  common.mcp.client_  │                                   │
│  │  context_client      │                                   │
│  └──────────────────────┘                                   │
│                                                             │
└─────────────────────────────────────────────────────────────┘

External Services:
┌─────────────────────────────────────────────────────────────┐
│  Anthropic API                                              │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  Client Context MCP ──▶ Claude Sonnet 4.5                  │
│  (for extraction only)  api.anthropic.com                   │
│                                                             │
│  Model: claude-sonnet-4-5-20250929                          │
│  Temperature: 0.0 (deterministic)                           │
│  Max tokens: 8000                                           │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

## Storage Architecture

```
Container: ansvar-client-context-mcp
┌─────────────────────────────────────────────────────────────┐
│  /app/                                                      │
│  ├── dist/              (compiled JavaScript)               │
│  │   ├── server.js                                          │
│  │   ├── db/                                                │
│  │   ├── tools/                                             │
│  │   └── extraction/                                        │
│  │                                                          │
│  └── data/              (tmpfs mount - EPHEMERAL)           │
│      └── context.db     (SQLite database)                   │
│          ├── documents table                                │
│          ├── context_entries table                          │
│          └── context_fts virtual table                      │
│                                                             │
│  tmpfs Configuration:                                       │
│  - Size: 512MB                                              │
│  - Mode: 1777 (rwxrwxrwx + sticky bit)                      │
│  - Storage: RAM (not disk)                                  │
│  - Persistence: None (clears on restart)                    │
│  - Security: No data leakage between runs                   │
└─────────────────────────────────────────────────────────────┘
```

## Python Client Architecture

```
common/mcp/client_context_client.py
┌─────────────────────────────────────────────────────────────┐
│  ClientContextClient                                        │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  ┌────────────────────────────────────────────┐             │
│  │  HTTP Client (httpx.AsyncClient)          │             │
│  │  - Base URL: ansvar-client-context-mcp:3000│             │
│  │  - Timeout: 120 seconds (LLM extraction)  │             │
│  │  - Async operations                        │             │
│  └────────────────────────────────────────────┘             │
│                                                             │
│  Public Methods:                                            │
│  ├─ parse_content(filename, bytes) → {doc_id, ...}         │
│  ├─ extract_context(doc_id) → {preferences, rules, ...}    │
│  ├─ search_client_context(query, category?) → [results]    │
│  ├─ has_control(name) → {exists, control_name, ...}        │
│  ├─ get_context_metadata() → {preferences_count, ...}      │
│  ├─ update_extraction(doc_id, corrections) → {...}         │
│  └─ clear_all_data() → {status, method, ...}               │
│                                                             │
│  Singleton Pattern:                                         │
│  └─ get_client_context_client() → ClientContextClient      │
│                                                             │
│  Utility Functions:                                         │
│  └─ clear_client_context_data() → {status, ...}            │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

## Integration Points Summary

| Component | Location | Status | Purpose |
|-----------|----------|--------|---------|
| **MCP Server** | `client_context_mcp/` | ✅ Complete | Parse & extract context |
| **Docker Service** | `docker-compose.mcp.yml` | ✅ Complete | Container orchestration |
| **Python Client** | `common/mcp/client_context_client.py` | ✅ Complete | MCP communication |
| **Intake API** | `services/workflow_service/api/intake.py` | ⏳ Pending | Upload & extraction |
| **Frontend Form** | `frontend/src/components/WorkflowIntake/` | ⏳ Pending | File upload UI |
| **Agent Prompts** | `workflow_packages/*/config/` | ⏳ Pending | System prompt updates |
| **Cleanup Handler** | `services/.../completion_handlers.py` | ⏳ Pending | Data cleanup |

## Security Model

```
Data Lifecycle:
┌─────────────────────────────────────────────────────────────┐
│  Upload → Parse → Extract → Store (tmpfs) → Query → Clear  │
└─────────────────────────────────────────────────────────────┘
           ▲                                            ▲
           │                                            │
           │ Claude API                                 │
           │ (extraction only)                          │
           │                                            │
           └────────────────────────────────────────────┘
                        Data never persists

Cleanup Strategies:
1. API endpoint (/clear-all)
   └─ DELETE FROM tables + VACUUM

2. Docker exec (if API fails)
   └─ rm -f /app/data/*.db

3. Container restart (if exec fails)
   └─ tmpfs clears automatically

4. Manual intervention (if all fail)
   └─ Logged error for ops team
```
