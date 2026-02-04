# Client Context MCP - Design Document

**Date:** 2026-02-04
**Status:** Approved for Implementation
**Author:** Brainstorming Session

## Overview

**Purpose:** Provide agents with organization-specific context (risk appetite, policies, existing controls) during workflow execution, enabling accurate risk assessments and recommendations tailored to the client's environment.

**Key Principles:**
- **Ephemeral Storage:** Client context uploaded per workflow run, cleared on completion (data minimization)
- **MCP-First:** Agents query via MCP tools when needed, system prompts guide when to use
- **Structured Extraction:** Parse DOCX/PDF/JSON to extract Preferences, Rules, and Existing Controls
- **Flexible Querying:** Natural language search across all extracted data (not rigid predefined queries)

## Architecture

**Pattern:**
```
Workflow Intake Form
  ↓ (upload client_context.docx)
Client Context MCP (port 8302)
  ↓ (parse & extract)
SQLite Database (tmpfs)
  ← (query via MCP tools)
All Workflow Agents
```

**Similar to Document-Logic MCP:**
- tmpfs storage (ephemeral, clears on container restart)
- Multi-format parsing (DOCX/PDF/JSON)
- Structured extraction to SQLite
- Automatic cleanup on workflow completion

**Different from Document-Logic MCP:**
- Domain: Client policies vs vendor documents
- Extraction schema: Preferences/Rules/Controls vs vendor profile
- Query focus: Risk appetite/constraints vs vendor capabilities

## Data Model

### Extraction Schema

When a client context document is uploaded, the MCP extracts structured data into three categories:

#### 1. Preferences (Soft Guidance)

Risk appetite statements, preferred approaches, business priorities.

**Fields:**
- `statement` (string): Full text of the preference
- `scope` (string): What area this applies to (e.g., "cloud_provider", "risk_appetite", "internal_networks")
- `primary_choice` (string, optional): Preferred option
- `acceptable_alternatives` (array, optional): Acceptable alternatives
- `binding` (string): Always "soft" for preferences
- `source` (string, optional): Section/page reference
- `confidence` (string): "high" | "medium" | "low" - extraction confidence
- `conflicts_with` (string, optional): Reference to conflicting statement

**Example:**
```json
{
  "statement": "We prefer AWS but Azure is acceptable for non-critical workloads",
  "scope": "cloud_provider",
  "primary_choice": "AWS",
  "acceptable_alternatives": ["Azure (non-critical only)"],
  "binding": "soft",
  "source": "Section 2.1",
  "confidence": "high"
}
```

#### 2. Rules (Hard Constraints)

Mandatory policies, regulatory requirements, architectural constraints.

**Fields:**
- `statement` (string): Full text of the rule
- `scope` (string): What area this applies to (e.g., "cloud_infrastructure", "data_storage")
- `binding` (string): "mandatory" (must comply) | "recommended" (should comply)
- `source` (string, optional): Policy name, standard reference (e.g., "CISO Policy 2024-03", "ISO 27001 A.12.3")
- `confidence` (string): "high" | "medium" | "low"
- `conflicts_with` (string, optional): Reference to conflicting rule

**Example:**
```json
{
  "statement": "All cloud providers must be EU-based and GDPR-compliant",
  "scope": "cloud_infrastructure",
  "binding": "mandatory",
  "source": "Data Protection Policy 2024",
  "confidence": "high"
}
```

#### 3. Existing Controls (What's Deployed)

**Structured inventory** with fields:

**Fields:**
- `control_name` (string): Short name (e.g., "DLP", "WAF", "MFA")
- `control_type` (string): "technical" | "procedural" | "physical"
- `coverage` (string): Where deployed (e.g., "all endpoints", "cloud only", "datacenter")
- `status` (string): "operational" (fully deployed) | "partial" (limited deployment) | "planned" (not yet deployed)
- `description` (string): Full description including vendor/technology
- `aliases` (array): Alternative names for search matching
- `confidence` (string): "high" | "medium" | "low"

**Why structured controls?**
Agents frequently need to check "Do we have X?" - structured inventory enables precise matching. Freeform search might miss "DLP" if document says "data loss prevention system" or "Forcepoint."

**Example:**
```json
{
  "control_name": "DLP",
  "control_type": "technical",
  "coverage": "all endpoints",
  "status": "operational",
  "description": "Forcepoint DLP monitoring email, web browsing, and USB transfers. Blocks sensitive data exfiltration.",
  "aliases": ["Data Loss Prevention", "Forcepoint", "data exfiltration prevention"],
  "confidence": "high"
}
```

### Database Schema (SQLite on tmpfs)

