/**
 * Clear All Data – Ephemeral data cleanup
 *
 * Deletes all documents, context entries, and FTS index data.
 * Runs VACUUM to reclaim disk space.
 */

import { clearAllData as dbClearAll } from '../database/db.js';
import { clearAllParsedTexts } from './parse.js';
import type { ClearAllResponse } from '../types.js';

export function clearAllData(): ClearAllResponse {
  clearAllParsedTexts();
  return dbClearAll();
}
