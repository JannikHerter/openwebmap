/** The road pieces in Valhalla's drawing of a search (/expansion): a gigabyte of text if it looks at
 * everything, so it is counted while it comes. */
export async function roadPieces(answer: Response): Promise<number> {
  const piece = '"LineString"';
  let [count, rest] = [0, ""];
  for await (const chunk of (answer.body as ReadableStream<Uint8Array>).pipeThrough(
    new TextDecoderStream(),
  )) {
    const parts = (rest + chunk).split(piece);
    count += parts.length - 1;
    rest = parts.at(-1)?.slice(1 - piece.length) ?? "";
  }
  if (!answer.ok || count === 0) throw new Error(`nothing drawn: ${answer.status}`);
  return count;
}
