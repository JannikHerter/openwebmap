import { expect, it } from "vitest";
import { securityTxt } from "./security-txt.ts";

it("is valid for half a year from the build, across the end of a year", () => {
  const text = securityTxt(new Date("2026-12-25T21:30:00+01:00"));
  expect(text).toMatch(/^Contact: https:\/\//);
  // once, without fractions of a second (RFC 3339, as RFC 9116 asks)
  expect(text.match(/^Expires: .*$/gm)).toEqual(["Expires: 2027-06-23T00:00:00Z"]);
});
