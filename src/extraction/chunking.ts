/**
 * Document Chunking for Large Documents
 *
 * Splits documents that exceed the token limit into overlapping chunks,
 * preserving paragraph boundaries. Used by the extraction pipeline
 * to process documents that are too large for a single LLM call.
 */

import { estimateTokens, TARGET_CHUNK_SIZE, MAX_CHUNK_TOKENS } from './prompt.js';
import type { ExtractionResult, Control } from '../types.js';

const OVERLAP_TOKENS = 200; // Overlap between chunks to avoid cutting mid-context

/**
 * Determine whether a document needs chunking based on estimated token count.
 */
export function needsChunking(text: string): boolean {
  return estimateTokens(text) > MAX_CHUNK_TOKENS;
}

/**
 * Split text into chunks respecting paragraph boundaries.
 * Each chunk targets TARGET_CHUNK_SIZE tokens with OVERLAP_TOKENS overlap.
 */
export function chunkDocument(text: string): string[] {
  const paragraphs = text.split(/\n\s*\n/);
  const chunks: string[] = [];
  let currentChunk: string[] = [];
  let currentTokens = 0;

  for (const para of paragraphs) {
    const paraTokens = estimateTokens(para);

    // If a single paragraph exceeds the target, add it as its own chunk
    if (paraTokens > TARGET_CHUNK_SIZE) {
      if (currentChunk.length > 0) {
        chunks.push(currentChunk.join('\n\n'));
        currentChunk = [];
        currentTokens = 0;
      }
      chunks.push(para);
      continue;
    }

    if (currentTokens + paraTokens > TARGET_CHUNK_SIZE && currentChunk.length > 0) {
      chunks.push(currentChunk.join('\n\n'));

      // Keep last few paragraphs for overlap
      const overlap: string[] = [];
      let overlapTokens = 0;
      for (let i = currentChunk.length - 1; i >= 0; i--) {
        const t = estimateTokens(currentChunk[i]);
        if (overlapTokens + t > OVERLAP_TOKENS) break;
        overlap.unshift(currentChunk[i]);
        overlapTokens += t;
      }

      currentChunk = [...overlap, para];
      currentTokens = overlapTokens + paraTokens;
    } else {
      currentChunk.push(para);
      currentTokens += paraTokens;
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk.join('\n\n'));
  }

  return chunks;
}

/**
 * Merge multiple extraction results from chunked processing.
 * Deduplicates controls by control_name (case-insensitive),
 * keeping the entry with the highest confidence.
 */
export function mergeExtractionResults(results: ExtractionResult[]): ExtractionResult {
  const merged: ExtractionResult = {
    preferences: [],
    rules: [],
    controls: [],
  };

  for (const result of results) {
    merged.preferences.push(...result.preferences);
    merged.rules.push(...result.rules);
    merged.controls.push(...result.controls);
  }

  // Deduplicate controls by control_name
  merged.controls = deduplicateControls(merged.controls);

  return merged;
}

const CONFIDENCE_RANK: Record<string, number> = { high: 3, medium: 2, low: 1 };

function deduplicateControls(controls: Control[]): Control[] {
  const seen = new Map<string, Control>();

  for (const ctrl of controls) {
    const key = ctrl.control_name.toLowerCase();
    const existing = seen.get(key);

    if (!existing) {
      seen.set(key, ctrl);
    } else {
      // Keep the one with higher confidence
      const existingRank = CONFIDENCE_RANK[existing.confidence] || 0;
      const newRank = CONFIDENCE_RANK[ctrl.confidence] || 0;
      if (newRank > existingRank) {
        // Merge aliases from both
        const allAliases = [...new Set([...existing.aliases, ...ctrl.aliases])];
        seen.set(key, { ...ctrl, aliases: allAliases });
      } else {
        // Merge aliases into existing
        existing.aliases = [...new Set([...existing.aliases, ...ctrl.aliases])];
      }
    }
  }

  return [...seen.values()];
}