```sql
-- Core tables
CREATE TABLE documents (
    doc_id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE context_entries (
    id INTEGER PRIMARY KEY,
    doc_id TEXT NOT NULL,
    category TEXT NOT NULL,  -- 'preference' | 'rule' | 'control'
    statement TEXT NOT NULL,
    scope TEXT,
    source TEXT,
    confidence TEXT,
    conflicts_with TEXT,
    metadata TEXT,           -- JSON for category-specific fields
    FOREIGN KEY (doc_id) REFERENCES documents(doc_id)
);

-- Indexes for cleanup performance
CREATE INDEX idx_context_doc ON context_entries(doc_id);
CREATE INDEX idx_context_category ON context_entries(category);
CREATE INDEX idx_context_scope ON context_entries(scope);

-- Full-text search (unified across all categories)
CREATE VIRTUAL TABLE context_fts USING fts5(
    statement, scope, source,
    content='context_entries',
    content_rowid='id'
);
```

**Note:** Unified `context_entries` table simplifies "search everything" queries with optional category filtering. FTS5 provides keyword-based search; post-MVP can add embeddings for semantic search.

## MCP Tools & Endpoints

### Core Tools (MVP)

#### 1. Document Lifecycle

```python
# Upload and parse client context document
parse_content(filename: str, content: bytes) -> dict
# Returns: {"doc_id": "ctx_abc123", "sections_parsed": 3}

# Extract structured data (Preferences/Rules/Controls)
extract_context(doc_id: str) -> dict
# Returns: {
#   "preferences": 4,
#   "rules": 5,
#   "controls": 3,
#   "categories": ["cloud_provider", "risk_appetite", ...]
# }
# OR: {"status": "no_context_found", "message": "...", "suggestions": [...]}

# Apply user corrections to extraction
update_extraction(doc_id: str, corrections: dict) -> dict
# corrections: {"preferences": [...], "rules": [...], "controls": [...]}

# Clear all data (workflow completion)
clear_all_data() -> dict
# Multi-strategy cleanup (API → Docker exec → Container restart)
```

#### 2. Query Interface

```python
# Natural language search across all context
search_client_context(query: str, category: str = None) -> list[dict]
# Examples:
#   "What's our risk appetite for internal network threats?"
#   "Do we have DLP deployed?"
#   "Is AWS allowed as a cloud provider?"
#
# category filter: "preference" | "rule" | "control" (optional)
#
# Returns:
# [
#     {
#         "type": "preference",
#         "statement": "We accept residual risk for internal network threats",
#         "scope": "internal_network",
#         "relevance": 0.92,  # helps agents judge confidence
#         "source": "Section 2.3",  # traceability for reports
#         "confidence": "high"
#     },
#     ...
# ]

# Discovery: what's available?
get_context_metadata() -> dict
# Returns: {
#   "preferences_count": 4,
#   "rules_count": 5,
#   "controls": [
#       {"name": "DLP", "status": "operational", "type": "technical"},
#       {"name": "WAF", "status": "partial", "type": "technical"},
#       ...
#   ],
#   "categories": ["risk_appetite", "compliance", "architecture", "controls"]
# }

# Boolean control check (common pattern - included in MVP)
has_control(name: str) -> dict
# Returns (if found):
# {
#   "exists": true,
#   "control_name": "DLP",
#   "status": "operational",  # or "partial" or "planned"
#   "coverage": "all endpoints",
#   "description": "Forcepoint DLP..."
# }
# Returns (if not found):
# {
#   "exists": false,
#   "searched_for": "DLP",
#   "similar_controls": ["Data Loss Prevention"]  # fuzzy match suggestions
# }
```

#### 3. Structured Helpers (Post-MVP)

Add based on observed usage patterns:

```python
# If listing all controls becomes common
list_controls(status: str = None) -> list[dict]

# If rule checking becomes common
check_rule(scope: str, scenario: str) -> dict

# If risk appetite queries dominate
get_risk_appetite(threat_type: str) -> dict
```

**Design Decision:** Start with flexible `search_client_context(query)` (natural language) plus `has_control(name)` (boolean check for controls). The `has_control()` function is included in MVP because control existence checks are a frequent agent pattern and the structured controls table supports precise matching. Additional structured helpers can be added based on observed usage patterns.

### Tool Registration with Agents

All agents automatically have access via MCP tool registry. Agent system prompts guide usage:

```
You have access to client_context MCP for organization-specific context.

Use search_client_context(query) to:
- Check if controls exist before recommending them
- Understand risk appetite when rating threats
- Verify if approaches comply with client rules

Call get_context_metadata() first to see what's available.

If client context is unavailable (query returns empty), proceed with default assumptions.
```

## Workflow Integration

### Intake Form Flow

