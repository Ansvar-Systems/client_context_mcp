/**
 * Document Parsing Tools
 *
 * Supports DOCX, PDF, and JSON formats
 */

import mammoth from 'mammoth';
import pdfParse from 'pdf-parse';
import { v4 as uuidv4 } from 'uuid';
import { getDatabase } from '../db/client';
import { ParseResult, ParseError } from '../types';

/**
 * Parse client context document
 *
 * @param filename - Name of the uploaded file
 * @param content - Base64-encoded file content
 * @returns Parse result with doc_id
 */
export async function parseContent(
  filename: string,
  content: string
): Promise<ParseResult> {
  // Decode base64 content
  const buffer = Buffer.from(content, 'base64');

  // Determine file type
  const extension = filename.toLowerCase().split('.').pop();

  let parsedText: string;
  let sections: string[];

  try {
    switch (extension) {
      case 'docx':
        parsedText = await parseDocx(buffer);
        sections = splitIntoSections(parsedText);
        break;

      case 'pdf':
        parsedText = await parsePdf(buffer);
        sections = splitIntoSections(parsedText);
        break;

      case 'json':
        parsedText = await parseJson(buffer);
        sections = [parsedText]; // JSON is single section
        break;

      default:
        throw new ParseError(
          `Unsupported file format: ${extension}. Supported formats: DOCX, PDF, JSON`
        );
    }

    // Generate document ID
    const doc_id = `ctx_${uuidv4()}`;

    // Store document in database
    const db = getDatabase();
    db.insertDocument(doc_id, filename);

    // Store parsed sections temporarily (in-memory or temp file)
    // For now, we'll store the full text as a single "section" in a temp location
    // The extraction logic will read this
    storeParsedSections(doc_id, sections);

    return {
      doc_id,
      filename,
      sections_parsed: sections.length,
    };
  } catch (error) {
    if (error instanceof ParseError) {
      throw error;
    }
    throw new ParseError(`Failed to parse document: ${(error as Error).message}`);
  }
}

/**
 * Parse DOCX file using mammoth
 */
async function parseDocx(buffer: Buffer): Promise<string> {
  try {
    const result = await mammoth.extractRawText({ buffer });
    return result.value;
  } catch (error) {
    throw new ParseError(`DOCX parsing failed: ${(error as Error).message}`);
  }
}

/**
 * Parse PDF file using pdf-parse
 */
async function parsePdf(buffer: Buffer): Promise<string> {
  try {
    const data = await pdfParse(buffer);
    return data.text;
  } catch (error) {
    throw new ParseError(`PDF parsing failed: ${(error as Error).message}`);
  }
}

/**
 * Parse JSON file
 */
async function parseJson(buffer: Buffer): Promise<string> {
  try {
    const jsonStr = buffer.toString('utf-8');
    const parsed = JSON.parse(jsonStr);

    // If already structured extraction format, return as-is
    if (parsed.preferences && parsed.rules && parsed.controls) {
      return jsonStr;
    }

    // Otherwise, stringify for extraction
    return JSON.stringify(parsed, null, 2);
  } catch (error) {
    throw new ParseError(`JSON parsing failed: ${(error as Error).message}`);
  }
}

/**
 * Split document text into logical sections
 *
 * Uses common section markers (headers, double newlines, etc.)
 */
function splitIntoSections(text: string): string[] {
  // Split by common section markers
  const sections = text
    .split(/\n\s*\n/) // Double newlines
    .map(s => s.trim())
    .filter(s => s.length > 0);

  // If no clear sections, return as single section
  if (sections.length === 0) {
    return [text];
  }

  return sections;
}

/**
 * Store parsed sections for retrieval during extraction
 *
 * In production, this could use tmpfs or in-memory cache
 * For simplicity, we'll use a simple in-memory Map
 */
const parsedSectionsCache = new Map<string, string[]>();

function storeParsedSections(doc_id: string, sections: string[]): void {
  parsedSectionsCache.set(doc_id, sections);
}

/**
 * Retrieve parsed sections for a document
 */
export function getParsedSections(doc_id: string): string[] {
  const sections = parsedSectionsCache.get(doc_id);
  if (!sections) {
    throw new ParseError(`No parsed sections found for document: ${doc_id}`);
  }
  return sections;
}

/**
 * Clear parsed sections from cache (cleanup)
 */
export function clearParsedSections(doc_id: string): void {
  parsedSectionsCache.delete(doc_id);
}
