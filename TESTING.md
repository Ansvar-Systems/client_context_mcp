# Testing Guide

## Quick Start Testing

### 1. Set up environment

```bash
# Copy example env file
cp .env.example .env

# Edit .env and add your Anthropic API key
# ANTHROPIC_API_KEY=sk-ant-...
```

### 2. Start the server

```bash
# Development mode (with auto-reload)
npm run dev

# Or production mode
npm run build
npm start
```

### 3. Test the server

In another terminal:

```bash
# Run integration tests
./test-server.sh
```

## Manual Testing

### Health Check

```bash
curl http://localhost:3000/health
```

Expected:
```json
{
  "status": "ok",
  "server": "client-context-mcp"
}
```

### Parse Document

```bash
# Encode document
DOC_BASE64=$(base64 < docs/Nordic_Financial_Services_Client_Context.docx)

# Parse
curl -X POST http://localhost:3000/parse-content \
  -H "Content-Type: application/json" \
  -d "{\"filename\": \"test.docx\", \"content\": \"$DOC_BASE64\"}"
```

Expected:
```json
{
  "doc_id": "ctx_...",
  "filename": "test.docx",
  "sections_parsed": 5
}
```

### Extract Context

```bash
# Use doc_id from previous response
curl -X POST http://localhost:3000/extract \
  -H "Content-Type: application/json" \
  -d '{"doc_id": "ctx_..."}'
```

Expected:
```json
{
  "preferences": 6,
  "rules": 8,
  "controls": 8,
  "categories": ["cloud_provider", "risk_appetite", ...]
}
```

### Search

```bash
curl -X POST http://localhost:3000/search \
  -H "Content-Type: application/json" \
  -d '{"query": "Do we have DLP deployed?"}'
```

### Check Control

```bash
curl -X POST http://localhost:3000/has-control \
  -H "Content-Type: application/json" \
  -d '{"name": "DLP"}'
```

### Get Metadata

```bash
curl http://localhost:3000/metadata
```

### Clear All Data

```bash
curl -X POST http://localhost:3000/clear-all \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Docker Testing

### Build and run

```bash
# Build image
docker build -t client-context-mcp .

# Run with tmpfs
docker run -p 3000:3000 \
  -e ANTHROPIC_API_KEY=sk-ant-... \
  --tmpfs /app/data:size=512M,mode=1777 \
  client-context-mcp
```

### Test in container

```bash
# Health check
docker exec <container-id> wget -qO- http://localhost:3000/health

# View logs
docker logs <container-id>

# Restart (clears tmpfs)
docker restart <container-id>
```

## Expected Test Results

Using the `Nordic_Financial_Services_Client_Context.docx` test document, you should see:

- **Preferences**: ~6-7 items
  - Cloud provider preferences (AWS/Azure)
  - Risk appetite statements
  - Technology preferences

- **Rules**: ~7-10 items
  - EU cloud requirement
  - Infrastructure as Code requirement
  - JIT access requirement
  - Vendor management rules
  - Regulatory compliance

- **Controls**: ~8 items
  - DLP (operational)
  - EDR (operational)
  - WAF (partial)
  - SIEM (planned)
  - MFA (operational)
  - Network Segmentation (operational)
  - Security Awareness Training (operational)
  - PAM (partial)

## Troubleshooting

### Server won't start

- Check `ANTHROPIC_API_KEY` is set in `.env`
- Check port 3000 is not in use: `lsof -i :3000`
- Check database permissions: `ls -la data/`

### Extraction fails

- Verify API key is valid
- Check logs for errors
- Test with smaller document first

### Search returns empty

- Ensure extraction completed successfully
- Check database: `sqlite3 data/context.db "SELECT COUNT(*) FROM context_entries;"`
- Verify FTS index: `SELECT * FROM context_fts LIMIT 5;`

### Database locked

- Only one process can write at a time
- Stop all dev servers before testing
- Delete `data/*.db-wal` files if needed