Client context upload happens **before workflow execution starts**, creating a validation gate:

```
┌─────────────────────────────────────────────┐
│ Workflow Intake Form                        │
├─────────────────────────────────────────────┤
│ 1. System Description: [text input]        │
│ 2. Architecture Docs: [upload]             │
│ 3. Client Context: [upload .docx/.pdf]     │ ← New field (optional)
│    └─> Parse & extract automatically        │
│    └─> Show validation summary (live)       │
│                                             │
│ 📋 Extracted Client Context (12 items)     │
│                                             │
│ Preferences (4):                            │
│   • Cloud provider: AWS preferred, Azure   │
│     acceptable (high confidence)            │
│   • Risk appetite: Accept residual risk    │
│     for internal network threats (medium)   │
│   ...                                       │
│                                             │
│ Rules (5):                                  │
│   • Cloud providers must be EU-based and   │
│     GDPR-compliant [mandatory] (high)       │
│   • All critical changes require CISO      │
│     approval [mandatory] (high)             │
│   ...                                       │
│                                             │
│ Controls (3):                               │
│   ✅ DLP - technical - all endpoints        │
│      (operational, high confidence)         │
│   ⚠️ WAF - technical - public web apps      │
│      (partial, medium confidence)           │
│   📅 SIEM - technical - datacenter          │
│      (planned, high confidence)             │
│   ...                                       │
│                                             │
│ [Edit Extraction] [Start Workflow]         │
└─────────────────────────────────────────────┘
```

**UI Design:** Summary view (not raw JSON) makes validation accessible to security architects, not just developers.

### Backend Integration

```python
# services/workflow_service/api/intake.py

@router.post("/workflows/{workflow_id}/intake")
async def submit_intake_form(
    workflow_id: str,
    system_description: str,
    architecture_docs: UploadFile,
    client_context: UploadFile = None,  # Optional
    ...
):
    if client_context:
        # 1. Parse client context immediately
        ctx_content = await client_context.read()
        parse_result = await client_context_mcp.parse_content(
            filename=client_context.filename,
            content=ctx_content
        )

        # 2. Extract structured data
        extraction = await client_context_mcp.extract_context(
            doc_id=parse_result["doc_id"]
        )

        # 3. Handle extraction failure
        if extraction.get("status") == "no_context_found":
            return {
                "status": "extraction_failed",
                "error": extraction["message"],
                "suggestions": extraction["suggestions"],
                "retry_upload": True
            }

        # 4. Return extraction for validation (frontend shows summary)
        return {
            "status": "pending_validation",
            "client_context": {
                "doc_id": parse_result["doc_id"],
                "extraction": extraction  # Frontend renders summary
            },
            "workflow_ready": False
        }
    else:
        # No client context - workflow runs with defaults
        return {
            "status": "ready",  # Skip validation step
            "client_context": None,
            "workflow_ready": True
        }

@router.post("/workflows/{workflow_id}/intake/confirm")
async def confirm_intake(
    workflow_id: str,
    corrections: dict = None  # Optional user edits
):
    # Apply any corrections to extraction
    if corrections:
        await client_context_mcp.update_extraction(corrections)

    # Mark context as validated + log audit trail
    await workflow_runs.update(
        workflow_id=workflow_id,
        metadata={
            "client_context_validated": True,
            "client_context_hash": hash(extraction),  # Reproducibility
            "client_context_summary": {
                "preferences": 4,
                "rules": 5,
                "controls": 3
            }
        }
    )

    # Start workflow execution
    await orchestrator.start_workflow_run(workflow_id)
```

**Audit Trail:** Log context summary/hash in workflow metadata for reproducibility, even though actual data is ephemeral. Deliverables can reference "Assessment performed with 5 client rules, 3 existing controls" without storing content.

### Agent Access During Execution

Once workflow starts, all agents can query:

```python
# In any workflow step (agent execution)
# Agent system prompt includes guidance to use client_context MCP

# Example: STRIDE Threat Identifier agent
results = await client_context_mcp.search_client_context(
    query="Do we have data loss prevention controls?",
    category="controls"
)

if results and results[0]["relevance"] > 0.8:
    # DLP exists - don't flag data exfiltration as unmitigated
    threat["mitigated_by"] = results[0]["statement"]
    threat["existing_control"] = results[0]["control_name"]
```

### Cleanup on Completion

```python
# services/workflow_service/domain/completion_handlers.py

async def on_workflow_complete(workflow_run_id: str):
    # Clear client context (ephemeral storage)
    await client_context_mcp.clear_all_data()

    # Also clear document-logic MCP if TPRM workflow
    if workflow_type == "TPRM":
        await document_logic_mcp.clear_all_data()
```

