/**
 * Query Interface – FTS5 search and control lookup
 *
 * Thin wrappers around database operations that add input validation
 * and format results for MCP tool responses.
 */

import {
  searchContext as dbSearch,
  hasControl as dbHasControl,
} from '../database/db.js';
import type { Category, SearchResult, HasControlResult } from '../types.js';

export function searchContext(
  query: string,
  category?: string,
  limit?: number
): SearchResult[] {
  if (!query || !query.trim()) {
    return [];
  }

  const validCategory = validateCategory(category);
  return dbSearch(query.trim(), validCategory, limit);
}

export function hasControl(name: string): HasControlResult {
  if (!name || !name.trim()) {
    return {
      exists: false,
      searched_for: name || '',
      similar_controls: [],
    };
  }

  return dbHasControl(name.trim());
}

function validateCategory(category?: string): Category | undefined {
  if (!category) return undefined;
  const valid: Category[] = ['preference', 'rule', 'control'];
  return valid.includes(category as Category) ? (category as Category) : undefined;
}
