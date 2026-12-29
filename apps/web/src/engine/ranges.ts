/** Bytes of a file. */
export interface ByteRange {
  offset: number;
  length: number;
}

/** What of `range` is in none of `others`, in the file's order. */
export function without(range: ByteRange, others: ByteRange[]): ByteRange[] {
  const parts: ByteRange[] = [];
  const end = range.offset + range.length;
  let at = range.offset;
  for (const other of others.toSorted((a, b) => a.offset - b.offset)) {
    if (other.offset >= end) break;
    if (other.offset > at) parts.push({ offset: at, length: other.offset - at });
    at = Math.max(at, other.offset + other.length);
  }
  if (at < end) parts.push({ offset: at, length: end - at });
  return parts;
}
