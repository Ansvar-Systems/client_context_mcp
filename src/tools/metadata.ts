/**
 * Context Metadata – Discovery endpoint
 *
 * Returns summary information about what context is currently loaded,
 * including counts of preferences/rules/controls and available categories.
 */

import { getContextMetadata as dbGetMetadata } from '../database/db.js';
import type { ContextMetadata } from '../types.js';

export function getContextMetadata(): ContextMetadata {
  return dbGetMetadata();
}
