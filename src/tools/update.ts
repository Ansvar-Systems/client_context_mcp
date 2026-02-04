/**
 * Update Extraction Functions
 *
 * Handles user corrections to extracted context
 */

import { getDatabase } from '../db/client';
import { validateExtraction } from '../extraction/validators';
import {
  ExtractionResult,
  ExtractionSummary,
  DocumentNotFoundError,
  ExtractionFailedError,
} from '../types';

/**
 * Update extraction with user corrections
 *
 * @param doc_id - Document ID
 * @param corrections - Corrected extraction data
 * @returns Updated extraction summary
 */
export async function updateExtraction(
  doc_id: string,
  corrections: Partial<ExtractionResult>
): Promise<ExtractionSummary> {
  const db = getDatabase();

  // Verify document exists
  const document = db.getDocument(doc_id);
  if (!document) {
    throw new DocumentNotFoundError(doc_id);
  }

  try {
    // Get existing context entries
    const existingEntries = db.getContextEntries(doc_id);

    // Build updated extraction result
    const updated: ExtractionResult = {
      preferences: corrections.preferences || [],
      rules: corrections.rules || [],
      controls: corrections.controls || [],
    };

    // If no corrections provided for a category, keep existing
    if (!corrections.preferences) {
      const existingPreferences = existingEntries
        .filter(e => e.category === 'preference')
        .map(e => {
          const metadata = JSON.parse(e.metadata);
          return {
            statement: e.statement,
            scope: e.scope!,
            primary_choice: metadata.primary_choice,
            acceptable_alternatives: metadata.acceptable_alternatives,
            binding: 'soft' as const,
            source: e.source,
            confidence: e.confidence,
            conflicts_with: e.conflicts_with,
          };
        });
      updated.preferences = existingPreferences;
    }

    if (!corrections.rules) {
      const existingRules = existingEntries
        .filter(e => e.category === 'rule')
        .map(e => {
          const metadata = JSON.parse(e.metadata);
          return {
            statement: e.statement,
            scope: e.scope!,
            binding: metadata.binding,
            source: e.source,
            confidence: e.confidence,
            conflicts_with: e.conflicts_with,
          };
        });
      updated.rules = existingRules;
    }

    if (!corrections.controls) {
      const existingControls = existingEntries
        .filter(e => e.category === 'control')
        .map(e => {
          const metadata = JSON.parse(e.metadata);
          return {
            control_name: metadata.control_name,
            control_type: metadata.control_type,
            coverage: metadata.coverage,
            status: metadata.status,
            description: e.statement,
            aliases: metadata.aliases,
            confidence: e.confidence,
          };
        });
      updated.controls = existingControls;
    }

    // Validate updated extraction
    const validated = validateExtraction(updated);

    // Update database
    db.updateContextEntries(doc_id, validated);

    // Get unique scopes/categories
    const categories = Array.from(
      new Set([
        ...validated.preferences.map(p => p.scope),
        ...validated.rules.map(r => r.scope),
      ])
    );

    console.log(JSON.stringify({
      message: 'Extraction updated successfully',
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
      message: 'Update extraction failed',
      doc_id,
      error: (error as Error).message,
      timestamp: new Date().toISOString(),
    }));

    throw new ExtractionFailedError(`Update failed: ${(error as Error).message}`);
  }
}
