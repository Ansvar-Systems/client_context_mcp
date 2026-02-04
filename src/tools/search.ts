/**
 * Search and Query Functions
 *
 * Natural language search and control existence checks
 */

import { getDatabase } from '../db/client';
import { SearchResult, HasControlResult, Category } from '../types';

/**
 * Natural language search across client context
 *
 * @param query - Search query
 * @param category - Optional category filter
 * @returns Array of matching results with relevance scores
 */
export async function searchClientContext(
  query: string,
  category?: Category
): Promise<SearchResult[]> {
  const db = getDatabase();

  try {
    const results = db.search(query, category);
    return results;
  } catch (error) {
    console.error(JSON.stringify({
      message: 'Search failed',
      query,
      category,
      error: (error as Error).message,
      timestamp: new Date().toISOString(),
    }));

    // Return empty array on error (non-fatal)
    return [];
  }
}

/**
 * Check if a specific control exists
 *
 * @param name - Control name to check
 * @returns Control existence result with details or suggestions
 */
export async function hasControl(name: string): Promise<HasControlResult> {
  const db = getDatabase();

  try {
    const result = db.hasControl(name);

    if (result.exists && result.control) {
      return {
        exists: true,
        control_name: result.control.control_name,
        status: result.control.status,
        coverage: result.control.coverage,
        description: result.control.description,
      };
    }

    return {
      exists: false,
      searched_for: name,
      similar_controls: result.similar || [],
    };
  } catch (error) {
    console.error(JSON.stringify({
      message: 'Has control check failed',
      name,
      error: (error as Error).message,
      timestamp: new Date().toISOString(),
    }));

    // Return not found on error
    return {
      exists: false,
      searched_for: name,
      similar_controls: [],
    };
  }
}
