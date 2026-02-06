/**
 * Update Extraction – User corrections
 *
 * Allows users to replace/correct extracted context entries for a document.
 * Deletes existing entries and re-inserts corrected ones with FTS re-indexing.
 */

import {
  getDocument,
  deleteEntriesForDocument,
  insertExtractionResult,
} from '../database/db.js';
import type {
  Preference,
  Rule,
  Control,
  ExtractionSummary,
} from '../types.js';
import { DocumentNotFoundError } from '../types.js';

export function updateExtraction(
  docId: string,
  corrections: {
    preferences?: Preference[];
    rules?: Rule[];
    controls?: Control[];
  }
): ExtractionSummary {
  const doc = getDocument(docId);
  if (!doc) {
    throw new DocumentNotFoundError(docId);
  }

  // Remove existing entries for this document
  deleteEntriesForDocument(docId);

  const result = {
    preferences: corrections.preferences || [],
    rules: corrections.rules || [],
    controls: corrections.controls || [],
  };

  // Insert corrected entries (triggers handle FTS re-indexing)
  insertExtractionResult(docId, result);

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
