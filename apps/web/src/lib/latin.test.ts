import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bothScripts, latin, listInBothScripts, namesInBothScripts, spokenNames } from "./latin.ts";

describe("latin", () => {
  it.each([
    ["gr", "Ερμού", "Ermou"],
    ["gr", "Λεωφόρος Βασιλίσσης Σοφίας 52", "Leoforos Vasilissis Sofias 52"],
    ["gr", "Αγίου Παύλου", "Agiou Pavlou"],
    ["gr", "ΑΓΓΕΛΟΥ", "ANGELOU"],
    ["gr", "ΕΟ56", "EO56"],
    ["cy", "Μπότσαρη", "Botsari"],
    ["gr", "Πλατεία Καραϊσκάκη", "Plateia Karaiskaki"],
    ["bg", "бул. Княгиня Мария Луиза", "bul. Knyaginya Maria Luiza"],
    ["bg", "СОФИЯ - Илиянци", "SOFIA - Iliyantsi"],
    ["bg", "Щипка", "Shtipka"],
    ["rs", "Његошева", "Njegoševa"],
    ["rs", "Кнеза Милоша", "Kneza Miloša"],
    ["me", "Ђорђа Вашингтона", "Đorđa Vašingtona"],
    ["mk", "Ѓорче Петров", "Gjorche Petrov"],
    ["ge", "შოთა რუსთაველის გამზირი", "Shota Rustavelis Gamziri"],
    ["ge", "მე-17 ქუჩა", "Me-17 Kucha"],
    ["ge", "1-ლი ქუჩა", "1-li Kucha"],
    ["ge", "ვაჟა-ფშაველას გამზირი", "Vazha-Pshavelas Gamziri"],
    ["ge", "ს 1", "S 1"],
    ["am", "Չարենցի փողոց", "Charentsi poghots"],
    ["am", "Երևան-Գյումրի մայրուղի", "Yerevan-Gyumri mayrughi"],
    ["am", "Ոսկեվազ", "Voskevaz"],
    ["am", "Թումանյան փողոց 3Ե", "Tumanyan poghots 3E"],
  ])("writes names of %s as the signs there: %s", (country, name, want) => {
    expect(latin(name, country)).toBe(want);
  });

  it("spells as the search does (engine/crates/owm-search/src/translit.rs)", () => {
    const file = new URL(
      "../../../../engine/crates/owm-search/testdata/text-vectors.json",
      import.meta.url,
    );
    const vectors: { in: string; latin: string | null }[] = JSON.parse(readFileSync(file, "utf8"));
    const plain = (s: string) =>
      s.toLowerCase().replaceAll("đ", "d").normalize("NFD").replace(/\p{M}/gu, "");
    const known = vectors.filter((v) => v.latin !== null);
    expect(known.length).toBeGreaterThan(10);
    for (const v of known) expect(plain(latin(v.in)), v.in).toBe(plain(v.latin ?? ""));
  });

  it("leaves everything else alone", () => {
    for (const s of ["Łódź", "Straße des 17. Juni", "شارع", "東京"]) expect(latin(s)).toBe(s);
  });

  it("knows Serbian by its letters where the country isn't known", () => {
    expect(latin("Хаџи-Рувимова")).toBe("Hadži-Ruvimova");
  });
});

describe("bothScripts", () => {
  it("adds the Latin spelling", () => {
    expect(bothScripts("Ερμού", "gr")).toBe("Ερμού (Ermou)");
    expect(bothScripts("Ниш (југ)", "rs")).toBe("Ниш (југ) / Niš (jug)");
  });
  it("leaves road numbers and names in both scripts", () => {
    for (const n of ["ΕΟ56", "ს 1", "А2", "მცხეთა MTSKHETA", "Софија / Sofija", "Hauptstraße"])
      expect(bothScripts(n, "gr")).toBe(n);
  });
  it("adds it to a name that is only partly in Latin letters", () => {
    expect(bothScripts("Скопје Airport", "mk")).toBe("Скопје Airport (Skopje Airport)");
    expect(bothScripts("Блок 45/Blok 70", "rs")).toBe("Блок 45/Blok 70 (Blok 45/Blok 70)");
    expect(bothScripts("Блок 45/Blok 45", "rs")).toBe("Блок 45/Blok 45");
  });
});

describe("namesInBothScripts", () => {
  it("adds it once to each name of an instruction", () => {
    const names = ["Αθήνα", "Πάτρα", "Αθήνα - Πάτρα", "Α8"];
    expect(namesInBothScripts("Weiter auf Α8, Αθήνα - Πάτρα, Αθήνα.", names, "gr")).toBe(
      "Weiter auf Α8, Αθήνα - Πάτρα (Athina - Patra), Αθήνα (Athina).",
    );
  });
  it("doesn't take a name for the start of another, nor its characters for a pattern", () => {
    expect(namesInBothScripts("Auf Нишка abbiegen.", ["Ниш"], "rs")).toBe(
      "Auf Нишка (Niška) abbiegen.",
    );
    expect(namesInBothScripts("Auf бул. (Нов) abbiegen.", ["бул. (Нов)"], "bg")).toBe(
      "Auf бул. (Нов) / bul. (Nov) abbiegen.",
    );
  });
});

