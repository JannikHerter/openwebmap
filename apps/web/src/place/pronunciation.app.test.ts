// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { act, click, openApp, screen, waitFor, within } from "../test/app.tsx";

test("the card plays the name and actual address separately with an offline voice", async () => {
  await openApp("/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum", {
    routes: {
      "/api/search/api": {
        features: [
          {
            geometry: { coordinates: [4.88504, 52.359843] },
            properties: {
              osm_type: "W",
              osm_id: 29989787,
              type: "house",
              name: "Rijksmuseum",
              countrycode: "NL",
              street: "Paulus Potterstraat",
              city: "Amsterdam",
              extra: { wikidata: "Q190804" },
            },
          },
        ],
      },
      "/api/places/v1/media": {
        photos: [],
        contact: {
          address: "Museumstraat 1",
          source: "Wikidata",
          url: "https://www.wikidata.org/wiki/Q190804",
        },
      },
    },
  });
  const voices = [{ lang: "nl-NL", name: "online", voiceURI: "online", localService: false }];
  const calls: string[] = [];
  const said: SpeechSynthesisUtterance[] = [];
  Object.assign(speechSynthesis, {
    getVoices: () => voices,
    speak: (utterance: SpeechSynthesisUtterance) => {
      calls.push(`${utterance.voice?.name} ${utterance.lang} ${utterance.text}`);
      said.push(utterance);
    },
    cancel: () => calls.push("stop"),
  });
  await click(await screen.findByRole("button", { name: "Pronunciation · Dutch" }));
  const dialog = within(await screen.findByRole("dialog"));
  const name = () =>
    dialog.getByRole<HTMLButtonElement>("button", { name: /Play name.*Rijksmuseum/ });
  expect(name().disabled).toBe(true);
  expect(dialog.getByRole("status").textContent).toContain("offline voice");
  voices.push({ lang: "nl-NL", name: "local", voiceURI: "local", localService: true });
  await act(async () => void speechSynthesis.dispatchEvent(new Event("voiceschanged")));
  await click(name());
  await click(await dialog.findByRole("button", { name: /Play address.*Museumstraat 1/ }));
  // The cancelled first utterance can finish after the second has started.
  await act(async () => said[0]?.onend?.(new Event("end") as SpeechSynthesisEvent));
  await click(dialog.getByRole("button", { name: /Stop.*Museumstraat 1/ }));
  await click(name());
  await click(dialog.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(calls).toEqual([
      "local nl-NL Rijksmuseum",
      "stop",
      "local nl-NL Museumstraat 1",
      "stop",
      "local nl-NL Rijksmuseum",
      "stop",
    ]),
  );
});
