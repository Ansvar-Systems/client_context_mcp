/**
 * Metadata Discovery Functions
 *
 * Provides summary information about available client context
 */

import { getDatabase } from '../db/client';
import { ContextMetadata } from '../types';

/**
 * Get metadata about available client context
 *
 * @returns Metadata summary with counts and categories
 */
export async function getMetadata(): Promise<ContextMetadata> {
  const db = getDatabase();

  try {
    const metadata = db.getMetadata();
    return metadata;
  } catch (error) {
    console.error(JSON.stringify({
      message: 'Get metadata failed',
      error: (error as Error).message,
      timestamp: new Date().toISOString(),
    }));

    // Return empty metadata on error
    return {
      preferences_count: 0,
      rules_count: 0,
      controls: [],
      categories: [],
    };
  }
}