## Extraction Prompt Design

**The extraction prompt is critical** - it determines how well the MCP parses unstructured documents into the structured Preferences/Rules/Controls schema.

### Prompt Template

```typescript
// src/extraction/prompt.ts

const EXTRACTION_PROMPT = `You are extracting client context from a document to help security assessment agents understand organizational constraints and capabilities.

Extract three categories of information:

## 1. PREFERENCES (Soft Guidance)
These are preferred approaches, risk appetite statements, and business priorities. They guide decisions but can be overridden with justification.

Required fields:
- statement: Full text of the preference
- scope: What area this applies to (e.g., "cloud_provider", "risk_appetite", "internal_networks")
- primary_choice: Preferred option (if applicable)
- acceptable_alternatives: Array of acceptable alternatives (if applicable)
- binding: Always "soft" for preferences
- source: Section/page reference in document
- confidence: "high" (explicitly stated) | "medium" (clearly implied) | "low" (inferred)

Example:
{
  "statement": "We prefer AWS but Azure is acceptable for non-critical workloads",
  "scope": "cloud_provider",
  "primary_choice": "AWS",
  "acceptable_alternatives": ["Azure (non-critical only)"],
  "binding": "soft",
  "source": "Section 2.1",
  "confidence": "high"
}

## 2. RULES (Hard Constraints)
These are mandatory policies, regulatory requirements, and architectural constraints. They MUST be followed.

Required fields:
- statement: Full text of the rule
- scope: What area this applies to (e.g., "cloud_infrastructure", "data_storage", "access_control")
- binding: "mandatory" (must comply) or "recommended" (should comply)
- source: Policy name, standard reference, or section (e.g., "CISO Policy 2024-03", "ISO 27001 A.12.3")
- confidence: "high" | "medium" | "low"

Example:
{
  "statement": "All cloud providers must be EU-based and GDPR-compliant",
  "scope": "cloud_infrastructure",
  "binding": "mandatory",
  "source": "Data Protection Policy 2024",
  "confidence": "high"
}

## 3. CONTROLS (Existing Security Controls)
These are security controls already deployed. Agents should not recommend controls that already exist.

Required fields:
- control_name: Short name (e.g., "DLP", "WAF", "MFA")
- control_type: "technical" | "procedural" | "physical"
- coverage: Where deployed (e.g., "all endpoints", "cloud only", "datacenter")
- status: "operational" (fully deployed), "partial" (limited deployment), "planned" (not yet deployed)
- description: Full description including vendor/technology
- aliases: Array of alternative names (for search matching)
- confidence: "high" | "medium" | "low"

Example:
{
  "control_name": "DLP",
  "control_type": "technical",
  "coverage": "all endpoints",
  "status": "operational",
  "description": "Forcepoint DLP monitoring email, web browsing, and USB transfers. Blocks sensitive data exfiltration.",
  "aliases": ["Data Loss Prevention", "Forcepoint", "data exfiltration prevention"],
  "confidence": "high"
}

## EXTRACTION RULES

1. **Be conservative**: Only extract information explicitly stated. Don't infer.
2. **Preserve nuance**: If a preference has conditions ("AWS preferred, Azure for non-critical"), capture both.
3. **Separate preferences from rules**: "We prefer X" = preference. "X is required" = rule.
4. **Extract all synonyms**: For controls, include vendor names, acronyms, and full names in aliases.
5. **Source everything**: Always include section/page reference for traceability.
6. **Handle ambiguity**: If unclear whether something is a preference or rule, default to preference (softer binding).
7. **Flag conflicts**: If the document contains contradictory statements (e.g., "AWS required" in one section, "No public cloud" in another), extract both and add a "conflicts_with" field referencing the other statement.
8. **Assign confidence**: Mark extraction confidence based on how explicit the statement is.
9. **Extract impact definitions**: If the document defines impact levels (Critical/High/Medium/Low) with specific thresholds (financial, operational, reputational), extract each as a preference with scope="impact_definition_{level}".
10. **Extract regulatory requirements as rules**: Statements like "We must comply with X" or "We are subject to Y" are mandatory rules with scope="regulatory_compliance" and source referencing the regulation.
11. **Distinguish policy from implementation**: A policy requirement ("MFA is required") and a deployed control ("MFA via Okta, partial coverage") are separate extractions. Extract both - they may differ.

## WHAT NOT TO EXTRACT

- General company descriptions ("We are a financial services firm")
- Historical information ("In 2020 we migrated to AWS")
- Aspirational statements without commitment ("We hope to implement MFA")
- Technical specifications that aren't controls ("Our servers run Ubuntu 22.04")

## OUTPUT FORMAT

Return JSON with three arrays:

