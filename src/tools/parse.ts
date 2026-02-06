/**
 * Document Parsing – DOCX, PDF, and JSON support
 *
 * Accepts base64-encoded document content, extracts raw text,
 * stores the document record in the database, and returns a doc_id.
 */

import mammoth from 'mammoth';
import pdfParse from 'pdf-parse';
import { v4 as uuidv4 } from 'uuid';
import { insertDocument } from '../database/db.js';
import type { ParseResult, ExtractionResult } from '../types.js';
import { ParseError } from '../types.js';

// In-memory store for parsed text (keyed by doc_id) so extraction can use it
const parsedTexts = new Map<string, string>();

export function getParsedText(docId: string): string | undefined {
  return parsedTexts.get(docId);
}

export function clearParsedText(docId: string): void {
  parsedTexts.delete(docId);
}

export function clearAllParsedTexts(): void {
  parsedTexts.clear();
}

export async function parseDocument(
  filename: string,
  contentBase64: string
): Promise<ParseResult> {
  const ext = filename.toLowerCase().split('.').pop();
  const buffer = Buffer.from(contentBase64, 'base64');

  let text: string;

  switch (ext) {
    case 'docx':
      text = await parseDocx(buffer);
      break;
    case 'pdf':
      text = await parsePdf(buffer);
      break;
    case 'json':
      text = parseJson(buffer);
      break;
    default:
      throw new ParseError(`Unsupported file format: .${ext}. Supported: .docx, .pdf, .json`);
  }

  if (!text.trim()) {
    throw new ParseError('Document appears to be empty – no text content extracted.');
  }

  const docId = uuidv4();

  // Store in database
  insertDocument(docId, filename);

  // Keep parsed text in memory for extraction
  parsedTexts.set(docId, text);

  // Count sections (rough: split by double newlines)
  const sections = text.split(/\n\s*\n/).filter((s) => s.trim().length > 0);

  return {
    doc_id: docId,
    filename,
    sections_parsed: sections.length,
  };
}

async function parseDocx(buffer: Buffer): Promise<string> {
  try {
    const result = await mammoth.extractRawText({ buffer });
    return result.value;
  } catch (err) {
    throw new ParseError(`Failed to parse DOCX: ${(err as Error).message}`);
  }
}

async function parsePdf(buffer: Buffer): Promise<string> {
  try {
    const result = await pdfParse(buffer);
    return result.text;
  } catch (err) {
    throw new ParseError(`Failed to parse PDF: ${(err as Error).message}`);
  }
}

function parseJson(buffer: Buffer): string {
  try {
    const content = buffer.toString('utf-8');
    const parsed = JSON.parse(content);

    // If it's already an ExtractionResult, stringify for the extraction step
    if (parsed.preferences || parsed.rules || parsed.controls) {
      return JSON.stringify(parsed, null, 2);
    }

    // If it has a text/content field, extract that
    if (typeof parsed.text === 'string') return parsed.text;
    if (typeof parsed.content === 'string') return parsed.content;

    // Fallback: stringify everything
    return JSON.stringify(parsed, null, 2);
  } catch (err) {
    throw new ParseError(`Failed to parse JSON: ${(err as Error).message}`);
  }
}
