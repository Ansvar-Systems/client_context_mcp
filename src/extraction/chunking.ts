/**
 * Document Chunking for Large Documents
 *
 * Handles documents that exceed the LLM context window
 */

import { estimateTokens, TARGET_CHUNK_SIZE } from './prompt';

/**
 * Split sections into chunks of target size
 *
 * @param sections - Array of document sections
 * @param targetTokens - Target chunk size in tokens
 * @returns Array of text chunks
 */
export function chunkSections(sections: string[], targetTokens: number = TARGET_CHUNK_SIZE): string[] {
  const chunks: string[] = [];
  let currentChunk: string[] = [];
  let currentTokens = 0;

  for (const section of sections) {
    const sectionTokens = estimateTokens(section);

    // If single section exceeds target, split it
    if (sectionTokens > targetTokens) {
      // Flush current chunk
      if (currentChunk.length > 0) {
        chunks.push(currentChunk.join('\n\n'));
        currentChunk = [];
        currentTokens = 0;
      }

      // Split large section by paragraphs
      const paragraphs = section.split(/\n\s*\n/);
      let tempChunk: string[] = [];
      let tempTokens = 0;

      for (const para of paragraphs) {
        const paraTokens = estimateTokens(para);

        if (tempTokens + paraTokens > targetTokens && tempChunk.length > 0) {
          chunks.push(tempChunk.join('\n\n'));
          tempChunk = [para];
          tempTokens = paraTokens;
        } else {
          tempChunk.push(para);
          tempTokens += paraTokens;
        }
      }

      if (tempChunk.length > 0) {
        chunks.push(tempChunk.join('\n\n'));
      }

      continue;
    }

    // Check if adding this section would exceed target
    if (currentTokens + sectionTokens > targetTokens && currentChunk.length > 0) {
      // Flush current chunk
      chunks.push(currentChunk.join('\n\n'));
      currentChunk = [section];
      currentTokens = sectionTokens;
    } else {
      currentChunk.push(section);
      currentTokens += sectionTokens;
    }
  }

  // Flush final chunk
  if (currentChunk.length > 0) {
    chunks.push(currentChunk.join('\n\n'));
  }

  return chunks;
}

/**
 * Merge extraction results from multiple chunks
 */
export function mergeExtractionResults(results: any[]): any {
  const merged = {
    preferences: [] as any[],
    rules: [] as any[],
    controls: [] as any[],
  };

  for (const result of results) {
    if (result.preferences) {
      merged.preferences.push(...result.preferences);
    }
    if (result.rules) {
      merged.rules.push(...result.rules);
    }
    if (result.controls) {
      merged.controls.push(...result.controls);
    }
  }

  return merged;
}