\`\`\`json
{
  "preferences": [...],
  "rules": [...],
  "controls": [...]
}
\`\`\`

---

Now extract from the following document:

{{DOCUMENT_CONTENT}}
`;
```

### Extraction Process

```typescript
// src/extraction/extract.ts

async function extractContext(docId: string): Promise<ExtractionResult> {
  // 1. Load parsed document sections
  const sections = await db.getDocumentSections(docId);

  // 2. Handle large documents (chunked extraction)
  if (estimateTokens(sections) > 6000) {
    return await extractChunked(docId, sections);
  }

  // 3. Call LLM with extraction prompt
  const response = await llm.complete({
    model: "claude-sonnet-4-5-20250929",  // Latest model
    temperature: 0.0,  // Deterministic extraction
    max_tokens: 8000,
    system: EXTRACTION_PROMPT,
    messages: [{
      role: "user",
      content: sections.join("\n\n")
    }]
  });

  // 4. Parse and validate JSON response
  const extracted = JSON.parse(response.content);

  // 5. Check if document contains no extractable context
  if (extracted.preferences.length === 0 &&
      extracted.rules.length === 0 &&
      extracted.controls.length === 0) {
    return {
      status: "no_context_found",
      message: "Document doesn't appear to contain policies, preferences, or controls. Expected sections about risk appetite, security policies, or existing controls.",
      suggestions: [
        "Check document format",
        "Ensure relevant sections are included"
      ]
    };
  }

  // 6. Validate schema
  validateExtraction(extracted);

  // 7. Store in database
  await db.insertContextEntries(docId, extracted);

  // 8. Populate FTS index
  await db.indexForSearch(docId);

  return {
    preferences: extracted.preferences.length,
    rules: extracted.rules.length,
    controls: extracted.controls.length,
    categories: [...new Set(
      [...extracted.preferences.map(p => p.scope),
       ...extracted.rules.map(r => r.scope)]
    )]
  };
}

async function extractChunked(docId: string, sections: string[]): Promise<ExtractionResult> {
  const results = { preferences: [], rules: [], controls: [] };

  for (const chunk of chunkSections(sections, 5000)) {
    const partial = await extractSingleChunk(chunk);
    results.preferences.push(...partial.preferences);
    results.rules.push(...partial.rules);
    results.controls.push(...partial.controls);
  }

  // Deduplicate controls by name/aliases
  results.controls = deduplicateControls(results.controls);

  return results;
}
```

### Validation

```typescript
// src/extraction/validators.ts

function validateExtraction(extracted: any): void {
  // Check required fields
  for (const pref of extracted.preferences) {
    if (!pref.statement || !pref.scope || !pref.binding) {
      throw new ValidationError("Preference missing required fields");
    }
  }

  // Normalize bindings
  for (const rule of extracted.rules) {
    if (!["mandatory", "recommended"].includes(rule.binding)) {
      rule.binding = "mandatory";  // Default to mandatory for safety
    }
  }

  // Normalize control status
  for (const control of extracted.controls) {
    if (!["operational", "partial", "planned"].includes(control.status)) {
      control.status = "partial";  // Default to partial (conservative)
    }

    // Ensure aliases is array
    if (!control.aliases) {
      control.aliases = [control.control_name];
    }
  }

  // Normalize confidence
  const validConfidence = ["high", "medium", "low"];
  for (const item of [...extracted.preferences, ...extracted.rules, ...extracted.controls]) {
    if (!validConfidence.includes(item.confidence)) {
      item.confidence = "medium";  // Default
    }
  }
}

function deduplicateControls(controls: Control[]): Control[] {
  const seen = new Map<string, Control>();

  for (const control of controls) {
    const key = control.control_name.toLowerCase();

    // Check if we've seen this control or any of its aliases
    let isDuplicate = false;
    for (const alias of control.aliases || []) {
      if (seen.has(alias.toLowerCase())) {
        isDuplicate = true;
        break;
      }
    }

    if (!isDuplicate) {
      seen.set(key, control);
    }
  }

  return Array.from(seen.values());
}
```

## Implementation Structure

### MCP Server File Structure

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
├── Dockerfile                 # Container with tmpfs
├── package.json
├── tsconfig.json
└── README.md
```

### Platform Integration

```
common/mcp/
├── eu_regulations_client.py
├── document_logic_client.py
└── client_context_client.py    # New client

docker-compose.mcp.yml
└── client-context-mcp:         # New service (port 8302)
      tmpfs: ["/app/data"]
```

### Client Implementation

