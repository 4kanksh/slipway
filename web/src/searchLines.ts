import type { LogLine } from './api';

export interface Match { line: LogLine; /** The text cut into pieces. Every second piece is a match. */ parts: string[] }

/** Finds the lines containing the text, ignoring case. The text is matched as typed, not as a pattern. */
export function searchLines(lines: LogLine[], text: string): Match[] {
  const wanted = text.trim();
  if (!wanted) return lines.map((line) => ({ line, parts: [line.line] }));
  const pattern = new RegExp(`(${wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return lines.map((line) => ({ line, parts: line.line.split(pattern) })).filter((match) => match.parts.length > 1);
}
