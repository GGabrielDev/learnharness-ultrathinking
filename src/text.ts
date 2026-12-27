/** Shared bounded-text helpers used by dictation and form limits. */

const SURROGATE_TAIL = /[\uD800-\uDBFF]$/;

/** Clip text to a UTF-16 length without splitting a surrogate pair. */
export function clipText(value: string, limit: number): string {
  if (limit <= 0) return "";
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit);
  return SURROGATE_TAIL.test(cut) ? cut.slice(0, -1) : cut;
}

/** Append a transcript to an existing field draft without losing text and
 * without exceeding the field's character limit. Mirrors the host's
 * joinDictation spacing while keeping form limits authoritative. */
export function appendDictatedText(current: string, transcript: string, limit?: number): string {
  if (!transcript) return current;
  const prefix = current.replace(/\s+$/, "");
  const joined = current ? `${prefix} ${transcript}` : transcript;
  if (limit === undefined || limit <= 0 || joined.length <= limit) return joined;
  const cut = clipText(joined, limit);
  if (prefix && cut === `${prefix} `) return prefix;
  return cut;
}
