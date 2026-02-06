/**
 * MCP Tool Definitions – Central registry and dispatch
 *
 * Defines all 7 MCP tools with JSON Schema input schemas and a unified
 * handleToolCall dispatcher. Imported by both stdio and HTTP entry points.
 */

import type { Tool, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Preference, Rule, Control } from '../types.js';
import { parseDocument } from './parse.js';
import { extractContext } from './extract.js';
import { searchContext, hasControl } from './search.js';
import { getContextMetadata } from './metadata.js';
import { updateExtraction } from './update.js';
import { clearAllData } from './clear.js';

// ---------------------------------------------------------------------------
// Server metadata
// ---------------------------------------------------------------------------

export const SERVER_NAME = 'client-context-mcp';
export const SERVER_VERSION = '0.1.0';

// ---------------------------------------------------------------------------
// Agent onboarding instructions
// ---------------------------------------------------------------------------

export const SERVER_INSTRUCTIONS = `Client Context MCP provides organization-specific security context (risk appetite, policies, existing controls) extracted from client documents.

## Recommended Workflow

1. **parse_document** – Upload a client context document (DOCX/PDF/JSON). Returns a doc_id.
2. **extract_context** – Run LLM extraction on the parsed document to identify Preferences, Rules, and Controls.
3. **get_context_metadata** – Discover what context is available (counts, control inventory, categories).
4. **search_context** – Natural language search across all extracted context.
5. **has_control** – Quick boolean check: does a specific security control exist?
6. **update_extraction** – Apply corrections if the extraction missed or misclassified something.
7. **clear_all_data** – Clean up all ephemeral data when done.

## Data Categories

- **Preferences** (soft guidance): Risk appetite, preferred vendors, business priorities. Can be overridden with justification.
- **Rules** (hard constraints): Mandatory policies, regulatory requirements. Must be followed.
- **Controls** (deployed security): Existing controls the client already has. Avoid recommending what's already in place.

## Important Notes

- Documents are parsed and stored ephemerally. Data does not persist across server restarts.
- Extraction requires an ANTHROPIC_API_KEY environment variable.
- Always call parse_document before extract_context.
- Use search_context for broad queries, has_control for specific control checks.
`;

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

export const TOOLS: Tool[] = [
  {
    name: 'parse_document',
    description:
      'Upload and parse a client context document (DOCX, PDF, or JSON). Returns a doc_id for use with extract_context. Content must be base64-encoded.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: {
          type: 'string',
          description: 'Original filename with extension (e.g., "client_context.docx"). Used to determine parser.',
        },
        content: {
          type: 'string',
          description: 'Base64-encoded file content.',
        },
      },
      required: ['filename', 'content'],
    },
  },
  {
    name: 'extract_context',
    description:
      'Extract Preferences, Rules, and Controls from a previously parsed document using LLM analysis. Requires parse_document to be called first. Returns extraction summary with counts and categories.',
    inputSchema: {
      type: 'object',
      properties: {
        doc_id: {
          type: 'string',
          description: 'Document ID returned by parse_document.',
        },
      },
      required: ['doc_id'],
    },
  },
  {
    name: 'search_context',
    description:
      'Search across all extracted context using natural language. Uses FTS5 full-text search with BM25 relevance ranking. Returns matching Preferences, Rules, and Controls.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Natural language search query (e.g., "cloud provider requirements", "encryption policy").',
        },
        category: {
          type: 'string',
          enum: ['preference', 'rule', 'control'],
          description: 'Optional: filter results to a specific category.',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 20).',
          minimum: 1,
          maximum: 100,
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'has_control',
    description:
      'Check whether a specific security control exists in the extracted context. Matches against control names and aliases. Returns the control details if found, or similar controls as suggestions if not.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Control name to check (e.g., "MFA", "DLP", "WAF", "Data Loss Prevention").',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_context_metadata',
    description:
      'Get a summary of all available context: counts of preferences/rules/controls, full control inventory with status, and list of scope categories. Use this for discovery before searching.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'update_extraction',
    description:
      'Replace extracted context entries for a document with corrected versions. Useful when the LLM extraction missed items or misclassified them. Provide the full corrected set for each category you want to update.',
    inputSchema: {
      type: 'object',
      properties: {
        doc_id: {
          type: 'string',
          description: 'Document ID to update.',
        },
        corrections: {
          type: 'object',
          description: 'Corrected extraction data. Only include categories that need correction.',
          properties: {
            preferences: {
              type: 'array',
              description: 'Corrected preferences array.',
              items: {
                type: 'object',
                properties: {
                  statement: { type: 'string' },
                  scope: { type: 'string' },
                  primary_choice: { type: 'string' },
                  acceptable_alternatives: { type: 'array', items: { type: 'string' } },
                  binding: { type: 'string', enum: ['soft'] },
                  source: { type: 'string' },
                  confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
                },
                required: ['statement', 'scope'],
              },
            },
            rules: {
              type: 'array',
              description: 'Corrected rules array.',
              items: {
                type: 'object',
                properties: {
                  statement: { type: 'string' },
                  scope: { type: 'string' },
                  binding: { type: 'string', enum: ['mandatory', 'recommended'] },
                  source: { type: 'string' },
                  confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
                },
                required: ['statement', 'scope'],
              },
            },
            controls: {
              type: 'array',
              description: 'Corrected controls array.',
              items: {
                type: 'object',
                properties: {
                  control_name: { type: 'string' },
                  control_type: { type: 'string', enum: ['technical', 'procedural', 'physical'] },
                  coverage: { type: 'string' },
                  status: { type: 'string', enum: ['operational', 'partial', 'planned'] },
                  description: { type: 'string' },
                  aliases: { type: 'array', items: { type: 'string' } },
                  confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
                },
                required: ['control_name', 'control_type', 'coverage', 'status', 'description'],
              },
            },
          },
        },
      },
      required: ['doc_id', 'corrections'],
    },
  },
  {
    name: 'clear_all_data',
    description:
      'Delete all documents, context entries, and search indexes. Use this to clean up ephemeral data when a session is complete.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

// ---------------------------------------------------------------------------
// Tool dispatch
// ---------------------------------------------------------------------------

export async function handleToolCall(
  name: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  try {
    switch (name) {
      case 'parse_document': {
        const result = await parseDocument(
          args.filename as string,
          args.content as string
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      }

      case 'extract_context': {
        const result = await extractContext(args.doc_id as string);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      }

      case 'search_context': {
        const results = searchContext(
          args.query as string,
          args.category as string | undefined,
          args.limit as number | undefined
        );
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                { results, total: results.length, query: args.query },
                null,
                2
              ),
            },
          ],
        };
      }

      case 'has_control': {
        const result = hasControl(args.name as string);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      }

      case 'get_context_metadata': {
        const metadata = getContextMetadata();
        return {
          content: [{ type: 'text', text: JSON.stringify(metadata, null, 2) }],
        };
      }

      case 'update_extraction': {
        const corrections = args.corrections as {
          preferences?: Preference[];
          rules?: Rule[];
          controls?: Control[];
        };
        const result = updateExtraction(args.doc_id as string, corrections);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      }

      case 'clear_all_data': {
        const result = clearAllData();
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      }

      default:
        return {
          content: [
            { type: 'text', text: JSON.stringify({ error: `Unknown tool: ${name}` }) },
          ],
          isError: true,
        };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
      isError: true,
    };
  }
}