```python
# common/mcp/client_context_client.py

import base64
import httpx
import structlog
from typing import Any, Dict, List, Optional

logger = structlog.get_logger(__name__)


class ClientContextMCPServiceUnavailableError(Exception):
    """Raised when Client Context MCP server is unavailable."""
    pass


class ClientContextClient:
    """Client for Client Context MCP server.

    Handles client policy/preference/control document parsing and querying.
    """

    def __init__(self, base_url: str = "http://ansvar-client-context-mcp:3000"):
        """Initialize Client Context MCP client.

        Args:
            base_url: Base URL for Client Context MCP server
        """
        self.base_url = base_url.rstrip('/')
        self._client = httpx.AsyncClient(timeout=60.0)

    async def health(self) -> Dict[str, Any]:
        """Check Client Context MCP server health."""
        try:
            response = await self._client.get(f"{self.base_url}/health")
            response.raise_for_status()
            return response.json()
        except httpx.HTTPError as e:
            raise ClientContextMCPServiceUnavailableError(
                f"Client Context MCP server unhealthy: {str(e)}"
            ) from e

    async def parse_content(self, filename: str, content: bytes) -> Dict[str, Any]:
        """Parse client context document.

        Args:
            filename: Name of the file being parsed
            content: Raw file bytes

        Returns:
            Parse result with doc_id and sections_parsed
        """
        try:
            payload = {
                "filename": filename,
                "content": base64.b64encode(content).decode("utf-8")
            }

            response = await self._client.post(
                f"{self.base_url}/parse-content",
                json=payload
            )
            response.raise_for_status()
            return response.json()

        except httpx.HTTPError as e:
            logger.error(
                "client_context_mcp.parse_failed",
                extra={"filename": filename, "error": str(e)}
            )
            raise ClientContextMCPServiceUnavailableError(
                f"Document parsing failed: {str(e)}"
            ) from e

    async def extract_context(self, doc_id: str) -> Dict[str, Any]:
        """Extract structured Preferences/Rules/Controls from parsed document.

        Args:
            doc_id: Document ID from parse_content() result

        Returns:
            Extraction result with counts or error status
        """
        try:
            payload = {"doc_id": doc_id}

            response = await self._client.post(
                f"{self.base_url}/extract",
                json=payload
            )
            response.raise_for_status()
            return response.json()

        except httpx.HTTPError as e:
            logger.error(
                "client_context_mcp.extract_failed",
                extra={"doc_id": doc_id, "error": str(e)}
            )
            raise ClientContextMCPServiceUnavailableError(
                f"Context extraction failed: {str(e)}"
            ) from e

    async def update_extraction(
        self,
        doc_id: str,
        corrections: Dict[str, List[Dict]]
    ) -> Dict[str, Any]:
        """Apply user corrections to extracted data.

        Args:
            doc_id: Document ID
            corrections: {"preferences": [...], "rules": [...], "controls": [...]}

        Returns:
            Updated extraction result
        """
        try:
            payload = {
                "doc_id": doc_id,
                "corrections": corrections
            }

            response = await self._client.post(
                f"{self.base_url}/update-extraction",
                json=payload
            )
            response.raise_for_status()
            return response.json()

        except httpx.HTTPError as e:
            logger.error(
                "client_context_mcp.update_failed",
                extra={"doc_id": doc_id, "error": str(e)}
            )
            raise ClientContextMCPServiceUnavailableError(
                f"Extraction update failed: {str(e)}"
            ) from e

    async def search_client_context(
        self,
        query: str,
        category: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        """Natural language search across client context.

        Args:
            query: Search query
            category: Optional filter ("preference" | "rule" | "control")

        Returns:
            List of matching context items with relevance scores
        """
        try:
            payload = {"query": query}
            if category:
                payload["category"] = category

            response = await self._client.post(
                f"{self.base_url}/search",
                json=payload
            )
            response.raise_for_status()
            return response.json()

        except httpx.HTTPError as e:
            logger.error(
                "client_context_mcp.search_failed",
                extra={"query": query, "error": str(e)}
            )
            return []

    async def get_context_metadata(self) -> Dict[str, Any]:
        """Get metadata about available client context.

        Returns:
            Summary of preferences, rules, controls, and categories
        """
        try:
            response = await self._client.get(f"{self.base_url}/metadata")
            response.raise_for_status()
            return response.json()

        except httpx.HTTPError as e:
            logger.warning(
                "client_context_mcp.metadata_failed",
                extra={"error": str(e)}
            )
            return {
                "preferences_count": 0,
                "rules_count": 0,
                "controls": [],
                "categories": []
            }

    async def clear_all_data(self) -> Dict[str, Any]:
        """Clear all client context data.

        SECURITY: Must be called when workflow completes to ensure
        no client data persists across workflow runs.

        Returns:
            Cleanup result
        """
        import subprocess

        container_name = "ansvar-client-context-mcp"

        # Strategy 1: Try the MCP /clear-all endpoint
        try:
            response = await self._client.post(
                f"{self.base_url}/clear-all",
                json={}
            )

            if response.status_code == 200:
                result = response.json()
                logger.info(
                    "client_context_mcp.data_cleared_via_api",
                    extra={"result": result}
                )
                return {"status": "cleared", "method": "api", **result}

        except Exception as e:
            logger.debug(
                "client_context_mcp.api_clear_not_available",
                extra={"error": str(e)}
            )

        # Strategy 2: Direct database deletion via Docker exec
        try:
            result = subprocess.run(
                [
                    "docker", "exec", container_name,
                    "sh", "-c",
                    "rm -f /app/data/*.db /app/data/*.docx /app/data/*.pdf /app/data/*.json 2>/dev/null; echo 'cleared'"
                ],
                capture_output=True,
                text=True,
                timeout=10
            )

            if result.returncode == 0 and "cleared" in result.stdout:
                logger.info(
                    "client_context_mcp.data_cleared_via_docker_exec",
                    extra={"container": container_name}
                )
                return {
                    "status": "cleared",
                    "method": "docker_exec",
                    "message": "Client context data cleared"
                }

        except (subprocess.TimeoutExpired, FileNotFoundError, Exception) as e:
            logger.debug(
                "client_context_mcp.docker_exec_failed",
                extra={"error": str(e)}
            )

        # Strategy 3: Container restart (tmpfs clears all data)
        try:
            logger.info(
                "client_context_mcp.attempting_container_restart",
                extra={"container": container_name}
            )

            result = subprocess.run(
                ["docker", "restart", container_name],
                capture_output=True,
                text=True,
                timeout=30
            )

            if result.returncode == 0:
                logger.info(
                    "client_context_mcp.container_restarted",
                    extra={"container": container_name}
                )
                return {
                    "status": "cleared",
                    "method": "container_restart",
                    "message": "Container restarted - tmpfs cleared all data"
                }

        except (subprocess.TimeoutExpired, FileNotFoundError, Exception) as e:
            logger.warning(
                "client_context_mcp.container_restart_error",
                extra={"error": str(e)}
            )

        # Strategy 4: All methods failed
        logger.error(
            "client_context_mcp.cleanup_failed_all_methods",
            extra={
                "container": container_name,
                "action_required": "Manual restart required",
                "command": f"docker restart {container_name}"
            }
        )
        return {
            "status": "failed",
            "message": f"Automatic cleanup failed. Manual action required: docker restart {container_name}"
        }

    async def close(self):
        """Close HTTP client."""
        await self._client.aclose()


# Singleton instance
_client_instance: Optional[ClientContextClient] = None


def get_client_context_client() -> ClientContextClient:
    """Get or create singleton ClientContextClient instance."""
    global _client_instance
    if _client_instance is None:
        _client_instance = ClientContextClient()
    return _client_instance


async def clear_client_context_data() -> Dict[str, Any]:
    """Utility function to clear all Client Context MCP data.

    Called from workflow completion handlers.
    """
    client = get_client_context_client()
    return await client.clear_all_data()


__all__ = [
    "ClientContextClient",
    "ClientContextMCPServiceUnavailableError",
    "get_client_context_client",
    "clear_client_context_data",
]
```