describe("names on a sign in both scripts", () => {
  const sign = ["Ниш", "Niš"];
  it("shows them once in a list and as they are in a text", () => {
    expect(listInBothScripts([...sign, "Beograd"], "rs")).toEqual(["Ниш (Niš)", "Beograd"]);
    expect(listInBothScripts(["Sofia", "София"], "bg")).toEqual(["София (Sofia)"]);
    // the first stays the first
    expect(listInBothScripts(["Niš", "Beograd", "Ниш"], "rs")).toEqual(["Ниш (Niš)", "Beograd"]);
    expect(bothScripts("София / Sofia", "bg")).toBe("София / Sofia");
    expect(namesInBothScripts("Abfahrt Richtung Ниш/Niš nehmen.", sign, "rs")).toBe(
      "Abfahrt Richtung Ниш/Niš nehmen.",
    );
    // the Latin one is on the next turn's sign, not in this instruction
    expect(namesInBothScripts("Auf Ниш abbiegen.", sign, "rs")).toBe("Auf Ниш (Niš) abbiegen.");
  });
  it("knows names that the router doesn't list by their letters", () => {
    const show = (text: string) => namesInBothScripts(text, ["А1"], "bg");
    const say = (text: string) => spokenNames(text, ["А1"], "bg");
    expect(show("Turn right onto А1 toward София.")).toBe(
      "Turn right onto А1 toward София (Sofia).",
    );
    expect(show("Turn right toward София, Sofia.")).toBe("Turn right toward София, Sofia.");
    expect(say("Turn right toward София, Sofia.")).toBe("Turn right toward Sofia.");
    expect(say("Turn right onto А1 toward София/Перник.")).toBe(
      "Turn right onto A1 toward Sofia/Pernik.",
    );
    expect(say("Turn toward София/SOFIA.")).toBe("Turn toward SOFIA.");
    expect(show("Turn toward София/SOFIA.")).toBe("Turn toward София/SOFIA.");
    expect(show("Turn toward Е79-София.")).toBe("Turn toward Е79-София (Sofia).");
    expect(say("Turn toward Е79-София/Sofia.")).toBe("Turn toward E79-Sofia.");
    expect(show("Turn toward 1-Άργος/Argos.")).toBe("Turn toward 1-Άργος/Argos.");
    expect(say("Turn toward 1-Άργος/Argos.")).toBe("Turn toward 1-Argos.");
    expect(show("Bear left to ΕΟ1-Άργος, ს1-თბილისი.")).toBe(
      "Bear left to ΕΟ1-Άργος (Argos), ს1-თბილისი (Tbilisi).",
    );
    // an address: its numbers stay out, but not a number's own ending
    expect(show("бул. Витоша 5, 1000 София, 1ва Поликлиника")).toBe(
      "бул. Витоша (bul. Vitosha) 5, 1000 София (Sofia), 1ва Поликлиника (1va Poliklinika)",
    );
    // two destinations, one of them the end or the start of the other
    expect(say("Turn toward Novi Beograd/Београд.")).toBe("Turn toward Novi Beograd/Beograd.");
    expect(say("Turn toward Београд, Beograd jug.")).toBe("Turn toward Beograd, Beograd jug.");
    expect(show("Turn left onto бул. Княгиня Мария-Луиза. Then ЕО56.")).toBe(
      "Turn left onto бул. Княгиня Мария-Луиза (bul. Knyaginya Maria-Luiza). Then ЕО56.",
    );
  });
  it("takes a name that is part of a longer one for no name of its own", () => {
    const blocks = ["Блок 4", "Blok 45", "Blok 4"];
    expect(namesInBothScripts("Richtung Блок 4/Blok 45.", blocks, "rs")).toBe(
      "Richtung Блок 4 (Blok 4)/Blok 45.",
    );
    expect(spokenNames("Richtung Блок 4/Blok 45.", blocks, "rs")).toBe("Richtung Blok 4/Blok 45.");
    const south = ["Ниш", "Niš jug", "Niš"];
    expect(spokenNames("Richtung Ниш, Niš jug.", south, "rs")).toBe("Richtung Niš, Niš jug.");
    const then = "Rechts Richtung Ниш, Niš jug. Dann Richtung Niš/Ниш.";
    expect(spokenNames(then, south, "rs")).toBe("Rechts Richtung Niš, Niš jug. Dann Richtung Niš.");
    const both = ["Нови Сад / Novi Sad", "Нови Сад"];
    expect(namesInBothScripts("Richtung Нови Сад / Novi Sad.", both, "rs")).toBe(
      "Richtung Нови Сад / Novi Sad.",
    );
  });
  it("says them once", () => {
    const say = (text: string, names: string[], country: string) =>
      spokenNames(`Richtung ${text}.`, names, country);
    expect(say("Ниш, Niš", sign, "rs")).toBe("Richtung Niš.");
    expect(say("Niš/Ниш", sign, "rs")).toBe("Richtung Niš.");
    expect(say("Софија / Sofija", ["Софија / Sofija"], "rs")).toBe("Richtung Sofija.");
    expect(say("მცხეთა MTSKHETA", ["მცხეთა MTSKHETA"], "ge")).toBe("Richtung MTSKHETA.");
    expect(say("Блок 45/Blok 45", ["Блок 45/Blok 45"], "rs")).toBe("Richtung Blok 45.");
    // two different names, one in each script
    expect(say("Блок 45/Blok 70", ["Блок 45/Blok 70"], "rs")).toBe("Richtung Blok 45/Blok 70.");
    expect(say("Блок 45/Blok 70", ["Блок 45", "Blok 70"], "rs")).toBe("Richtung Blok 45/Blok 70.");
    expect(say("Ниш, Beograd", ["Ниш", "Beograd"], "rs")).toBe("Richtung Niš, Beograd.");
    expect(say("Скопје Airport", ["Скопје Airport"], "mk")).toBe("Richtung Skopje Airport.");
  });
});
