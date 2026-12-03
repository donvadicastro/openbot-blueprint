/** Accept a single JSON value, optionally wrapped in a Markdown code fence. */
export function parseSpecialistJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return JSON.parse(fenced ? fenced[1] : trimmed);
}