### Docker Configuration

```yaml
# docker-compose.mcp.yml

services:
  client-context-mcp:
    build:
      context: ../client-context-mcp
      dockerfile: Dockerfile
    container_name: ansvar-client-context-mcp
    environment:
      NODE_ENV: production
      PORT: "3000"
      LLM_PROVIDER: "anthropic"  # For extraction
      ANTHROPIC_API_KEY: "${ANTHROPIC_API_KEY}"
    ports:
      - "8302:3000"
    networks:
      - ansvar-network
    # CRITICAL: tmpfs for ephemeral storage
    tmpfs:
      - /app/data:size=512M,mode=1777
    restart: unless-stopped
```

## Future Enhancements

### Post-MVP Improvements

**1. Semantic Search (Beyond FTS5)**
- Add embeddings table + vector similarity search
- Better handling of synonym queries ("data theft" → "DLP prevents exfiltration")
- Implementation: Add embedding generation during extraction, use cosine similarity for search

**2. Structured Query Helpers**
- Based on observed agent usage patterns, add:
  - `list_controls(status="operational")` - if "do we have X?" queries dominate
  - `check_rule(scope="cloud", scenario="...")` - if rule checking is common
  - `get_risk_appetite(threat_type="...")` - if risk appetite queries frequent

**3. Multi-Document Context**
- Support uploading multiple context documents (policies, controls inventory, risk register)
- Merge extractions with conflict detection
- Tag source document for each extracted item

