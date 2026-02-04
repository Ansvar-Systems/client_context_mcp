/**
 * Extraction Validators
 *
 * Schema validation and normalization for extracted context
 */

import {
  ExtractionResult,
  Preference,
  Rule,
  Control,
  ConfidenceLevel,
  ControlStatus,
} from '../types';

/**
 * Validate and normalize extraction result
 */
export function validateExtraction(extracted: any): ExtractionResult {
  if (!extracted || typeof extracted !== 'object') {
    throw new Error('Invalid extraction result: must be an object');
  }

  const preferences = validatePreferences(extracted.preferences || []);
  const rules = validateRules(extracted.rules || []);
  const controls = validateControls(extracted.controls || []);

  return { preferences, rules, controls };
}

/**
 * Validate preferences array
 */
function validatePreferences(preferences: any[]): Preference[] {
  if (!Array.isArray(preferences)) {
    throw new Error('Preferences must be an array');
  }

  return preferences.map((pref, index) => {
    if (!pref.statement || typeof pref.statement !== 'string') {
      throw new Error(`Preference ${index}: missing or invalid statement`);
    }

    if (!pref.scope || typeof pref.scope !== 'string') {
      throw new Error(`Preference ${index}: missing or invalid scope`);
    }

    return {
      statement: pref.statement,
      scope: pref.scope,
      primary_choice: pref.primary_choice || undefined,
      acceptable_alternatives: Array.isArray(pref.acceptable_alternatives)
        ? pref.acceptable_alternatives
        : undefined,
      binding: 'soft' as const,
      source: pref.source || undefined,
      confidence: normalizeConfidence(pref.confidence),
      conflicts_with: pref.conflicts_with || undefined,
    };
  });
}

/**
 * Validate rules array
 */
function validateRules(rules: any[]): Rule[] {
  if (!Array.isArray(rules)) {
    throw new Error('Rules must be an array');
  }

  return rules.map((rule, index) => {
    if (!rule.statement || typeof rule.statement !== 'string') {
      throw new Error(`Rule ${index}: missing or invalid statement`);
    }

    if (!rule.scope || typeof rule.scope !== 'string') {
      throw new Error(`Rule ${index}: missing or invalid scope`);
    }

    return {
      statement: rule.statement,
      scope: rule.scope,
      binding: normalizeBinding(rule.binding),
      source: rule.source || undefined,
      confidence: normalizeConfidence(rule.confidence),
      conflicts_with: rule.conflicts_with || undefined,
    };
  });
}

/**
 * Validate controls array
 */
function validateControls(controls: any[]): Control[] {
  if (!Array.isArray(controls)) {
    throw new Error('Controls must be an array');
  }

  return controls.map((control, index) => {
    if (!control.control_name || typeof control.control_name !== 'string') {
      throw new Error(`Control ${index}: missing or invalid control_name`);
    }

    if (!control.description || typeof control.description !== 'string') {
      throw new Error(`Control ${index}: missing or invalid description`);
    }

    return {
      control_name: control.control_name,
      control_type: normalizeControlType(control.control_type),
      coverage: control.coverage || 'unknown',
      status: normalizeControlStatus(control.status),
      description: control.description,
      aliases: normalizeAliases(control.control_name, control.aliases),
      confidence: normalizeConfidence(control.confidence),
    };
  });
}

/**
 * Normalize confidence level
 */
function normalizeConfidence(confidence: any): ConfidenceLevel {
  const validLevels: ConfidenceLevel[] = ['high', 'medium', 'low'];

  if (validLevels.includes(confidence)) {
    return confidence;
  }

  // Default to medium
  return 'medium';
}

/**
 * Normalize binding type for rules
 */
function normalizeBinding(binding: any): 'mandatory' | 'recommended' {
  if (binding === 'recommended') {
    return 'recommended';
  }

  // Default to mandatory (conservative)
  return 'mandatory';
}

/**
 * Normalize control type
 */
function normalizeControlType(type: any): 'technical' | 'procedural' | 'physical' {
  const validTypes = ['technical', 'procedural', 'physical'];

  if (validTypes.includes(type)) {
    return type;
  }

  // Default to technical
  return 'technical';
}

/**
 * Normalize control status
 */
function normalizeControlStatus(status: any): ControlStatus {
  const validStatuses: ControlStatus[] = ['operational', 'partial', 'planned'];

  if (validStatuses.includes(status)) {
    return status;
  }

  // Default to partial (conservative)
  return 'partial';
}

/**
 * Normalize aliases array
 */
function normalizeAliases(controlName: string, aliases: any): string[] {
  if (!aliases || !Array.isArray(aliases)) {
    return [controlName];
  }

  // Ensure control name is included
  const aliasSet = new Set([controlName, ...aliases]);
  return Array.from(aliasSet);
}

/**
 * Deduplicate controls by name and aliases
 */
export function deduplicateControls(controls: Control[]): Control[] {
  const seen = new Map<string, Control>();

  for (const control of controls) {
    const key = control.control_name.toLowerCase();

    // Check if we've seen this control or any of its aliases
    let isDuplicate = false;

    for (const [existingKey, existingControl] of seen.entries()) {
      // Check if control name matches any existing alias
      const matchesExisting = existingControl.aliases.some(
        alias => alias.toLowerCase() === control.control_name.toLowerCase()
      );

      // Check if any alias matches existing control name
      const matchesNew = control.aliases.some(
        alias => alias.toLowerCase() === existingControl.control_name.toLowerCase()
      );

      if (matchesExisting || matchesNew) {
        isDuplicate = true;
        break;
      }
    }

    if (!isDuplicate) {
      seen.set(key, control);
    }
  }

  return Array.from(seen.values());
}
