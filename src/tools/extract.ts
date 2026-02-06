/**
 * Extraction Pipeline – LLM-powered context extraction
 *
 * Uses the Anthropic API to extract Preferences, Rules, and Controls
 * from parsed document text. Handles chunking for large documents
 * and stores results in the database.
 */

import Anthropic from '@anthropic-ai/sdk';
import { EXTRACTION_PROMPT } from '../extraction/prompt.js';
import { validateExtractionResult } from '../extraction/validators.js';
import { needsChunking, chunkDocument, mergeExtractionResults } from '../extraction/chunking.js';
import { getDocument, insertExtractionResult, deleteEntriesForDocument } from '../database/db.js';
import { getParsedText, clearParsedText } from './parse.js';
import type { ExtractionResult, ExtractionSummary } from '../types.js';
import { DocumentNotFoundError, ExtractionFailedError } from '../types.js';

const MODEL = process.env.EXTRACTION_MODEL || 'claude-sonnet-4-20250514';

let anthropicClient: Anthropic | null = null;

function getClient(): Anthropic {
  if (!anthropicClient) {
    anthropicClient = new Anthropic();
    // Uses ANTHROPIC_API_KEY env var by default
  }
  return anthropicClient;
}

export async function extractContext(docId: string): Promise<ExtractionSummary> {
  // Verify document exists
  const doc = getDocument(docId);
  if (!doc) {
    throw new DocumentNotFoundError(docId);
  }

  // Get parsed text
  const text = getParsedText(docId);
  if (!text) {
    throw new ExtractionFailedError(
      `No parsed text found for document ${docId}. Did you call parse_document first?`
    );
  }

  let result: ExtractionResult;

  if (needsChunking(text)) {
    // Process in chunks
    const chunks = chunkDocument(text);
    console.error(`Document requires chunking: ${chunks.length} chunks`);

    const chunkResults: ExtractionResult[] = [];
    for (let i = 0; i < chunks.length; i++) {
      console.error(`Extracting chunk ${i + 1}/${chunks.length}...`);
      const chunkResult = await extractFromText(chunks[i]);
      chunkResults.push(chunkResult);
    }

    result = mergeExtractionResults(chunkResults);
  } else {
    result = await extractFromText(text);
  }

  // Clear any previous extraction for this document
  deleteEntriesForDocument(docId);

  // Store results in database (triggers handle FTS5 indexing)
  insertExtractionResult(docId, result);

  // Free parsed text from memory
  clearParsedText(docId);

  // Collect unique scopes as categories
  const categories = new Set<string>();
  for (const p of result.preferences) if (p.scope) categories.add(p.scope);
  for (const r of result.rules) if (r.scope) categories.add(r.scope);
  for (const c of result.controls) if (c.coverage) categories.add(c.coverage);

  return {
    preferences: result.preferences.length,
    rules: result.rules.length,
    controls: result.controls.length,
    categories: [...categories],
  };
}

async function extractFromText(text: string): Promise<ExtractionResult> {
  const prompt = EXTRACTION_PROMPT.replace('{{DOCUMENT_CONTENT}}', text);

  try {
    const client = getClient();
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 4096,
      messages: [
        {
          role: 'user',
          content: prompt,
        },
      ],
    });

    // Extract text content from response
    const textBlock = response.content.find((block) => block.type === 'text');
    if (!textBlock || textBlock.type !== 'text') {
      throw new ExtractionFailedError('No text response from extraction model');
    }

    // Parse JSON from response (handle markdown code blocks)
    const jsonStr = extractJson(textBlock.text);
    const raw = JSON.parse(jsonStr);

    return validateExtractionResult(raw);
  } catch (err) {
    if (err instanceof ExtractionFailedError) throw err;
    throw new ExtractionFailedError(`Extraction failed: ${(err as Error).message}`);
  }
}

/**
 * Extract JSON from a response that may include markdown code fences.
 */
function extractJson(text: string): string {
  // Try to find JSON in code blocks first
  const codeBlockMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (codeBlockMatch) {
    return codeBlockMatch[1].trim();
  }

  // Try to find raw JSON object
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    return jsonMatch[0];
  }

  throw new ExtractionFailedError('Could not find JSON in extraction response');
}
