/**
 * The release notes of an update as separate points, without their list marks.
 *
 * The notes arrive as plain text: usually one "- " line per change, sometimes with a line
 * that continues the point above it, sometimes just a sentence or two. Each point becomes
 * one entry; a line that does not start a new point belongs to the one before it.
 */
export function updateNotePoints(notes: string | null | undefined): string[] {
  const points: string[] = [];
  let open = false;
  for (const raw of (notes ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      // A blank line ends the point; the next text starts a new one.
      open = false;
      continue;
    }
    // "- text", "1. text", "2) text", "3、text"; a mark with nothing after it is an empty point.
    const mark = /^(?:[-*•·](?:\s+|$)|\d+[.)]\s+|\d+、\s*)(.*)$/.exec(line);
    if (mark) {
      const text = mark[1].trim();
      if (text) {
        points.push(text);
        open = true;
      }
    } else if (/^#{1,6}\s/.test(line)) {
      // Headings ("## 更新内容") only label the list.
      open = false;
    } else if (open) {
      points[points.length - 1] += needsSpace(points[points.length - 1], line) ? ` ${line}` : line;
    } else {
      points.push(line);
      open = true;
    }
  }
  return points;
}

/** Latin text is joined with a space; Chinese and Japanese text continues without one. */
function needsSpace(before: string, after: string): boolean {
  const cjk = /[　-〿぀-ヿ㐀-鿿＀-￯]/;
  return !cjk.test(before.slice(-1)) && !cjk.test(after.slice(0, 1));
}
