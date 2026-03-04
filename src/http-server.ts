#!/usr/bin/env node

/**
 * Client Context MCP Server – Streamable HTTP Transport
 *
 * Entry point for remote/containerised usage with session management.
 * Serves MCP at /mcp and a health check at /health.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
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
import { parseDocument } from './tools/parse.js';
import { extractContext } from './tools/extract.js';
import { searchContext, hasControl } from './tools/search.js';
import { getContextMetadata } from './tools/metadata.js';
import { updateExtraction } from './tools/update.js';
import { clearAllData } from './tools/clear.js';

const PORT = parseInt(process.env.PORT || '3000', 10);

// ---------------------------------------------------------------------------
// Helpers for REST endpoints
// ---------------------------------------------------------------------------

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function jsonResponse(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function handleRestRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  // All REST routes require POST (except /metadata which accepts GET)
  if (pathname === '/metadata' && req.method === 'GET') {
    try {
      const metadata = getContextMetadata();
      jsonResponse(res, 200, metadata);
    } catch (err) {
      jsonResponse(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  if (req.method !== 'POST') return false;

  try {
    const rawBody = await readBody(req);
    const body = rawBody ? JSON.parse(rawBody) : {};

    switch (pathname) {
      case '/parse-content': {
        if (!body.filename || !body.content) {
          jsonResponse(res, 400, { error: 'filename and content (base64) are required' });
          return true;
        }
        const result = await parseDocument(body.filename, body.content);
        jsonResponse(res, 200, result);
        return true;
      }

      case '/extract': {
        if (!body.doc_id) {
          jsonResponse(res, 400, { error: 'doc_id is required' });
          return true;
        }
        const result = await extractContext(body.doc_id);
        jsonResponse(res, 200, result);
        return true;
      }

      case '/search': {
        if (!body.query) {
          jsonResponse(res, 400, { error: 'query is required' });
          return true;
        }
        const results = searchContext(body.query, body.category, body.limit);
        jsonResponse(res, 200, results);
        return true;
      }

      case '/has-control': {
        if (!body.name) {
          jsonResponse(res, 400, { error: 'name is required' });
          return true;
        }
        const result = hasControl(body.name);
        jsonResponse(res, 200, result);
        return true;
      }

      case '/update-extraction': {
        if (!body.doc_id || !body.corrections) {
          jsonResponse(res, 400, { error: 'doc_id and corrections are required' });
          return true;
        }
        const result = updateExtraction(body.doc_id, body.corrections);
        jsonResponse(res, 200, result);
        return true;
      }

      case '/clear-all': {
        const result = clearAllData();
        jsonResponse(res, 200, result);
        return true;
      }

      default:
        return false;
    }
  } catch (err) {
    jsonResponse(res, 500, { error: err instanceof Error ? err.message : String(err) });
    return true;
  }
}

// ---------------------------------------------------------------------------
// MCP server factory (one per HTTP session)
// ---------------------------------------------------------------------------

function createMcpServer(): Server {
  getDatabase(); // Singleton – safe to call multiple times

  const mcpServer = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions: SERVER_INSTRUCTIONS,
    }
  );

  mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: TOOLS };
  });

  mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    return handleToolCall(name, args ?? {});
  });

  return mcpServer;
}

// ---------------------------------------------------------------------------
// HTTP server with session management
// ---------------------------------------------------------------------------

interface Session {
  transport: StreamableHTTPServerTransport;
  server: Server;
}

async function main(): Promise<void> {
  getDatabase();

  const sessions = new Map<string, Session>();

  const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || '/', `http://localhost:${PORT}`);

    // CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, mcp-session-id');
    res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Health check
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

    // MCP endpoint
    if (url.pathname === '/mcp') {
      const sessionId = req.headers['mcp-session-id'] as string | undefined;

      if (sessionId && sessions.has(sessionId)) {
        // Reuse existing session
        const session = sessions.get(sessionId)!;
        await session.transport.handleRequest(req, res);
      } else if (req.method === 'GET' || req.method === 'DELETE') {
        // GET and DELETE require an existing session
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No valid session. Send a POST to /mcp to initialize.' }));
      } else {
        // Create new session (POST)
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
        });

        const mcpServer = createMcpServer();
        await mcpServer.connect(transport);

        transport.onclose = () => {
          const sid = transport.sessionId;
          if (sid) {
            sessions.delete(sid);
            console.error(`Session closed: ${sid}`);
          }
        };

        await transport.handleRequest(req, res);

        if (transport.sessionId) {
          sessions.set(transport.sessionId, { transport, server: mcpServer });
          console.error(`New session: ${transport.sessionId}`);
        }
      }
      return;
    }

    // REST API endpoints (used by Python ClientContextClient)
    const handled = await handleRestRoute(req, res, url.pathname);
    if (handled) return;

    // 404
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  httpServer.listen(PORT, () => {
    console.error(`✅ ${SERVER_NAME} v${SERVER_VERSION} started (HTTP)`);
    console.error(`   Health: http://localhost:${PORT}/health`);
    console.error(`   MCP:    http://localhost:${PORT}/mcp`);
    console.error(`   REST:   /parse-content, /extract, /search, /has-control, /metadata, /clear-all`);
  });

  // Graceful shutdown
  function shutdown(): void {
    console.error('Shutting down...');
    for (const [id, session] of sessions) {
      try {
        session.transport.close?.();
      } catch {
        // Ignore close errors during shutdown
      }
    }
    sessions.clear();
    httpServer.close();
    closeDatabase();
    process.exit(0);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  closeDatabase();
  process.exit(1);
});
