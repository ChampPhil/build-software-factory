/**
 * Purpose:
 *   "Short by default, details on request" (FEEDBACK_V3 cause 7): split a body into the one or two lines
 *   a card opens with and the rest, which sits behind a click. Nothing is cut; the rest is kept whole.
 *
 * Exports:
 *   - `splitShort`: `{ head, rest }` for a text.
 *   - `SHORT_MAX`: the longest head, in characters.
 */

export const SHORT_MAX = 240;

export interface Short {
  /** What shows by default: at most two sentences and `max` characters (a single long word run is cut at a space). */
  readonly head: string;
  /** The remainder, or "" when everything fit. */
  readonly rest: string;
}

/**
 * text: the full body.
 * max: the longest head, in characters.
 */
export function splitShort(text: string, max: number = SHORT_MAX): Short {
  const body = text.trim();
  if (body === "") return { head: "", rest: "" };
  // Sentence ends: a full stop, ? or ! followed by a space or a newline.
  let end = 0;
  let sentences = 0;
  const ender = /[.!?](?=\s|$)|\n\n/g;
  for (let m = ender.exec(body); m !== null; m = ender.exec(body)) {
    const next = m.index + m[0].length;
    if (next > max && sentences > 0) break;
    end = next;
    sentences += 1;
    if (sentences === 2 || next > max) break;
  }
  if (end === 0 || end > max) {
    if (body.length <= max) return { head: body, rest: "" };
    const at = body.lastIndexOf(" ", max);
    end = at > 0 ? at : max;
  }
  let head = body.slice(0, end).trim();
  const rest = body.slice(end).trim();
  // A cut inside a code span or emphasis would leave the markup open; show that head as plain words instead.
  if (rest !== "" && (((head.match(/`/g) ?? []).length % 2) === 1 || ((head.match(/\*\*/g) ?? []).length % 2) === 1)) head = head.replace(/[`*]/g, "");
  return { head, rest };
}
