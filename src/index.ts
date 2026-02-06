#!/usr/bin/env node

/**
 * Client Context MCP Server – Stdio Transport
 *
 * Entry point for local/CLI MCP usage (e.g., Claude Desktop, MCP Inspector).
 * Single-session, communicates over stdin/stdout.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { getDatabase, closeDatabase } from './database/db.js';
import {
  SERVER_NAME,
  SERVER_VERSION,
  SERVER_INSTRUCTIONS,
  TOOLS,
  handleToolCall,
} from './tools/definitions.js';

// ---------------------------------------------------------------------------
// Server setup
// ---------------------------------------------------------------------------

const server = new Server(
  { name: SERVER_NAME, version: SERVER_VERSION },
  {
    capabilities: { tools: {} },
    instructions: SERVER_INSTRUCTIONS,
  }
);

// ---------------------------------------------------------------------------
// Request handlers
// ---------------------------------------------------------------------------

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: TOOLS };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  return handleToolCall(name, args ?? {});
});

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  // Initialize database
  getDatabase();

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`✅ ${SERVER_NAME} v${SERVER_VERSION} started (stdio)`);
}

// Graceful shutdown
function shutdown(): void {
  console.error('Shutting down...');
  closeDatabase();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((err) => {
  console.error('Fatal error:', err);
  closeDatabase();
  process.exit(1);
});
