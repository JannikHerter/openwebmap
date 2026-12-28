import { expect, test } from "vitest";
import { calledLike, hasNumber } from "./gen-other-town.ts";

test("a district called like a town", () => {
  expect(calledLike("Landkreis Tübingen", "Tübingen")).toBe(true);
  expect(calledLike("powiat gdański", "Gdańsk")).toBe(true);
  expect(calledLike("Landkreis Reutlingen", "Tübingen")).toBe(false);
  expect(calledLike(undefined, "Tübingen")).toBe(false);
});

test("a house has a number alone or in a range or a double number", () => {
  expect(hasNumber("17", 17)).toBe(true);
  expect(hasNumber("17a", 17)).toBe(true);
  expect(hasNumber("30/31", 31)).toBe(true);
  expect(hasNumber("14-18", 16)).toBe(true);
  expect(hasNumber("1-99", 50)).toBe(false);
  expect(hasNumber("16", 17)).toBe(false);
  expect(hasNumber(undefined, 17)).toBe(false);
});
