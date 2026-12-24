# May we read businesses' websites and show the facts? (2026-12-24)

**Short answer:** Yes for facts from a business's own site (hours, prices, dish names, access), if
we obey every machine-readable "no". Short quotes: with care, neutral lines only. The fact table can
be open data, under the ODbL and without the quotes. Allergen and diet facts are never a "yes" from
us, only "the website says". User questions go to Anthropic only after an opt-in. The copyright rule
all this rests on (§ 44b UrhG) went to the EU's top court a week ago.

This isn't legal advice: an AI agent read the sources, no lawyer did. **[C]** marks a commentary's
or news report's view, **[O]** our own reading or choice. It revises
[2026-12-menus.md](2026-12-menus.md) ("not proposed"), whose limits still hold: mining a page
doesn't allow showing its content, and stale prices or allergens are a risk of their own.

## Rules for our crawler

| Do | Don't |
|---|---|
| Read a business's **own** site only | Read platforms, directories, chains' store finders, newspapers |
| Give a bot name, an info page and an email address | Pose as a browser, or change IP address after a block |
| Obey robots.txt, and take a ban on AI bots (GPTBot, CCBot …) as a no to us | Log in, tick "I accept", solve a captcha, get around a 403 |
| Stop at TDMRep (header, meta, `/.well-known/tdmrep.json`), `noai`, `noindex`, `Content-Signal: ai-input=no` or `use=immediate` | Take `ai-train=no` alone as a no: we don't train |
| Read imprint and terms once, and take a written ban on mining or scraping as a no | Argue that a plain-language ban isn't "machine-readable" |
| Keep value, link, date and hash. Delete the page text once extracted, after 30 days at most | Archive or publish page text and PDFs |
| Quote one neutral line, ≤ 120 characters, unchanged, with link and date | Quote dish descriptions, slogans or "about us", or anything where `nosnippet` forbids it |
| Leave people out: owners, staff, private phones and emails | Take names from the imprint, or quote a line with a name in it |
| One request at a time per host **and per IP address** (small sites share servers), 5 s apart, ~8 pages, every 30 days | Retry after 403 or 429 in the same round. Cap a site's `Crawl-delay`: skip the site instead |
| Hide hours and prices not confirmed for 90 days | Show a fact without its date |

**Removal:** a public address and a form. Stop reading within 1 working day, facts off the cards
within 2, out of the next dump within 7 days; keep only the domain, on a block list. Hide a fact
reported as wrong first, check it after. All numbers here are ours **[O]**; the legal ceiling for
requests about personal data is one month (Art. 12(3) GDPR).

**Stop and get advice** when a warning letter (Abmahnung) comes (sign nothing first), when the CJEU
narrows text and data mining or accepts plain-language bans, or when a diet fact hurts somebody.
Pause when over 1 % opt out **[O]**.

**Missing in this branch's crawler:** `crawl/robots.ts` doesn't know `Content-Signal`, `tdmrep.json`
or `nosnippet`. `crawl/site.ts` skips imprint and terms (line 67), so we'd never see a ban there,
caps `Crawl-delay` at 20 s (line 113) and waits only 1.5 s. `scripts/crawl.ts` never deletes the
page text and has no limit per IP address.

## 1. Copyright

