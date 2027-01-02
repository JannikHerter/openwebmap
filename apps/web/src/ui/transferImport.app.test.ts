// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import { takeShare } from "../lib/shareTarget.ts";
import { transferLink } from "../lib/transfer.ts";
import { MAX_SAVED } from "../place/saved.ts";
import type { Place } from "../search/photon.ts";
import {
  box,
  button,
  click,
  goBack,
  later,
  openApp,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";

const DOM: Place = { id: "n1", name: "Kölner Dom", lngLat: [6.958, 50.941] };
const STATION: Place = { id: "n2", name: "Hauptbahnhof", lngLat: [6.959, 50.943] };
const ORIGIN = "http://localhost:5173";

const saved = () => JSON.parse(localStorage.getItem("owm:saved") ?? "[]") as Place[];
const asks = () => screen.findByRole("dialog", { name: "Places from another device" });

test("saved places move to another device with a link", async () => {
  const { $ } = await openApp("/", { stored: { saved: [DOM] } });
  await click(button("Settings"));
  await click(button("Send to another device"));
  await screen.findByRole("dialog", { name: "Send to phone" });
  const link = $(".qr-dialog")?.dataset.url ?? "";
  expect(link).toContain("/#import=");

  await openApp(link);
  const ask = await asks();
  expect(ask.textContent).toContain("Add 1 place to your saved places");
  expect(ask.textContent).toContain("Kölner Dom");
  expect(location.href).not.toContain("import=");
  expect(saved()).toEqual([]);
  await click(within(ask).getByRole("button", { name: "Add" }));
  expect(saved()).toMatchObject([{ name: "Kölner Dom", lngLat: DOM.lngLat }]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a transfer pasted into an open map tab asks again after Cancel", async () => {
  const link = new URL((await transferLink([STATION], ORIGIN)) ?? "");
  await openApp("/#map=12/50.941/6.958");
  const map = location.href;
  location.hash = link.hash;
  const ask = await asks();
  expect(ask.textContent).toContain(STATION.name);
  expect(location.hash).not.toContain("import=");
  await click(within(ask).getByRole("button", { name: "Cancel" }));
  expect(saved()).toEqual([]);
  await goBack();
  expect(location.href).toBe(map);

  location.hash = link.hash;
  await click(within(await asks()).getByRole("button", { name: "Add" }));
  expect(saved()).toMatchObject([{ name: STATION.name }]);
});

test("a transfer link asks once, however late its second answer comes", async () => {
  // StrictMode reads the link twice
  const answers: ReturnType<typeof later<Place[]>>[] = [];
  vi.doMock("../lib/transfer.ts", async (original) => ({
    ...(await original<typeof import("../lib/transfer.ts")>()),
    readTransfer: () => {
      const answer = later<Place[]>();
      answers.push(answer);
      return answer.promise;
    },
  }));
  onTestFinished(() => void vi.doUnmock("../lib/transfer.ts"));
  await openApp((await transferLink([DOM], ORIGIN)) ?? "");
  expect(answers).toHaveLength(2);
  await answers[1]?.resolve([DOM]);
  await click(within(await asks()).getByRole("button", { name: "Add" }));
  await answers[0]?.resolve([DOM]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a transfer link into a full list says what doesn't fit", async () => {
  const link = (await transferLink([DOM, STATION], ORIGIN)) ?? "";
  const full = Array.from({ length: MAX_SAVED - 1 }, (_, i) => ({
    id: `x${i}`,
    name: `P${i}`,
    lngLat: [6.9, 50.9],
  }));
  await openApp(link, { stored: { saved: full } });
  const note = "No room for 1 of them: you can save 3000 places at most.";
  let ask = await asks();
  expect(ask.textContent).toContain(note);
  await click(within(ask).getByRole("button", { name: "Add" }));
  expect(saved()).toHaveLength(MAX_SAVED);
  // full now: the place already saved is no news, the other one has no room
  await openApp(link, { keepStorage: true });
  ask = await asks();
  expect(ask.textContent).toContain(note);
  expect(within(ask).getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled).toBe(true);
});

test("a transfer link shared to the installed app opens as that link", async () => {
  const link = (await transferLink([DOM], ORIGIN)) ?? "";
  await openApp("/");
  // the share target's text, moved into the fragment by the service worker
  history.replaceState(null, "", `/#share_text=${encodeURIComponent(`My places: ${link}`)}`);
  // what main.tsx does first: a reload, so the modules that read the address at startup see it
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  expect(takeShare()?.own).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  expect(location.href).toBe(link);
  await openApp(location.href);
  expect((await asks()).textContent).toContain("Add 1 place to your saved places");
  expect(box("Search places and addresses").value).toBe("");
  await waitFor(() => expect(location.href).not.toMatch(/share_|import=/));
});
