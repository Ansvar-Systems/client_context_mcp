/**
 * Extraction Result Validators
 *
 * Lightweight structural validation for LLM-extracted JSON.
 * Ensures required fields are present and have correct types/enum values.
 */

import type {
  ExtractionResult,
  Preference,
  Rule,
  Control,
  ConfidenceLevel,
  ControlType,
  ControlStatus,
} from '../types.js';

const CONFIDENCE_LEVELS: ConfidenceLevel[] = ['high', 'medium', 'low'];
const CONTROL_TYPES: ControlType[] = ['technical', 'procedural', 'physical'];
const CONTROL_STATUSES: ControlStatus[] = ['operational', 'partial', 'planned'];

export function validateExtractionResult(raw: unknown): ExtractionResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Extraction result must be an object');
  }

  const obj = raw as Record<string, unknown>;

  return {
    preferences: validateArray(obj.preferences, validatePreference, 'preference'),
    rules: validateArray(obj.rules, validateRule, 'rule'),
    controls: validateArray(obj.controls, validateControl, 'control'),
  };
}

function validateArray<T>(
  arr: unknown,
  validator: (item: unknown, index: number) => T,
  label: string
): T[] {
  if (!Array.isArray(arr)) return [];
  const results: T[] = [];
  for (let i = 0; i < arr.length; i++) {
    try {
      results.push(validator(arr[i], i));
    } catch (err) {
      // Skip invalid items rather than failing the whole extraction
      console.error(`Skipping invalid ${label}[${i}]: ${(err as Error).message}`);
    }
  }
  return results;
}

function validatePreference(item: unknown, _index: number): Preference {
  const obj = requireObject(item);
  return {
    statement: requireString(obj, 'statement'),
    scope: requireString(obj, 'scope'),
    primary_choice: optionalString(obj, 'primary_choice'),
    acceptable_alternatives: optionalStringArray(obj, 'acceptable_alternatives'),
    binding: 'soft',
    source: optionalString(obj, 'source'),
    confidence: validateEnum(obj, 'confidence', CONFIDENCE_LEVELS, 'medium'),
    conflicts_with: optionalString(obj, 'conflicts_with'),
  };
}

function validateRule(item: unknown, _index: number): Rule {
  const obj = requireObject(item);
  const binding = obj.binding === 'mandatory' ? 'mandatory' : 'recommended';
  return {
    statement: requireString(obj, 'statement'),
    scope: requireString(obj, 'scope'),
    binding,
    source: optionalString(obj, 'source'),
    confidence: validateEnum(obj, 'confidence', CONFIDENCE_LEVELS, 'medium'),
    conflicts_with: optionalString(obj, 'conflicts_with'),
  };
}

function validateControl(item: unknown, _index: number): Control {
  const obj = requireObject(item);
  return {
    control_name: requireString(obj, 'control_name'),
    control_type: validateEnum(obj, 'control_type', CONTROL_TYPES, 'technical'),
    coverage: requireString(obj, 'coverage'),
    status: validateEnum(obj, 'status', CONTROL_STATUSES, 'operational'),
    description: requireString(obj, 'description'),
    aliases: optionalStringArray(obj, 'aliases') || [],
    confidence: validateEnum(obj, 'confidence', CONFIDENCE_LEVELS, 'medium'),
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function requireObject(val: unknown): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new Error('Expected an object');
  }
  return val as Record<string, unknown>;
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`Missing required string field: ${key}`);
  }
  return val.trim();
}

function optionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') return undefined;
  return val.trim() || undefined;
}

function optionalStringArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  const val = obj[key];
  if (!Array.isArray(val)) return undefined;
  return val.filter((v): v is string => typeof v === 'string').map((s) => s.trim());
}

function validateEnum<T extends string>(
  obj: Record<string, unknown>,
  key: string,
  allowed: T[],
  defaultValue: T
): T {
  const val = obj[key];
  if (typeof val === 'string' && allowed.includes(val as T)) {
    return val as T;
  }
  return defaultValue;
}
