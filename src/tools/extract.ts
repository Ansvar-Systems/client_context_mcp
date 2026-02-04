/**
 * LLM-based Context Extraction
 *
 * Extracts structured Preferences/Rules/Controls from documents using Claude
 */

import Anthropic from '@anthropic-ai/sdk';
import { getDatabase } from '../db/client';
import { getParsedSections, clearParsedSections } from './parse';
import { EXTRACTION_PROMPT, estimateTokens, MAX_CHUNK_TOKENS } from '../extraction/prompt';
import { validateExtraction, deduplicateControls } from '../extraction/validators';
import { chunkSections, mergeExtractionResults } from '../extraction/chunking';
import {
  ExtractionSummary,
  ExtractionError,
  ExtractionFailedError,
  DocumentNotFoundError,
} from '../types';

// Initialize Anthropic client
const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

const MODEL = 'claude-sonnet-4-5-20250929';
const TEMPERATURE = 0.0; // Deterministic extraction
const MAX_TOKENS = 8000;

/**
 * Extract context from parsed document
 */
export async function extractContext(
  doc_id: string
): Promise<ExtractionSummary | ExtractionError> {
  // Verify document exists
  const db = getDatabase();
  const document = db.getDocument(doc_id);

  if (!document) {
    throw new DocumentNotFoundError(doc_id);
  }

  try {
    // Load parsed sections
    const sections = getParsedSections(doc_id);
    const fullText = sections.join('\n\n');

    // Check if document exceeds context window
    const totalTokens = estimateTokens(fullText);

    let extractedData: any;

    if (totalTokens > MAX_CHUNK_TOKENS) {
      console.log(JSON.stringify({
        message: 'Document exceeds context window, using chunked extraction',
        doc_id,
        estimated_tokens: totalTokens,
        timestamp: new Date().toISOString(),
      }));

      extractedData = await extractChunked(sections);
    } else {
      extractedData = await extractSingle(fullText);
    }

    // Check if document contains no extractable context
    if (
      (!extractedData.preferences || extractedData.preferences.length === 0) &&
      (!extractedData.rules || extractedData.rules.length === 0) &&
      (!extractedData.controls || extractedData.controls.length === 0)
    ) {
      return {
        status: 'no_context_found',
        message: "Document doesn't appear to contain policies, preferences, or controls. Expected sections about risk appetite, security policies, or existing controls.",
        suggestions: [
          'Check document format',
          'Ensure relevant sections are included',
          'Verify document contains security-related content',
        ],
      };
    }

    // Validate and normalize
    const validated = validateExtraction(extractedData);

    // Store in database
    db.insertContextEntries(doc_id, validated);

    // Clear parsed sections from cache
    clearParsedSections(doc_id);

    // Get unique scopes/categories
    const categories = Array.from(
      new Set([
        ...validated.preferences.map(p => p.scope),
        ...validated.rules.map(r => r.scope),
      ])
    );

    console.log(JSON.stringify({
      message: 'Extraction completed successfully',
      doc_id,
      preferences: validated.preferences.length,
      rules: validated.rules.length,
      controls: validated.controls.length,
      timestamp: new Date().toISOString(),
    }));

    return {
      preferences: validated.preferences.length,
      rules: validated.rules.length,
      controls: validated.controls.length,
      categories,
    };
  } catch (error) {
    console.error(JSON.stringify({
      message: 'Extraction failed',
      doc_id,
      error: (error as Error).message,
      timestamp: new Date().toISOString(),
    }));

    if (error instanceof DocumentNotFoundError) {
      throw error;
    }

    throw new ExtractionFailedError(`Extraction failed: ${(error as Error).message}`);
  }
}

/**
 * Extract from a single document (fits in context window)
 */
async function extractSingle(documentText: string): Promise<any> {
  const prompt = EXTRACTION_PROMPT.replace('{{DOCUMENT_CONTENT}}', documentText);

  try {
    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      temperature: TEMPERATURE,
      messages: [
        {
          role: 'user',
          content: prompt,
        },
      ],
    });

    // Extract text from response
    const contentBlock = response.content[0];
    if (contentBlock.type !== 'text') {
      throw new Error('Unexpected response format from LLM');
    }

    const text = contentBlock.text;

    // Parse JSON from response
    // LLM might wrap JSON in markdown code blocks
    const jsonMatch = text.match(/```(?:json)?\s*(\{[\s\S]*\})\s*```/) || [null, text];
    const jsonStr = jsonMatch[1] || text;

    return JSON.parse(jsonStr);
  } catch (error) {
    if (error instanceof Anthropic.APIError) {
      throw new ExtractionFailedError(
        `Anthropic API error: ${error.message} (status: ${error.status})`
      );
    }

    throw new ExtractionFailedError(`LLM extraction failed: ${(error as Error).message}`);
  }
}

/**
 * Extract from large document using chunking
 */
async function extractChunked(sections: string[]): Promise<any> {
  const chunks = chunkSections(sections);

  console.log(JSON.stringify({
    message: 'Extracting from chunks',
    total_chunks: chunks.length,
    timestamp: new Date().toISOString(),
  }));

  const results: any[] = [];

  for (let i = 0; i < chunks.length; i++) {
    console.log(JSON.stringify({
      message: `Extracting chunk ${i + 1}/${chunks.length}`,
      timestamp: new Date().toISOString(),
    }));

    const chunkResult = await extractSingle(chunks[i]);
    results.push(chunkResult);
  }

  // Merge results
  const merged = mergeExtractionResults(results);

  // Deduplicate controls
  if (merged.controls && merged.controls.length > 0) {
    merged.controls = deduplicateControls(merged.controls);
  }

  return merged;
}
