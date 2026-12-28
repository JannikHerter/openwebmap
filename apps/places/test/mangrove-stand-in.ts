import type { MangroveReview } from "../src/reviews.ts";

const part = (jwt: string, i: number) =>
  JSON.parse(Buffer.from(jwt.split(".")[i] ?? "", "base64url").toString("utf8"));

/**
 * Mangrove in memory, for what the service asks of it: tests must never write to the real one.
 * Its rules for edits and deletions (servers/reviewer in gitlab.com/open-reviews/mangrove, read
 * in December 2026): both name the first version, the same key must have signed it, an edit
 * replaces the whole review and must change something, a deleted review is gone with its edits.
 */
export function standInMangrove(rows: MangroveReview[] = []) {
  const reviews = [...rows];
  const subject = (r: MangroveReview) => r.payload?.sub?.replace("urn:maresi:", "");
  const latest = (r: MangroveReview) =>
    reviews
      .filter((e) => e.payload?.action === "edit" && subject(e) === r.signature)
      .sort((a, b) => (b.payload?.iat ?? 0) - (a.payload?.iat ?? 0))[0] ?? r;
  const said = ({ rating, opinion, images, metadata }: NonNullable<MangroveReview["payload"]>) =>
    JSON.stringify([rating, opinion, images, { ...metadata, client_id: undefined }]);

  /** GET /reviews */
  const get = async (address: string) => {
    const url = new URL(address);
    const signature = url.searchParams.get("signature");
    const firsts = reviews.filter((r) => !r.payload?.action);
    return {
      reviews: firsts
        .map((r) => latest(r))
        .filter((r) => !signature || r.signature === signature || subject(r) === signature),
    };
  };

  /** POST /submit */
  const submit = (async (_url: string, init?: RequestInit) => {
    const jwt = String(init?.body);
    const kid: string = part(jwt, 0).kid;
    const payload: NonNullable<MangroveReview["payload"]> = part(jwt, 1);
    const row = { signature: jwt.split(".")[2] ?? "", kid, payload };
    if (payload.action) {
      const first = reviews.find((r) => r.signature === subject(row));
      if (!first) return new Response("Record not found", { status: 404 });
      if (first.payload?.action) return new Response("names an edit", { status: 400 });
      if (first.kid !== kid) return new Response("not the author", { status: 400 });
      if (payload.action === "delete") {
        for (const r of reviews.filter((r) => r === first || subject(r) === first.signature))
          reviews.splice(reviews.indexOf(r), 1);
        return new Response("true");
      }
      if (said(payload) === said(latest(first).payload ?? {}))
        return new Response("Edit must change something", { status: 400 });
      reviews.push({ ...row, original_sub: first.payload?.sub ?? "" });
      return new Response("true");
    }
    reviews.push(row);
    return new Response("true");
  }) as typeof fetch;

  return { reviews, get, submit };
}
