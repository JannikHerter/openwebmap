import { describe, expect, it } from "vitest";
import { type Notice, readableNotices } from "../src/notices.ts";

const headline = (headerText: string | undefined, descriptionText?: string) => {
  const notice: Notice = {
    ...(headerText !== undefined && { headerText }),
    ...(descriptionText !== undefined && { descriptionText }),
  };
  readableNotices([{}, { alerts: [notice] }]);
  return notice.headerText;
};

describe("readableNotices", () => {
  it("adds the description to a headline that says nothing without it", () => {
    const cable = "<p>Un vol de câble empêche le bon fonctionnement de la signalisation.</p>";
    const text = "Un vol de câble empêche le bon fonctionnement de la signalisation.";
    expect(headline("Plus d'information :", cable)).toBe(`Plus d'information : ${text}`);
    expect(headline("Plus d'informations : ", cable)).toBe(`Plus d'informations : ${text}`);
    expect(headline("RER B, Sperrung:", "Kein Halt.")).toBe("RER B, Sperrung: Kein Halt.");
    expect(headline("", cable)).toBe(text);
    expect(headline(undefined, cable)).toBe(text);
  });

  it("leaves a headline that says something, and one without a description", () => {
    expect(headline("Train supprimé.", "<p>Cause : grève</p>")).toBe("Train supprimé.");
    expect(headline("Hinweis:", "")).toBe("Hinweis:");
    expect(headline("Hinweis:", "<p> </p>")).toBe("Hinweis:");
    expect(headline("Hinweis:")).toBe("Hinweis:");
  });

  it("makes plain text of HTML, without links and the words that lead to one", () => {
    const html =
      '<p>Bus &amp; <b>tram</b><br/>s&#39;arrêtent <span class="x">ici</span> .</p>' +
      '<p>Pour mieux comprendre, cliquez sur : <a href="https://intern.example/x">ce lien</a></p>';
    expect(headline("", html)).toBe("Bus & tram s'arrêtent ici.");
    expect(headline("", "Ligne <a>R4</a> interrompue. Info trafic sur www.example.com :")).toBe(
      "Ligne R4 interrompue.",
    );
    expect(headline("", "Voir le site www.example.com.")).toBe("Voir le site.");
    expect(headline("", "Voir https://example.com/a?b=1 pour la suite.")).toBe(
      "Voir pour la suite.",
    );
    // (not a tag, and once decoded not one either)
    expect(headline("", "<Sperrung> &lt;b&gt; &amp;lt;")).toBe("<Sperrung> <b> &lt;");
  });

  it("cuts a long description between two words", () => {
    const long = headline("", "Mot suivant, ".repeat(60)) ?? "";
    expect(long.length).toBeLessThanOrEqual(302);
    expect(long).toMatch(/(suivant|Mot) …$/);
    expect(headline("", "x".repeat(5000))).toHaveLength(302);
    expect(headline("", `Texte.${"<b></b>".repeat(570)} <a href="x">`)).toBe("Texte.");
  });
});
