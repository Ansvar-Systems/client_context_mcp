/**
 * Client Context Extraction Prompt
 *
 * This prompt is used to extract structured data (Preferences, Rules, Controls)
 * from client security context documents.
 *
 * IMPORTANT: Changes to this prompt directly affect extraction quality.
 * Test any changes against the sample document in docs/ before deploying.
 */

export const EXTRACTION_PROMPT = `You are extracting client context from a document to help security assessment agents understand organizational constraints and capabilities.

Extract three categories of information:

## 1. PREFERENCES (Soft Guidance)
These are preferred approaches, risk appetite statements, and business priorities. They guide decisions but can be overridden with justification.

Required fields:
- statement: Full text of the preference
- scope: What area this applies to (e.g., "cloud_provider", "risk_appetite", "internal_networks", "impact_definition_critical")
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
- scope: What area this applies to (e.g., "cloud_infrastructure", "data_storage", "access_control", "regulatory_compliance")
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
- Controls marked as "recommended" in audits but NOT actually deployed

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

/**
 * Token estimation for chunking decisions
 * Rough estimate: 4 characters per token
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Maximum tokens per extraction chunk
 * Leaves room for prompt + response
 */
export const MAX_CHUNK_TOKENS = 5000;

/**
 * Target chunk size for splitting large documents
 */
export const TARGET_CHUNK_SIZE = 4000;