**4. Context Versioning**
- Track changes to client context over time
- Compare risk assessments across different policy versions
- Audit trail: "Assessment used v2.3 of client policies"

**5. Extraction Quality Metrics**
- Track extraction confidence scores
- Alert on low-confidence extractions requiring human review
- A/B test extraction prompts for improvement

**6. Integration with Compliance Frameworks**
- Map client rules to ISO 27001, NIST CSF controls
- Auto-suggest rules based on regulatory requirements
- Compliance gap analysis: "Your policies don't address X control"

## Success Criteria

**MVP Success:**
- [ ] Agents can upload client context via intake form
- [ ] Extraction produces structured Preferences/Rules/Controls
- [ ] Validation UI shows human-readable summary
- [ ] Agents query context during workflow execution
- [ ] Context cleared automatically on workflow completion
- [ ] No data leakage between workflow runs

**Quality Metrics:**
- Extraction accuracy: >90% of manually validated items correct
- Agent usage: >50% of STRIDE/TPRM workflows query client context
- User satisfaction: Validation UI clear, corrections rare (<10% of uploads)

## References

- **Document-Logic MCP:** Similar pattern for vendor documents
- **EU Regulations MCP:** MCP tool registry pattern
- **MCP Specification:** https://modelcontextprotocol.io
- **FTS5 Documentation:** https://www.sqlite.org/fts5.html

## Appendix: Example Client Context Document

```markdown
# Acme Corp Security Context

## Risk Appetite

We accept residual risk for threats isolated to internal corporate networks
that do not affect production systems or customer data. (Section 2.1)

For cloud infrastructure, we have low risk tolerance and require defense-in-depth.

## Cloud Infrastructure Policies

**MANDATORY:** All cloud providers must be EU-based and GDPR-compliant.
(Data Protection Policy 2024-03, Section 4.2)

**PREFERRED:** We prefer AWS for production workloads, but Azure is acceptable
for non-critical internal tools.

## Existing Security Controls

**Data Loss Prevention (DLP):**
- Type: Technical
- Coverage: All endpoints (laptops, desktops)
- Status: Operational
- Details: Forcepoint DLP monitoring email, web browsing, and USB transfers.
  Blocks sensitive data exfiltration based on classification labels.

**Web Application Firewall (WAF):**
- Type: Technical
- Coverage: Public-facing web applications only
- Status: Partial (not deployed for internal apps)
- Details: Cloudflare WAF with OWASP Core Rule Set

**Multi-Factor Authentication (MFA):**
- Type: Technical
- Coverage: All users
- Status: Planned (rollout Q2 2026)
- Details: Okta-based MFA for all cloud services
```

**Extraction Result:**

```json
{
  "preferences": [
    {
      "statement": "We accept residual risk for threats isolated to internal corporate networks that do not affect production systems or customer data.",
      "scope": "internal_networks",
      "binding": "soft",
      "source": "Section 2.1",
      "confidence": "high"
    },
    {
      "statement": "We prefer AWS for production workloads, but Azure is acceptable for non-critical internal tools.",
      "scope": "cloud_provider",
      "primary_choice": "AWS",
      "acceptable_alternatives": ["Azure (non-critical only)"],
      "binding": "soft",
      "confidence": "high"
    }
  ],
  "rules": [
    {
      "statement": "All cloud providers must be EU-based and GDPR-compliant.",
      "scope": "cloud_infrastructure",
      "binding": "mandatory",
      "source": "Data Protection Policy 2024-03, Section 4.2",
      "confidence": "high"
    }
  ],
  "controls": [
    {
      "control_name": "DLP",
      "control_type": "technical",
      "coverage": "all endpoints",
      "status": "operational",
      "description": "Forcepoint DLP monitoring email, web browsing, and USB transfers. Blocks sensitive data exfiltration based on classification labels.",
      "aliases": ["Data Loss Prevention", "Forcepoint", "data exfiltration prevention"],
      "confidence": "high"
    },
    {
      "control_name": "WAF",
      "control_type": "technical",
      "coverage": "public web apps",
      "status": "partial",
      "description": "Cloudflare WAF with OWASP Core Rule Set. Not deployed for internal apps.",
      "aliases": ["Web Application Firewall", "Cloudflare"],
      "confidence": "high"
    },
    {
      "control_name": "MFA",
      "control_type": "technical",
      "coverage": "all users",
      "status": "planned",
      "description": "Okta-based MFA for all cloud services. Rollout Q2 2026.",
      "aliases": ["Multi-Factor Authentication", "2FA", "Okta"],
      "confidence": "high"
    }
  ]
}
```
