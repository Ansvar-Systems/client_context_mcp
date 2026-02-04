/**
 * Client Context MCP Server
 *
 * Express server providing REST API for client context management
 */

import express, { Request, Response, NextFunction } from 'express';
import { getDatabase, closeDatabase } from './db/client';
import { parseContent } from './tools/parse';
import { extractContext } from './tools/extract';
import { updateExtraction } from './tools/update';
import { searchClientContext, hasControl } from './tools/search';
import { getMetadata } from './tools/metadata';
import {
  ParseContentRequest,
  ExtractContextRequest,
  UpdateExtractionRequest,
  SearchRequest,
  HasControlRequest,
  ClientContextError,
} from './types';

const app = express();
const PORT = process.env.PORT || 3000;

// ============================================
// Middleware
// ============================================

app.use(express.json({ limit: '50mb' })); // Allow large document uploads

// Request logging
app.use((req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    console.log(JSON.stringify({
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms: duration,
      timestamp: new Date().toISOString(),
    }));
  });
  next();
});

// Error handling middleware
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  console.error(JSON.stringify({
    error: err.message,
    stack: err.stack,
    path: req.path,
    timestamp: new Date().toISOString(),
  }));

  if (err instanceof ClientContextError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }

  res.status(500).json({
    error: 'Internal server error',
    code: 'INTERNAL_ERROR',
  });
});

// ============================================
// Health Check
// ============================================

app.get('/health', (req: Request, res: Response) => {
  const db = getDatabase();
  const isHealthy = db.healthCheck();

  if (!isHealthy) {
    return res.status(503).json({
      status: 'unhealthy',
      server: 'client-context-mcp',
      error: 'Database connection failed',
    });
  }

  res.json({
    status: 'ok',
    server: 'client-context-mcp',
  });
});

// ============================================
// Document Lifecycle Endpoints
// ============================================

/**
 * POST /parse-content
 * Parse client context document (DOCX/PDF/JSON)
 */
app.post('/parse-content', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { filename, content } = req.body as ParseContentRequest;

    if (!filename || !content) {
      return res.status(400).json({
        error: 'Missing required fields: filename, content',
        code: 'INVALID_REQUEST',
      });
    }

    const result = await parseContent(filename, content);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /extract
 * Extract structured context (Preferences/Rules/Controls) from parsed document
 */
app.post('/extract', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { doc_id } = req.body as ExtractContextRequest;

    if (!doc_id) {
      return res.status(400).json({
        error: 'Missing required field: doc_id',
        code: 'INVALID_REQUEST',
      });
    }

    const result = await extractContext(doc_id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /update-extraction
 * Apply user corrections to extracted context
 */
app.post('/update-extraction', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { doc_id, corrections } = req.body as UpdateExtractionRequest;

    if (!doc_id || !corrections) {
      return res.status(400).json({
        error: 'Missing required fields: doc_id, corrections',
        code: 'INVALID_REQUEST',
      });
    }

    const result = await updateExtraction(doc_id, corrections);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ============================================
// Query Endpoints
// ============================================

/**
 * POST /search
 * Natural language search across client context
 */
app.post('/search', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { query, category } = req.body as SearchRequest;

    if (!query) {
      return res.status(400).json({
        error: 'Missing required field: query',
        code: 'INVALID_REQUEST',
      });
    }

    const results = await searchClientContext(query, category);
    res.json(results);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /has-control
 * Check if a specific control exists
 */
app.post('/has-control', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name } = req.body as HasControlRequest;

    if (!name) {
      return res.status(400).json({
        error: 'Missing required field: name',
        code: 'INVALID_REQUEST',
      });
    }

    const result = await hasControl(name);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /metadata
 * Get metadata about available client context
 */
app.get('/metadata', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const metadata = await getMetadata();
    res.json(metadata);
  } catch (err) {
    next(err);
  }
});

// ============================================
// Cleanup Endpoints
// ============================================

/**
 * POST /clear-all
 * Clear all client context data
 */
app.post('/clear-all', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDatabase();
    const result = db.clearAllEntries();

    res.json({
      status: 'cleared',
      preferences_deleted: result.preferences,
      rules_deleted: result.rules,
      controls_deleted: result.controls,
    });
  } catch (err) {
    next(err);
  }
});

// ============================================
// Server Lifecycle
// ============================================

const server = app.listen(PORT, () => {
  console.log(JSON.stringify({
    message: 'Client Context MCP server started',
    port: PORT,
    timestamp: new Date().toISOString(),
  }));
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log(JSON.stringify({
    message: 'SIGTERM received, shutting down gracefully',
    timestamp: new Date().toISOString(),
  }));

  server.close(() => {
    closeDatabase();
    console.log(JSON.stringify({
      message: 'Server closed',
      timestamp: new Date().toISOString(),
    }));
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log(JSON.stringify({
    message: 'SIGINT received, shutting down gracefully',
    timestamp: new Date().toISOString(),
  }));

  server.close(() => {
    closeDatabase();
    console.log(JSON.stringify({
      message: 'Server closed',
      timestamp: new Date().toISOString(),
    }));
    process.exit(0);
  });
});

export default app;
