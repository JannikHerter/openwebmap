// @vitest-environment page
import { expect, test, vi } from "vitest";
import { button, click, openApp, screen, waitFor } from "../test/app.tsx";
import { DRIVE, driveRoutes } from "../test/drive.ts";

/** Cancel the phone's share sheet, then retry with a target that fails to open. */
async function checkShare(title: string, urlPart: string) {
  const share = vi
    .fn<Navigator["share"]>()
    .mockRejectedValueOnce(new DOMException("Cancelled", "AbortError"))
    .mockRejectedValueOnce(new DOMException("Could not open target", "DataError"));
  const writeText = vi.fn().mockResolvedValue(undefined);
  const prompt = vi.fn();
  vi.stubGlobal(
    "navigator",
    Object.create(navigator, {
      share: { value: share },
      clipboard: { value: { writeText } },
    }),
  );
  vi.stubGlobal("prompt", prompt);

  const send = await screen.findByRole("button", { name: "Share" });
  await click(send);
  expect(share).toHaveBeenCalledExactlyOnceWith({ title, url: expect.stringContaining(urlPart) });
  expect(writeText).not.toHaveBeenCalled();
  expect(prompt).not.toHaveBeenCalled();
  expect(screen.queryByText("Link copied")).toBeNull();

  await click(send);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(share.mock.calls[1]?.[0]?.url);
  expect(prompt).not.toHaveBeenCalled();
}

test("a route is copied only if sharing fails, never on Cancel", async () => {
  await openApp(DRIVE, { routes: driveRoutes, mobile: true });
  await checkShare("Geisingen → Reutlingen", "?dir=");
});

test("a place is copied only if sharing fails, never on Cancel", async () => {
  await openApp("/?place=4.8951,52.3731&name=Dam", { mobile: true });
  await checkShare("Dam", "?place=");
});

test("a list with notes is copied only if sharing fails, never on Cancel", async () => {
  const saved = [
    { id: "n1", name: "Dom", lngLat: [6.958, 50.941], list: "Köln", note: "Climb the tower" },
  ];
  await openApp("/", { stored: { saved }, mobile: true });
  await click(button("Saved places"));
  await click(await screen.findByRole("button", { name: /^Köln/ }));
  await click(button("Share list"));
  await click(await screen.findByRole("checkbox", { name: "Include my notes" }));
  await waitFor(() => expect(button("Share")).toHaveProperty("disabled", false));
  await checkShare("Köln", "#list=");
});
