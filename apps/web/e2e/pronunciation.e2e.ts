import { expect, test } from "./fixtures.ts";

test("the card plays the name and actual address separately with an offline voice", async ({
  page,
}) => {
  await page.route("**/api/search/api?*", (route) =>
    route.fulfill({
      json: {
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
    }),
  );
  await page.route("**/api/places/v1/media?*", (route) =>
    route.fulfill({
      json: {
        photos: [],
        contact: {
          address: "Museumstraat 1",
          source: "Wikidata",
          url: "https://www.wikidata.org/wiki/Q190804",
        },
      },
    }),
  );
  await page.goto("/?place=4.885040,52.359843&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum");
  const speech = await page.evaluateHandle(() => {
    // Let the browser's real utterances accept test voices. No installed speech engine needed.
    Object.defineProperty(SpeechSynthesisUtterance.prototype, "voice", { writable: true });
    const voices = [
      { lang: "nl-NL", name: "online", localService: false, default: true, voiceURI: "online" },
    ];
    const calls: string[] = [];
    const said: SpeechSynthesisUtterance[] = [];
    speechSynthesis.getVoices = () => voices;
    speechSynthesis.speak = (utterance) => {
      calls.push(`${utterance.voice?.name} ${utterance.lang} ${utterance.text}`);
      said.push(utterance);
    };
    speechSynthesis.cancel = () => calls.push("stop");
    return { calls, voices, said };
  });
  await page.getByRole("button", { name: "Pronunciation · Dutch" }).click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByRole("button", { name: /Play name.*Rijksmuseum/ });
  await expect(name).toBeDisabled();
  await expect(dialog.getByRole("status")).toContainText("offline voice");
  await speech.evaluate(({ voices }) => {
    voices.push({
      lang: "nl-NL",
      name: "local",
      localService: true,
      default: false,
      voiceURI: "local",
    });
    speechSynthesis.dispatchEvent(new Event("voiceschanged"));
  });
  await name.click();
  await dialog.getByRole("button", { name: /Play address.*Museumstraat 1/ }).click();
  // The cancelled first utterance can finish after the second has started.
  await speech.evaluate(({ said }) => said[0]?.dispatchEvent(new Event("end")));
  await dialog.getByRole("button", { name: /Stop.*Museumstraat 1/ }).click();
  await name.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // React stops the speech just after the dialog has left the page.
  await expect
    .poll(() => speech.evaluate(({ calls }) => calls))
    .toEqual([
      "local nl-NL Rijksmuseum",
      "stop",
      "local nl-NL Museumstraat 1",
      "stop",
      "local nl-NL Rijksmuseum",
      "stop",
    ]);
});
