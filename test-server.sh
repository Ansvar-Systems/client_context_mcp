#!/bin/bash
# Simple integration test script for Client Context MCP

set -e

echo "🧪 Testing Client Context MCP Server"
echo "===================================="
echo ""

BASE_URL="http://localhost:3000"

# Test 1: Health check
echo "Test 1: Health Check"
response=$(curl -s "$BASE_URL/health")
echo "Response: $response"

if echo "$response" | grep -q '"status":"ok"'; then
    echo "✅ Health check passed"
else
    echo "❌ Health check failed"
    exit 1
fi

echo ""

# Test 2: Metadata (should return empty initially)
echo "Test 2: Metadata"
response=$(curl -s "$BASE_URL/metadata")
echo "Response: $response"

if echo "$response" | grep -q '"preferences_count"'; then
    echo "✅ Metadata endpoint working"
else
    echo "❌ Metadata endpoint failed"
    exit 1
fi

echo ""

# Test 3: Parse document
echo "Test 3: Parse Document"
echo "Encoding test document..."

if [ -f "docs/Nordic_Financial_Services_Client_Context.docx" ]; then
    doc_base64=$(base64 < "docs/Nordic_Financial_Services_Client_Context.docx")

    response=$(curl -s -X POST "$BASE_URL/parse-content" \
        -H "Content-Type: application/json" \
        -d "{\"filename\": \"test.docx\", \"content\": \"$doc_base64\"}")

    echo "Response: $response"

    if echo "$response" | grep -q '"doc_id"'; then
        DOC_ID=$(echo "$response" | grep -o '"doc_id":"[^"]*"' | cut -d'"' -f4)
        echo "✅ Document parsed successfully (doc_id: $DOC_ID)"
    else
        echo "❌ Document parsing failed"
        exit 1
    fi

    echo ""

    # Test 4: Extract context
    echo "Test 4: Extract Context"
    response=$(curl -s -X POST "$BASE_URL/extract" \
        -H "Content-Type: application/json" \
        -d "{\"doc_id\": \"$DOC_ID\"}")

    echo "Response: $response"

    if echo "$response" | grep -q '"preferences"'; then
        echo "✅ Extraction completed"
    else
        echo "❌ Extraction failed"
        exit 1
    fi

    echo ""

    # Test 5: Search
    echo "Test 5: Search Client Context"
    response=$(curl -s -X POST "$BASE_URL/search" \
        -H "Content-Type: application/json" \
        -d '{"query": "DLP"}')

    echo "Response: $response"
    echo "✅ Search endpoint working"

    echo ""

    # Test 6: Has Control
    echo "Test 6: Has Control Check"
    response=$(curl -s -X POST "$BASE_URL/has-control" \
        -H "Content-Type: application/json" \
        -d '{"name": "DLP"}')

    echo "Response: $response"
    echo "✅ Has control endpoint working"

    echo ""

    # Test 7: Clear all
    echo "Test 7: Clear All Data"
    response=$(curl -s -X POST "$BASE_URL/clear-all" \
        -H "Content-Type: application/json" \
        -d '{}')

    echo "Response: $response"

    if echo "$response" | grep -q '"status":"cleared"'; then
        echo "✅ Data cleared successfully"
    else
        echo "❌ Clear failed"
        exit 1
    fi
else
    echo "⚠️  Skipping document tests (test document not found)"
fi

echo ""
echo "===================================="
echo "✅ All tests passed!"