| Question | What the source says | For us |
|---|---|---|
| May we read? | [§ 44b(2) UrhG](https://www.gesetze-im-internet.de/urhg/__44b.html): "Zulässig sind Vervielfältigungen von rechtmäßig zugänglichen Werken für das Text und Data Mining. Die Vervielfältigungen sind zu löschen, wenn sie für das Text und Data Mining nicht mehr erforderlich sind." | copying to analyse is fine, commercially too. Showing isn't covered, and the page text has to go |
| What is a "no"? | § 44b(3): online "nur dann wirksam, wenn er in maschinenlesbarer Form erfolgt". The [bill, p. 89](https://dserver.bundestag.de/btd/19/274/1927426.pdf): it may sit in the imprint or terms, and the user has to prove that there is none | log what we checked, and when |
| Plain language? | [OLG Hamburg, 10 Dec 2025, 5 U 104/24](https://de.openlegaldata.io/case/olghh-2025-12-10-5-u-10424) (LAION): the form is open, but a machine must be able to *interpret* it. A plain-language ban failed because nobody had shown that machines could do that in 2021. robots.txt and TDMRep are named only as forms under discussion | we read with a language model in 2026: the 2021 argument won't help us **[O]** |
| Is that final? | No. On 17 Dec 2026 the BGH (I ZR 281/25) stayed the case and [asked the CJEU](https://www.bundesgerichtshof.de/SharedDocs/Pressemitteilungen/DE/2026/2026255.html) what counts as mining, what "machine-readable" means and whether it is required, and whether a clear ban that doesn't name mining is enough (we read the press release only) | take the strict side until it answers |
| Which signals? | [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309.txt): "not a form of access authorization"; no robots.txt (4xx) means free, 5xx "MUST assume complete disallow". [TDMRep](https://www.w3.org/community/reports/tdmrep/CG-FINAL-tdmrep-20240510/) is a W3C community group's report, not a standard. [Cloudflare's signals](https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/) call themselves "express reservations of rights under Article 4" | obey all of them. The Commission planned a list of accepted ones; we found none published |
| Are facts protected? | Recital 9 of the [DSM directive](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32019L0790): for "mere facts or data that are not protected by copyright … no authorisation is required" | hours, prices and plain dish names are free. A witty description can be a work (§ 2(2) UrhG). We found no judgment on menus |
| May we quote? | 11 words can infringe if they carry the author's own creation ([Infopaq, C-5/08](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62008CJ0005), no. 51). The quotation right ([§ 51](https://www.gesetze-im-internet.de/urhg/__51.html)) needs a purpose and a "dialogue" with the work ([Pelham, C-476/17](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62017CJ0476), no. 71) | "Küche bis 21:30 Uhr" isn't a creation: our main defence. § 51 is the fallback; we found no ruling on automatic quotes **[O]** |
| Press publishers? | [§ 87f, 87g](https://www.gesetze-im-internet.de/urhg/__87g.html): journalistic collections only; facts and "sehr kurze Auszüge" are left out | not relevant for a restaurant's site |

## 2. Database right

| Source | What it says | For us |
|---|---|---|
| [§§ 87a, 87b UrhG](https://www.gesetze-im-internet.de/urhg/__87b.html) | protects collections that took a substantial investment. Repeated, systematic taking of small parts counts too, if it conflicts with normal use or unreasonably harms the maker | the test for repeat visits |
| [British Horseracing, C-203/02](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62002CJ0203) | the investment must go into finding *existing* data, not into "the creation of materials". Small repeated taking is banned only if it adds up to a substantial part | a restaurant *creates* its menu and hours: normally no right, so monthly visits are fine |
| [Innoweb, C-202/12](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62012CJ0202) | a dedicated meta search engine re-uses the whole database, however few hits it shows | why we never read Lieferando and the like |
| [CV-Online, C-762/19](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62019CJ0762) | indexing is banned where it is "a risk to the possibility of redeeming that investment" | the same: platforms live from that data |

§ 87c(1) no. 4 lets us copy a protected database for mining, not publish it.

## 3. Terms, unfair competition, wrong facts, people

- **Terms, "Hausrecht".** The BGH on scraping Ryanair
  ([I ZR 224/12](https://gesetze.co/urteile/I_ZR_224-12), nos. 34–38): ignoring terms isn't unfair
  by itself, getting around a technical barrier can be. A contract still binds whoever accepts it
  ([C-30/14](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62014CJ0030)), hence no
  logins and tick boxes. § 303a StGB (changing data) and § 202a (getting past protection) aren't
  touched, nor is the DDG **[O]**.
- **UWG** needs a "geschäftliche Handlung" in favour of a business (§ 2(1) no. 2). An ad-free
  private map probably isn't one, and we don't compete with restaurants **[O]**. Affiliate links or
  paid placement would change that, and stale prices could then mislead (§ 5(2) no. 2).
- **Wrong facts are our statements.**
  [LG Kiel, 6 O 151/23](https://www.beck-aktuell.de/heute-im-recht/rechtsprechung/lg-kiel-6o15123-falsche-unternehmensauskunft-ki-stoerer-unterlassung-2024-11-11) **[C]**:
  a portal had to stop a false statement its software had extracted, despite its "may contain
  errors" note. [§ 824 BGB](https://www.gesetze-im-internet.de/bgb/__824.html) gives damages for
  careless false facts that hurt a business: show "unknown" rather than a doubtful "no" or "closed".
- **Allergens, gluten-free, halal.** The restaurant answers for its food information (Art. 8 of
  [Regulation 1169/2011](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32011R1169)), but
  § 823(1) BGB covers careless injury by anyone. So infer nothing from a dish name; show the site's
  words, the date and "ask before you order". `glutenFree` and `halal`
  (`packages/shared/src/ask.ts`) should never count as a met wish because of a website
  alone **[O]**.
- **People (GDPR).** A company's data isn't personal, a sole trader's name is. Basis: Art. 6(1)(f).
  Instead of writing to every owner we inform publicly (Art. 14(5)(b)) **[O]**. Objections: Art. 21.

## 4. ODbL and OSM

- **Beside OSM: collective.** The OSMF's
  [guideline](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Collective_Database_Guideline_Guideline)
  has our case: restaurant phone numbers linked to OSM by reference "are not subject to
  share-alike", as long as that property is all OSM or all non-OSM in the region.
- **Mixed: derivative.** "OSM's hours, else the website's" in one column or index is an ODbL
  Derivative Database, like our [Overture places](../data-sources/overture-places.md#licence), and
  so is a dump with OSM's names, positions or website links. § 4.6 then asks for the database, or
  for the changes or the method.
- **So** publish all facts under the ODbL and waive our own rights in them (CC0). Keep the quotes in
  a separate database, outside the dump: we can't license other people's text (§ 4.4 d) **[O]**.
- **For mappers.** The OSMF's
  [Licensing Working Group](https://osmfoundation.org/wiki/Licensing_Working_Group/Minutes/2023-08-14)
  (2023): "Copying the opening hours of a business from its own website is fine." On chains it
  noted: "Their location data is a database." Offer single facts with their link for a person to
  check. Bulk needs the [import guidelines](https://wiki.openstreetmap.org/wiki/Import/Guidelines).

## 5. Anthropic

- **Website text.** § 44b doesn't say on whose computer the copies are, so a processor fits **[O]**.
  [Commercial terms](https://www.anthropic.com/legal/commercial-terms): "Anthropic may not train
  models on Customer Content". Inputs are
  [deleted within 30 days](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data),
  flagged ones after up to 2 years.
- **User questions: roles.** We are the controller, Anthropic Ireland, Limited the processor, under
  the [DPA](https://www.anthropic.com/legal/data-processing-addendum) in the commercial terms.
- **Basis: opt-in consent** (Art. 6(1)(a)): our own rules answer without the model, so "necessary"
  is hard to argue. "Halal" or "gluten-free" can reveal religion or health, and indirect hints count
  ([C-184/20](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62020CJ0184)): make it
  *explicit* (Art. 9(2)(a)). The DPA lists special categories as "None", so ask people not to type
  any **[O]**.
- **TDDDG § 25** is about storing on or reading from the device, not about a question somebody
  sends. Remembering the choice in `localStorage` falls under its exception (2) no. 2 **[O]**.
- **USA.** Data
  [is stored in the US](https://privacy.claude.com/en/articles/7996890-where-are-your-servers-located-do-you-host-your-models-on-eu-servers).
  A
  [law firm](https://www.heuking.de/en/news-events/newsletter-articles/detail/anthropic-claude-in-the-enterprise-data-protection-and-compliance-requirements-for-the-use-of-generative-ai.html)
  (May 2026 **[C]**) says Anthropic has no Data Privacy Framework certificate; we didn't see the
  official register. So: the DPA's standard contractual clauses, and a short written transfer
  assessment.
- **In the app:** say that it is AI (Art. 50(1) AI Act) and can be wrong (commercial terms D.3).

**The privacy page must say** (six languages, German is binding): the question's text goes to
Anthropic Ireland, only after a yes, without IP address, position or saved places; why; the basis;
stored in the US under standard clauses; 30 days, flagged up to 2 years; no training; how to take
the yes back as easily (Art. 7(3)). A second section is for the website reader: what, why, opt-out.

## 6. How others do it

| Who | Why they may, as they say | Pace and opt-out |
|---|---|---|
| Google | takes "crawled web content (e.g., information from a business' official website)" ([help](https://support.google.com/business/answer/2721884?hl=en)), no legal reason given | robots.txt cached ~24 h, no `Crawl-delay`, honours `nosnippet` |
| Common Crawl | its terms of use | [FAQ](https://commoncrawl.org/faq): a "few seconds" apart, obeys `Crawl-delay`, slower at 429/5xx, opt-out list |
| All the Places | facts as CC0, no legal reason given | [settings](https://github.com/alltheplaces/alltheplaces/blob/master/locations/settings.py): 1 s, robots.txt on by default, weekly |
| Overture | partners' lists under open licences ([ours](../data-sources/overture-places.md)); how they collect them we didn't check | – |
| Apache Nutch | (software) | [defaults](https://github.com/apache/nutch/blob/master/conf/nutch-default.xml): 5 s, one request at a time, 30 days between visits |

Our pace is Nutch's. Bing's help page wasn't reachable.

## Ask a lawyer about

1. **Quotes and plain-language bans** while LAION is open, and whether extraction by a language
   model is "mining" at all. Abroad, other countries' law may apply to what users see.
2. **Liability for diet and "closed" facts.** A private operator is liable with everything they own:
   ask about insurance or a legal entity before the launch.
3. **The consent text and the US transfer** for questions that hint at health or religion.
