/**
 * Client Context MCP Type Definitions
 */

// ============================================
// Document Types
// ============================================

export interface Document {
  doc_id: string;
  filename: string;
  uploaded_at: string;
}

export interface ParseResult {
  doc_id: string;
  filename: string;
  sections_parsed: number;
}

// ============================================
// Extraction Types
// ============================================

export type ConfidenceLevel = 'high' | 'medium' | 'low';
export type BindingType = 'soft' | 'mandatory' | 'recommended';
export type ControlType = 'technical' | 'procedural' | 'physical';
export type ControlStatus = 'operational' | 'partial' | 'planned';
export type Category = 'preference' | 'rule' | 'control';

export interface Preference {
  statement: string;
  scope: string;
  primary_choice?: string;
  acceptable_alternatives?: string[];
  binding: 'soft';
  source?: string;
  confidence: ConfidenceLevel;
  conflicts_with?: string;
}

export interface Rule {
  statement: string;
  scope: string;
  binding: 'mandatory' | 'recommended';
  source?: string;
  confidence: ConfidenceLevel;
  conflicts_with?: string;
}

export interface Control {
  control_name: string;
  control_type: ControlType;
  coverage: string;
  status: ControlStatus;
  description: string;
  aliases: string[];
  confidence: ConfidenceLevel;
}

export interface ExtractionResult {
  preferences: Preference[];
  rules: Rule[];
  controls: Control[];
}

export interface ExtractionSummary {
  preferences: number;
  rules: number;
  controls: number;
  categories: string[];
}

export interface ExtractionError {
  status: 'no_context_found' | 'extraction_failed';
  message: string;
  suggestions: string[];
}

// ============================================
// Query Types
// ============================================

export interface SearchResult {
  type: Category;
  statement: string;
  scope?: string;
  source?: string;
  relevance: number;
  confidence: ConfidenceLevel;
  // Control-specific fields (when type === 'control')
  control_name?: string;
  status?: ControlStatus;
  coverage?: string;
  // Preference-specific fields (when type === 'preference')
  primary_choice?: string;
  acceptable_alternatives?: string[];
  // Rule-specific fields (when type === 'rule')
  binding?: BindingType;
}

export type HasControlResult =
  | {
      exists: true;
      control_name: string;
      status: ControlStatus;
      coverage: string;
      description: string;
    }
  | {
      exists: false;
      searched_for: string;
      similar_controls: string[];
    };

export interface ContextMetadata {
  preferences_count: number;
  rules_count: number;
  controls: {
    name: string;
    status: ControlStatus;
    type: ControlType;
  }[];
  categories: string[];
}

// ============================================
// API Request/Response Types
// ============================================

export interface ParseContentRequest {
  filename: string;
  content: string; // base64 encoded
}

export interface ExtractContextRequest {
  doc_id: string;
}

export interface UpdateExtractionRequest {
  doc_id: string;
  corrections: {
    preferences?: Preference[];
    rules?: Rule[];
    controls?: Control[];
  };
}

export interface SearchRequest {
  query: string;
  category?: Category;
}

export interface HasControlRequest {
  name: string;
}

export interface ClearAllResponse {
  status: 'cleared';
  preferences_deleted: number;
  rules_deleted: number;
  controls_deleted: number;
}

// ============================================
// Database Types
// ============================================

export interface ContextEntry {
  id: number;
  doc_id: string;
  category: Category;
  statement: string;
  scope?: string;
  source?: string;
  confidence: ConfidenceLevel;
  conflicts_with?: string;
  metadata: string; // JSON string
  created_at: string;
}

// ============================================
// Error Types
// ============================================

export class ClientContextError extends Error {
  constructor(
    message: string,
    public code: string,
    public statusCode: number = 500
  ) {
    super(message);
    this.name = 'ClientContextError';
  }
}

export class DocumentNotFoundError extends ClientContextError {
  constructor(doc_id: string) {
    super(`Document not found: ${doc_id}`, 'DOCUMENT_NOT_FOUND', 404);
  }
}

export class ExtractionFailedError extends ClientContextError {
  constructor(message: string) {
    super(message, 'EXTRACTION_FAILED', 500);
  }
}

export class ParseError extends ClientContextError {
  constructor(message: string) {
    super(message, 'PARSE_ERROR', 400);
  }
}
