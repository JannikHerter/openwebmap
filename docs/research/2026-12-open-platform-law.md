# The law around an open map platform (2026-12-24)

We want to offer two things to other websites: a **compatibility layer** (our own JavaScript
with the names and behaviour of the Google Maps JavaScript API, `google.maps.Map`, `Marker` …,
that draws with MapLibre and our OSM data) and **public APIs** (tiles, search, routing,
transit, places), free under fair use. This note looks at what the law, Google's terms and our
data licences say about that.

**This is not legal advice.** It was written by an AI agent that read the texts, for an owner
who isn't a lawyer. It shows where the ground is firm, where it is open, and what to ask a
lawyer. The points for the lawyer are in [a list of their
own](#ask-a-lawyer-before-going-public).

**Short answer:**

- **Rebuilding the API is on firm ground in the EU, if we never touch Google's code.** The
  directive says ideas behind interfaces aren't protected, and the EU's top court said in 2024
  that competitors may build their own implementation "in order to create compatible products".
  No EU court has decided the exact question (copying an API's names), so a rest of risk stays.
- **Google's terms bind its customers, not us**, as long as nobody who builds the layer uses a
  Google Maps key for it. Since July 2025 the terms for European customers no longer forbid
  re-creating Google's features or using a non-Google map next to Google's services.
- **The name is the bigger risk than the code.** "Compatible with the Google Maps JavaScript
  API" is fine. "Google Maps clone", Google's pin, or a domain with "gmaps" in it isn't.
- **Not all our data may go to other people's sites.** Swiss charging data, weather warnings
  and the Autobahn closures have to stay out of the public API for now.
- **The script other sites include should not be AGPL.** Give the SDK and the layer a
  permissive licence, and keep the server and the web app AGPL.
- **Amazon has shipped the same idea** since 2024: a script that defines `google.maps` and
  draws with MapLibre. We found no sign that Google acted against it.

How sources are marked: **[P]** the primary source itself was read (law, judgment, terms,
licence, the project's own page). **[S]** only a secondary source was read (article, headnote,
search result). Everything was read on 2026-12-24. Sentences marked "our reading" are
conclusions of this note, not of a court.

## 1. Rebuilding an API

### EU law

[Directive 2009/24/EC](https://eur-lex.europa.eu/eli/dir/2009/24/oj) protects computer programs
[P].

| Rule | What it says | For us |
|---|---|---|
| Art. 1(2) | "Ideas and principles which underlie any element of a computer program, including those which underlie its interfaces, are not protected by copyright under this Directive." | The base of everything here. The *expression* (the code text) is protected, the idea isn't |
| Art. 5(3) | Whoever may use a copy may "observe, study or test the functioning of the program" to find out its ideas, while running it as they are allowed to | Watching from outside is allowed to a lawful user. We don't even need it |
| Art. 6 | Decompiling only if "indispensable" for interoperability and the information "has not previously been readily available" | **Doesn't help us.** Google documents its API, so there is no need, and so no right, to decompile its script |
| Art. 8 | Contract terms against art. 5(3) or 6 are "null and void" | Google can't forbid studying by contract, but art. 8 also leaves trade marks, unfair competition and contract law untouched |

The judgments of the Court of Justice (CJEU):

- **SAS Institute,
  [C-406/10](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62010CJ0406) (2012)**
  [P]. A company rebuilt SAS's software without seeing its source code. Functionality, the
  programming language and the file formats aren't protected as a computer program (para 39).
  Otherwise one could "monopolise ideas, to the detriment of technological progress" (para 40).
  Two warnings: copying parts of the *source code* that define a language or format would
  infringe (para 43), and copying the *manual* can: single keywords and options aren't
  protected, but their choice, sequence and combination in a text may be (paras 63–70).
- **BSA, [C-393/09](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62009CJ0393)
  (2010)** [P]. The look of a program (its graphical interface) isn't protected as a program,
  but can be protected as an ordinary work "if it is its author's own intellectual creation"
  (para 46). So: rebuild the functions, not the design.
- **Top System,
  [C-13/20](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62020CJ0013) (2021)**
  [P]. Decompiling is copying, and needs an exception. Repairing bugs is one, building a
  competing product isn't.
- **Sony v Datel,
  [C-159/23](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62023CJ0159) (17 October
  2024)** [P]. The strongest sentence for us (para 48): competitors are free, once they find
  out by "independent analysis which ideas, rules or principles are being used, to create their
  own implementation of them in order to create compatible products. They may, moreover, build
  on the identical idea, but may not use the same expression".

### Germany

German law says the same. § 69a(2) UrhG: "Ideen und Grundsätze, die einem Element eines
Computerprogramms zugrunde liegen, einschließlich der den Schnittstellen zugrundeliegenden
Ideen und Grundsätze, sind nicht geschützt" ([§
69a](https://www.gesetze-im-internet.de/urhg/__69a.html)) [P]. [§
69d(3)](https://www.gesetze-im-internet.de/urhg/__69d.html) allows observing and testing, [§
69e](https://www.gesetze-im-internet.de/urhg/__69e.html) narrowly allows decompiling, and [§
69g(2)](https://www.gesetze-im-internet.de/urhg/__69g.html) makes contract terms against these
rights void [P]. The Federal Court of Justice (BGH) followed the CJEU in the Datel case: no
infringement as long as the program's source or object code isn't changed ([31 July 2025, I ZR
157/21](https://rewis.io/urteile/urteil/y7w-31-07-2025-i-zr-15721/)) [P].

### United States

[Google v. Oracle](https://www.supremecourt.gov/opinions/20pdf/18-956_d18f.pdf) (2021) [P]:
Google itself had copied about 11,500 lines of Java's API declarations for Android, and won.
Its copying, "taking only what was needed to allow users to put their accrued talents to work
in a new and transformative program", was "a fair use of that material as a matter of law".
Enforcing the copyright would make the declarations "a lock limiting the future creativity of
new programs".

What the court left open:

- Whether API declarations are protected at all: it assumed so "purely for argument's sake".
- How a **direct substitute on the same platform** fares. Android was a new platform (phones).
  Our layer replaces Google's product on the same websites. That makes "transformative" harder
  to argue.

### What stays open

We found no CJEU or BGH decision on copying an API's names and signatures as such. An argument
against us remains: the *selection and arrangement* of a large API could be a work under
general copyright law (SAS leaves that door open in paras 45 and 67). German commentary says
interfaces can be protected in single cases, but are mostly dictated by technical needs
([Herrmann](https://caroline-herrmann.com/schutzumfang-software/),
[Linux-Magazin](https://www.linux-magazin.de/ausgaben/2014/09/recht/2/)) [S].

In our case that argument is weak, because Google gave the complete list of names away itself
under permissive licences (next table).

### Which sources we may work from

| Source | Licence | Use it? |
|---|---|---|
| [`@types/google.maps`](https://www.npmjs.com/package/@types/google.maps) 3.67.1, all names, parameters and types | **MIT** [P]. Generated from Google's own [js-types](https://github.com/googlemaps/js-types), which is **Apache-2.0** [P] | **Yes, the main source.** Keep the licence notice if parts of it end up in our code |
| [API documentation](https://developers.google.com/maps/documentation/javascript/reference/map) | Page footer: content under **CC BY 4.0**, "and code samples are licensed under the Apache 2.0 License", "except as otherwise noted" [P] | **Yes.** Read it, build from it. Quote or adapt text only with the credit from [Google's site policies](https://developers.google.com/terms/site-policies). Better: write our own texts |
| Google's open code: [js-samples](https://github.com/googlemaps/js-samples), [js-api-loader](https://github.com/googlemaps/js-api-loader), [js-markerclusterer](https://github.com/googlemaps/js-markerclusterer) | **Apache-2.0** [P] | **Yes**, with notice. Good as test cases |
| Images, icons and videos in the docs, trade marks | Excluded from the docs' licence [P] | **No** |
| Public websites and open-source projects that use the API | Theirs | Look at *which* calls they make. Don't copy their code into tests without a licence |
| Google's map script, minified or not | No licence, and its terms forbid reverse engineering | **Never open, load, format or decompile it** |
| Behaviour measured with a key | You are a customer then ([section 2](#2-googles-terms)) | **No.** If the docs don't say how something behaves, decide it ourselves and document it |
| Google's tiles, pins, cursors, map styles, place data | Protected, contract only | **Never** |

Facts in the docs can be used without any licence. CC BY itself says that it doesn't restrict a
use "that could lawfully be made without permission" ([§
8(a)](https://creativecommons.org/licenses/by/4.0/legalcode.en)) [P].

**Write down where knowledge comes from.** A short file in the layer's package that says "built
from these sources, nobody loaded or read Google's script" costs nothing today and is the best
evidence later. Sony v Datel protects *independent* work, so we should be able to show ours is.
AI agents need the same rule, and one more: if an agent "remembers" Google's code, it must not
write it down.

## 2. Google's terms

### Which terms exist

| Terms | Who is bound |
|---|---|
| [Google Maps Platform Terms](https://cloud.google.com/maps-platform/terms) (global, changed 26 August 2026) [P] | "the entity or person agreeing to these terms": customers with a billing address outside the EEA |
| [EEA Terms](https://cloud.google.com/terms/maps-platform/eea) (since 8 July 2025, changed 26 August 2026) [P] and [EEA service terms](https://cloud.google.com/terms/maps-platform/eea/maps-service-terms) (16 December 2026) [P] | Customers whose "billing account address is in the European Economic Area" |
| [Google APIs Terms](https://developers.google.com/terms) [P] | Whoever accesses Google's APIs |
| [Google Developers site terms](https://developers.google.com/terms/site-terms) [P] and [Google's general terms](https://policies.google.com/terms?gl=de) [P] | According to the text, everyone who uses the site |

A contract binds the people who made it. **Our layer never calls a Google service, so nobody
becomes Google's customer by using it.**

### What changed in Europe

| Rule | Global terms | EEA terms |
|---|---|---|
| Re-creating Google's features | Forbidden (3.2.3 (d)): no use of the services "to create a product or service with features that are substantially similar" | **Gone**, except for previews ("Pre-GA Offerings") |
| Use "with or near a non-Google Map" | Forbidden (3.2.3 (e)), and so is linking a Google map to a non-Google one | **Gone**, except for previews. But addresses and place details from Google's web services may not be shown with *any* map, only coordinates and place IDs |
| Reverse engineering | Forbidden (3.2.1), except where the law says it can't be | Same (3.3.1) |
| Scraping, storing content | Forbidden, with short lists of exceptions | Same (3.3.2) |
| Publishing comparisons ("comparative or compatibility testing") | Allowed, but all details to repeat the test must be published, and Google may test the customer's products and publish that (3.2.4) | Same (6.5) |

Google names the reason for the two dropped rules in its [EEA questions and
answers](https://developers.google.com/maps/comms/eea/faq) [P]: it had to change its terms. The
German cartel office [made its commitments binding on 9 April
2025](https://www.bundeskartellamt.de/SharedDocs/Meldung/EN/Pressemitteilungen/2025/04_09_2025_GAS_GMP.html)
[P]: "map content provided by Google may also be displayed on third-party maps, such as
OpenStreetMap maps". That makes it awkward for Google to attack interoperability in Germany. It
isn't a permission for us.

### A site that switches to us

- **It may simply stop.** We found no clause that forbids using another provider. An EEA
  customer can stop at any time and end the contract with 30 days' notice (9.4) [P].
- **It can't take Google's data along.** Content may be stored only within the exceptions
  (3.3.2), and has to be deleted when the contract ends (9.6). Addresses that Google geocoded
  have to be geocoded again from the site's own address list, **never converted from Google's
  answers**. Our migration guide has to say this. Google's place IDs mean nothing in our data
  anyway.
- **Both side by side:** fine for EEA customers (our reading), with the limit on addresses and
  place details above. A customer outside the EEA has the "with or near a non-Google Map" rule:
  even a page with both maps is risky for *them*. The guide should say: "Outside the EEA, don't
  show both on one page. Check your contract."
- **Testing both and publishing the result** triggers the rule on comparisons.

### What the owner risks

- **Only a Google account (Gmail, Android, YouTube):** Google's general terms. They forbid
  reverse engineering "to extract trade secrets or other proprietary information, except as
  allowed by applicable law". Rebuilding from public docs isn't that (our reading). For people
  in the EEA their own country's law and courts apply.
- **A Maps Platform account:** then the owner is a customer. The EEA terms have no ban on
  re-creating, but the ban on reverse engineering stays and survives the end of the contract
  (16.13), with California law and courts (16.11). The realistic consequence is a closed
  account, the bad one a claim for breach of contract. A Google account that also runs the Play
  Store listing or the mail is worth protecting.
- **The Google APIs Terms (§ 4a)** forbid offering an "API Client that functions substantially
  the same as the APIs". An API Client is something that *accesses* Google's APIs. Ours
  doesn't. Still a reason not to accept these terms in the project's name.

So: **nobody who works on the layer uses a Maps Platform key for it**, not even for a "quick
check how Google does it". If a key exists, don't use it here. If a customer sends a bug report
"Google does X", take the description, not a recording of Google's traffic or script.

### Does reading the docs bind you?

The site terms claim it: "By using Google Developers … you agree to be bound". Whether merely
reading a page makes a contract is doubtful in German law, and we found no judgment on this
site (open). It matters little: the same pages give the text away under CC BY 4.0, and § 69g(2)
UrhG makes a ban on observing and studying void.

## 3. Names, look and unfair competition

### What the rules say

- **Naming a trade mark to say what something works with is allowed.** [Art. 14(1)(c) of the EU
  trade mark regulation](https://eur-lex.europa.eu/eli/reg/2017/1001/oj) and [§ 23
  MarkenG](https://www.gesetze-im-internet.de/markeng/__23.html) allow it for "identifying or
  referring to goods or services as those of the proprietor", in particular to show "the
  intended purpose of a product", but only "in accordance with honest practices" [P].
- **Gillette, [C-228/03](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62003CJ0228)
  (2005)** [P]: razor blades sold as "compatible" with Gillette handles. It is **not** honest
  if it gives "the impression that there is a commercial connection", takes "unfair advantage"
  of the mark's reputation, discredits it, or "presents its product as an imitation or
  replica".
- **Audi, [C-334/22](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62022CJ0334)
  (2024)** [P]: the exception doesn't cover building the mark's *shape* into your own product.
  So no Google pin and no logo.
- **L'Oréal v Bellure,
  [C-487/07](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62007CJ0487) (2009)**
  [P] and [§ 6(2) Nr. 6 UWG](https://www.gesetze-im-internet.de/uwg_2004/__6.html) [P]:
  comparing is allowed, presenting your product "als Imitation oder Nachahmung" of a branded
  one isn't. Saying it indirectly counts too.
- **[§ 4 Nr. 3 UWG](https://www.gesetze-im-internet.de/uwg_2004/__4.html)** [P]: imitating is
  unfair if it deceives about the origin, exploits the reputation, or uses knowledge obtained
  dishonestly. The BGH accepts compatible competing products as long as avoidable confusion is
  avoided ([24 January 2013, I ZR 136/11,
  "Regalsystem"](https://rewis.io/urteile/urteil/yno-24-01-2013-i-zr-13611/)) [P]. Copying a
  design nearly one to one is normally not justified.
- **[§ 5 UWG](https://www.gesetze-im-internet.de/uwg_2004/__5.html)** [P]: no misleading
  claims. "100 % compatible" is one, if it isn't true.

Trade mark law and the UWG only apply "im geschäftlichen Verkehr", roughly: in business. A free
hobby project may fall outside, but don't build on that: we offer a service to businesses and
compete with a business.

### `google` in the code

The layer has to define `google.maps`, or existing sites break. Our reading: visitors never see
it, it is a technical name and not a sign of origin, and there is no other way to be
compatible. **No court has decided this.** What speaks for it: others do it in the open.
hCaptcha offers ["API-compatible"](https://docs.hcaptcha.com/switch) use for reCAPTCHA [P],
Cloudflare's Turnstile [registers itself as
`grecaptcha`](https://developers.cloudflare.com/turnstile/migration/recaptcha/) [P], Amazon
defines `window.google` ([section 7](#7-who-has-done-this-before)).

What is different: hidden words that should attract search engines. The BGH held a foreign name
in meta tags to be an infringement ("Impuls", I ZR 183/03, 2006,
[headnote](https://dejure.org/dienste/vernetzung/rechtsprechung?Text=I%20ZR%20183/03)) [S]. So
no "Google Maps" in keywords or ads.

Define only `google.maps`, and only if the page has no `google.maps` yet. Other scripts of the
site may use `google` for sign-in or ads.

### Wording and naming

| Use | Avoid |
|---|---|
| "Compatible with the Google Maps JavaScript API", with a list of the supported parts | "Google Maps clone", "replica", "copy", "imitation" |
| "Works with code written for the Google Maps JavaScript API" | "Free Google Maps", "open Google Maps", "the better Google Maps" |
| "Switch from the Google Maps JavaScript API: what works, what doesn't" | "Drop-in replacement, 100 % compatible" while parts are missing |
| "OpenWebMap, an open map based on OpenStreetMap" as the headline | "Google" as the biggest or first word on the page |
| Paths and packages like `/compat/v1/maps.js`, `@openwebmap/compat` | Domains, packages or files with `google`, `gmaps`, or that look like `maps.googleapis.com` |
| Own pin, own colours, own controls, the credit "OpenWebMap · © OpenStreetMap" on the map | Google's pin shape, Street View's yellow figure, its button design, its logo, its map colours |

About the look: BSA leaves room for copyright in an interface, and the UWG for confusion. A
zoom button with + and − is nobody's. The *exact* set of shapes, colours and positions together
is the risk. The red teardrop pin is protected by a US design patent, says
[Wikipedia](https://en.wikipedia.org/wiki/Google_Maps_pin) [S]. It may have expired by now, and
we didn't search the EU registers, so treat the pin as protected. Positions like
`google.maps.ControlPosition` are function, and fine.

### Is a disclaimer needed?

We found no law that demands one, and it doesn't heal a misleading name. But courts look at the
overall impression, and Gillette asks about a "commercial connection", so it helps a lot. Put
it on the layer's page, in its README and in the docs, not on every map:

> OpenWebMap is not affiliated with, endorsed by or sponsored by Google. Google Maps is a
> trademark of Google LLC.

A site that uses the layer doesn't need it, but it must keep the map's credit line. Google's
[own rules for its
marks](https://partnermarketinghub.withgoogle.com/brands/google/trademarks-and-terms/trademark-guidelines-for-proper-usage/)
[P] aren't law, but they show what it objects to: changed or combined marks, a mark as the most
prominent element, an implied partnership.

## 4. Data licences on other people's sites

### OpenStreetMap (ODbL)

- **The credit on the map is a must, also on third-party sites.** The [Attribution
  Guidelines](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines) [P] want it in a
  corner of the map with a link to openstreetmap.org/copyright. It may fold up after five
  seconds or when the visitor moves the map. The SDK should show it by default, and the terms
  must forbid removing it.
- **Search results too:** "Geocoders that use OpenStreetMap data must credit OpenStreetMap",
  and so must applications that use such a geocoder (same page) [P]. Our API should send the
  credit with each answer.
- **A site may store single search results** next to its own data without opening its database:
  the [Geocoding
  Guideline](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Geocoding_-_Guideline)
  [P] calls single results insubstantial. That is better than Google's terms and worth
  advertising. The limit: whoever collects all or most features of a kind in a town or a larger
  area by geocoding builds a derivative database, which falls under the ODbL.
- **Pictures or database?** A map image is a "Produced Work": credit it, nothing more (ODbL [§
  4.3, 4.5](https://opendatacommons.org/licenses/odbl/1-0/)) [P]. Vector tiles contain the data
  itself, so we treat them as a database under the ODbL (our reading; the
  [guideline](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Produced_Work_-_Guideline)
  only draws the line at works made for extracting the data) [P].
- **Our terms may limit the service, not the data.** ODbL § 4.8 forbids further restrictions on
  the data [P]. "At most N requests a day" is fine. "You may not reuse the results elsewhere"
  isn't.
- **Our search index is an ODbL database** with Overture and address registers in it
  ([overture-places.md](../data-sources/overture-places.md)). A public geocoder is public use,
  so its method must stay public. It is: this repository.

### Fine on other sites, if the credit travels along

| Data | Licence | What the API and SDK must do |
|---|---|---|
| Overture places ([docs](../data-sources/overture-places.md)) | CDLA-Permissive-2.0, Apache-2.0, CC0 | Credit "Overture Maps Foundation" on the map, the source per place, keep the Foursquare notice linked |
| Address registers ([docs](../data-sources/addresses.md)) | CC BY, dl-de, OGD terms | A link to our credits page next to search results |
| Timetables ([docs](../data-sources/transit.md)) | CC0, CC BY, ODbL (France), Swiss terms. German *alerts* are CC BY-SA | A credit per answer, and the credits page. It stays our work to keep the sources apart |
| Traffic, except the Autobahn ([docs](../data-sources/traffic.md)) | NDW terms, CC0, CC BY, dl-de, Licence Ouverte, Flemish licence, ODbL (Rennes) | Name the source per event, keep "Daten bearbeitet" where dl-de asks for it |
| Charging in Germany and Belgium ([docs](../data-sources/charging.md)) | CC0, CC BY, dl-de per source | Per-item credit, as our cards have |
| Photos, Wikipedia and Wikivoyage texts, Mangrove reviews ([docs](../data-sources/places.md)) | CC BY-SA or CC BY **per item** | Author, licence and link must be part of each item in the API, and the terms must oblige the site to show them. Whoever changes a CC BY-SA text has to share it alike |
| Forecast and radar of DWD, OPERA ([docs](../data-sources/weather.md)) | CC BY 4.0 | Credit line |

**The common problem: today our apps show the credits, an API can't.** Each answer needs an
`attribution` field, the SDK has to display it, and the terms have to say "show it".

### Problem sources

| Source | Problem | What to do |
|---|---|---|
| **Swiss charging stations** (SFOE/BFE) | "Use for commercial purposes requires permission of the data owner" ([opendata.swiss](https://opendata.swiss/en/terms-of-use)) [P]. We are non-commercial, a shop with our map isn't | **Leave out** of API and SDK until the SFOE agrees in writing |
| **Weather warnings** (MeteoAlarm) | CC BY plus conditions: complete text, time of issue, at most 10 minutes late, a fixed disclaimer ([docs](../data-sources/weather.md#meteoalarm)). We can't guarantee that on other sites | **Leave out**, or offer only as a finished widget of ours |
| **Autobahn closures** | No formal licence ([ADR 0010](../decisions/0010-autobahn-traffic-feed.md)). In our app a bearable risk, passing on raw data is a bigger one | **Leave the events out** of the API until they come from Mobilithek. Whether routes may use them: ask |
| **Aerial images**, all publishers | The licences allow other sites, also commercial ones. The *services* have limits, and all requests come from our server: swisstopo's fair use is about [20,000 users a day](https://www.geo.admin.ch/en/general-terms-of-use-fsdi) per web application [P], Wallonia wants no "disproportionate use", IGN limits requests ([docs](../data-sources/imagery.md)) | **Not in the first public version.** Later only with our cache in front, a limit per site, the publisher's credit line, and a mail to swisstopo and SPW before |
| **Swiss aerial images** | Contain "material © (2016-2018) Planet. All rights reserved" (the large lakes) | Keep the line in the credit. Ask swisstopo if other sites may show it |
| **Hamburg, special years** | 2023 without leaves (Maxar) and 2022 with leaves (Pléiades) have closed licences | Never offer a choice of years. The default is fine |
| **MET Norway forecast** | [Below 20 requests a second](https://api.met.no/doc/TermsOfService) for the whole application, all users together [P] | Fine behind our cache. Leave it out if API use grows |
| **Swiss timetables** | Data must be kept as fresh as the source, and opentransportdata.swiss cited ([terms](https://opentransportdata.swiss/en/terms-of-use/)) [P] | OK as long as our daily import runs |
| **Czech roads** (ŘSD, planned) | Raw data may be passed on only with written consent ([licence-requests.md](../data-sources/licence-requests.md)) | Read again before it goes into an API |
| **Everything still off** (Saarland images, Spain's DGT, codes-only warning areas …) | No answer yet | Stays off. **Ask new publishers for the API case too**, not only for "our app" |

One sentence to add to every request for a licence: "May websites of third parties, including
commercial ones, show this data through our public interface?"

## 5. Our own licence

### What AGPL would ask of a site

Our code is AGPL-3.0-only. Two different cases:

- **A site calls our API or frames `/embed`:** nothing. It uses a service, it doesn't
  distribute our program (our reading).
- **A site includes or bundles our JavaScript:** its visitors get a copy of the program. The
  [GPL FAQ](https://www.gnu.org/licenses/gpl-faq.html) says JavaScript sent to visitors is
  distributed, so its source must be offered. It also says that parts that "make function calls
  to each other and share data structures" form "a single combined program" [P, read in the Web
  Archive]. By that view, a shop's own map code could fall under the AGPL. Whether a German
  court would agree is open. **Companies won't wait for the answer, many ban AGPL code
  outright.**

The network rule in § 13 AGPL only binds whoever *modifies* the program
([LICENSE](../../LICENSE)) [P].

### What comparable projects do

| Project | Licence of the part sites include |
|---|---|
| [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) | BSD-3-Clause [P] |
| [OpenLayers](https://github.com/openlayers/openlayers), [Leaflet](https://github.com/Leaflet/Leaflet) | BSD-2-Clause [P] |
| [PMTiles, Protomaps basemaps](https://github.com/protomaps) | BSD-3-Clause [P] |
| [Amazon's migration SDK](https://github.com/aws-geospatial/amazon-location-migration) | Apache-2.0 [P] |
| [Plausible Analytics](https://github.com/plausible/analytics) | Server AGPL, script MIT: "To avoid issues with AGPL virality, we've released the JavaScript tracker which gets included on your website under the MIT license" [P] |
| Mapbox GL JS | BSD until v1. Since December 2020 (v2) Mapbox's own terms, only with a Mapbox account [P]. That is why MapLibre exists |

Plausible is our exact case. Mapbox shows what sites fear: a licence that changes under them.

### Recommendation

- **SDK and compatibility layer: a permissive licence.** Apache-2.0 is our first choice: it
  includes a patent licence, it says that no trade mark rights are given, and Google's samples
  and types (Apache-2.0, MIT) fit into it. BSD-3-Clause, like MapLibre, is as good for sites.
- **Server, web app, Android app: stay AGPL-3.0.**
- **The layer must not import AGPL code.** `@openwebmap/shared`, the map style in
  `apps/web/src/map/basemap` and the rest of the web app are AGPL. What the layer needs has to
  move into a package with the permissive licence. The style as a JSON file that the SDK loads
  from our server isn't part of the SDK's code, but give it a clear licence too.
- **Not yet right:** the draft `packages/compat/package.json` of today says `AGPL-3.0-only` and
  depends on `@openwebmap/shared`.

### Who may relicense

Whoever holds the copyright. `git shortlog -sne origin/main` shows only spellings of the
owner's own name, so **the owner can do it alone, today**. Three notes:

- With the first outside contribution this ends for that code. Decide **before** accepting pull
  requests to the SDK.
- Code from others keeps its licence: MapLibre (BSD) and the ported Plus Codes (Apache-2.0,
  [plus-codes.md](../data-sources/plus-codes.md)). A notices file has to ship with the bundle.
- Whether purely AI-written code has any copyright is open. If it doesn't, nobody can be
  stopped from copying it, but nobody else owns it either. That hurts the AGPL part more than
  the SDK.

## 6. Duties of a free API provider

### Data protection (GDPR)

When a site includes our map, its visitors' browsers send us their IP address.

- **An IP address is personal data** if we have legal means to find the person ([Breyer,
  C-582/14](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62014CJ0582)) [P]. How
  far that goes if *only a third party* could do it is before the CJEU ([BGH, VI ZR
  258/24](https://curia.europa.eu/site/upload/docs/application/pdf/2026-02/vi_zr_258-24.pdf),
  28 August 2025) [P]. We found no answer yet. Assume it is personal data.
- **We are a controller of our own, not the site's processor** (our reading). OpenFreeMap, a
  free tile service, sees it the same way: "we are an independent controller … so there is no
  data processing agreement (Art. 28 GDPR) for the public service" ([privacy
  policy](https://openfreemap.org/privacy/)) [P]. We decide how the service runs and take no
  orders from the site. So **no processing contract is needed or offered**. Some sites will ask
  for one: have an answer ready.
- **The site shares responsibility for the transfer.** The CJEU decided this for Facebook's
  Like button ([Fashion ID,
  C-40/17](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62017CJ0040)) [P]: whoever
  embeds it is jointly responsible for collecting and passing on the data, not for what happens
  later. Both need a legitimate interest, the site must inform its visitors, and it must get
  the consent if one is needed. Whether our case also needs an arrangement under art. 26 GDPR
  is open.
- **The Google Fonts judgment** ([LG München I, 3 O
  17493/20](https://www.gesetze-bayern.de/Content/Document/Y-300-Z-GRURRS-B-2022-N-612?hl=true),
  20 January 2022) [P]: €100 for one visitor, because a site passed on the IP address without
  consent although it could have hosted the fonts itself. The same argument can be made against
  a site that embeds our map. What makes our case better: one server in Germany, no transfer to
  the US, no profile, no log. What makes it worse: MapLibre can be self-hosted. **So no promise
  like "no consent needed".** Say what we do, and let the site decide.

What we need to build and write:

1. **No cookies, no `localStorage`, no fingerprint in the SDK.** Then [§ 25
   TDDDG](https://www.gesetze-im-internet.de/ttdsg/__25.html) [P] (storing things on the
   visitor's device) isn't touched. `/embed` already works like that ([ADR
   0016](../decisions/0016-embeddable-map.md)).
2. **No access log**, as today. API keys would change that: counting per key is fine, but a key
   belongs to a person, so the privacy page has to cover it.
3. **Extend the privacy page.** It covers openwebmap.org and the Android app today, not
   visitors of other sites and not API users.
4. **A page for site owners** with a paragraph to copy into their privacy notice: who gets the
   IP address, what for, where the server is, that nothing is stored.
5. **Two ways out:** a "click to load the map" option in the SDK, and a guide to self-hosting.

### The other laws

| Law | Applies? | Why |
|---|---|---|
| **DSA**, [Regulation 2022/2065](https://eur-lex.europa.eu/eli/reg/2022/2065/oj) [P] | Mostly not | It is about content *that users provide*. Serving our own map isn't that. Shared lists and live location may be hosting: then a contact address, terms and a way to report content are needed (arts. 11, 12, 14, 16). Micro enterprises skip the reports (art. 15(2)) and the platform rules (art. 19) |
| **Imprint**, [§ 5 DDG](https://www.gesetze-im-internet.de/ddg/__5.html) [P] | Treat as yes | Meant for services "in der Regel gegen Entgelt". We have one. Link it from the API docs too |
| **NIS2**, [Directive 2022/2555](https://eur-lex.europa.eu/eli/dir/2022/2555/oj) [P] | No | From medium-sized companies up. The exceptions regardless of size (telecoms, DNS, trust services) don't fit us |
| **Cyber Resilience Act**, [Regulation 2024/2847](https://eur-lex.europa.eu/eli/reg/2024/2847/oj) [P] | No, **while we earn nothing** | Free software that is "not monetised" by its maker isn't a "commercial activity" (recital 18). The full rules start on 11 December 2027 |
| **Product liability**, [Directive 2024/2853](https://eur-lex.europa.eu/eli/dir/2024/2853/oj) [P], German [§ 2 ProdHaftG](https://www.gesetze-im-internet.de/prodhaftg_2026/__2.html) [P] | No, **while we earn nothing** | Free, open-source software "outside the course of a commercial activity" is excluded (art. 2(2)). Otherwise software is a product, and recital 17 names "traffic data in a navigation system" as an example of a covered service. For products sold after 9 December 2026 |

**Money changes three things at once**: the CRA, product liability and the Swiss charging data.
Paid plans, ads or sponsoring with something in return need a new look first. Whether plain
donations count isn't settled by the texts we read: ask.

### Liability for a free service

- Who *gives* something away is liable only for intent and gross negligence ([§ 521
  BGB](https://www.gesetze-im-internet.de/bgb/__521.html)), who *lends* for free too ([§ 599
  BGB](https://www.gesetze-im-internet.de/bgb/__599.html)) [P]. A free API is neither, and
  **whether these rules apply by analogy is disputed**.
- The BGH doesn't hand out this privilege freely. For favours without a contract, liability is
  limited only in exceptional cases ([26 April 2016, VI ZR
  467/15](https://lorenz.userweb.mwn.de/urteile/vizr467_15.htm)) [P].
- **"No liability whatsoever" is invalid.** Standard terms can't exclude liability for injury
  to life, body or health, or for gross negligence ([§ 309 Nr. 7
  BGB](https://www.gesetze-im-internet.de/bgb/__309.html)) [P], and nobody can exclude intent
  in advance ([§ 276(3) BGB](https://www.gesetze-im-internet.de/bgb/__276.html)) [P]. An
  invalid clause falls away completely, and then the full law applies. So don't copy the "AS
  IS" block of a US service.

### What the terms should say

One page, in German and English, German binding. A draft of the points, for a lawyer to check:

1. **Who and what:** the provider's name, and that the service is free and run by a private
   person.
2. **Fair use with numbers:** requests per second and per day and site, no bulk download, no
   mirror of the tiles, no systematic geocoding of whole towns. For more: self-host, or write
   to us. "Fair use" without numbers starts arguments.
3. **No promise:** no guaranteed availability, no support, data can be wrong or old. We may
   change, limit or stop the service. Promise a notice period only if we keep it (e.g. "we try
   to tell you 90 days ahead").
4. **We may block** a site that overloads the service or breaks the terms.
5. **Credits stay visible**, on the map and with search results, photos and texts.
6. **Not for emergencies** or anything where an error endangers people. Routes and closures
   don't replace the signs on the road.
7. **Liability:** full for intent, gross negligence, injury to life, body or health, and where
   the law demands it. For slight negligence only for essential duties, limited to the typical,
   foreseeable damage. Nothing more.
8. **Privacy:** link to the page for site owners.
9. **The data's licences stay as they are.** The terms limit the service, not the reuse of ODbL
   data.

## 7. Who has done this before

| Project | What it does | What happened |
|---|---|---|
| **[Amazon Location Migration SDK](https://github.com/aws-geospatial/amazon-location-migration)** (March 2024, active) [P] | Our idea: change the script address, it defines `window.google.maps` and draws with MapLibre. "The import is the only change you need to make in your client code" | We found no action by Google |
| [gmaps-shim](https://github.com/gdr-aislop/gmaps-shim) (September 2026) [P] | The same with MapLibre, very small, Apache-2.0, with a disclaimer | Nothing found |
| [microG](https://github.com/microg/GmsCore) [P] | Free rebuild of Google's Android services, the Maps API too | Exists for years, we found no lawsuit |
| hCaptcha, Cloudflare Turnstile (section 3) [P] | Take over reCAPTCHA's interface and global name | In open commercial use |
| [Mapstraction](https://github.com/mapstraction/mxn) (2009–2014) [P] | One neutral API for many map providers | Fell asleep. Nobody wants to learn a third API |
| [Azure Maps](https://learn.microsoft.com/en-us/azure/azure-maps/migrate-from-google-maps-web-app) [P], [Mapbox](https://docs.mapbox.com/help/tutorials/google-to-mapbox/) (page not readable for us) | Guides that map Google's classes to their own, and name Google openly | Normal practice |
| S3-compatible storage | Amazon's storage API, rebuilt by many. **Google itself** [offers it](https://docs.cloud.google.com/storage/docs/interoperability) [P] | An industry standard. A good argument against Google |
| Wine | Windows' API rebuilt since 1993, without looking at Microsoft's code | The model for "clean" sources. From general knowledge, no source checked for this note |

We found no "bing2google" tool, and no compatibility layer by HERE, TomTom, MapTiler, Stadia or
Geoapify. Some of their pages refused our requests, so this isn't proof.

**Has Google ever acted against one?** We found no case against a layer that uses its own data.
Two cases show what Google does react to:

- **Gaia (2006)**, a free client for Google Earth. It was reverse-engineered and loaded
  Google's images from Google's servers. Google asked politely for it to be taken down, because
  of the licences with its image suppliers, and the author did
  ([bit-tech](https://www.bit-tech.net/news/Google_shuts_down_Gaia/1/),
  [LWN](https://lwn.net/Articles/211185/)) [S].
- **SerpApi (2025–2026)**, which scraped Google's search results. Google sued in December 2025
  and dropped the case in December 2026
  ([SerpApi](https://serpapi.com/blog/google-v-serpapi-google-drops-its-lawsuit/), [Search
  Engine
  Roundtable](https://www.seroundtable.com/google-drops-lawsuit-against-serpapi-42792.html))
  [S].

Both used **Google's data and servers**. We use neither. That line must never blur: no proxy to
Google, no "bring your own Google key" mode, no import of Google results.

That nobody was sued doesn't prove that it is legal. Amazon can also pay for a lawsuit, we
can't.

## Do

1. Build only from `@types/google.maps`, the docs and Google's open samples, and keep a sources
   file in the package.
2. Put SDK and layer into packages under Apache-2.0 (or BSD-3-Clause) without AGPL imports,
   with a notices file, before the first outside contribution.
3. Use neutral names: `/compat/v1/maps.js`, `@openwebmap/compat`. Own pin, colours and
   controls.
4. Say "compatible with the Google Maps JavaScript API", list what works and what doesn't, and
   add the disclaimer to the layer's page and README.
5. Put `attribution` into every API answer, show it in the SDK, and oblige sites to keep it.
6. Give each data source a switch "may go to third parties", off by default.
7. Keep the SDK free of cookies, storage and logs. Extend the privacy page, add the page for
   site owners.
8. Publish short terms with numbers and a liability clause that holds in Germany.
9. Tell switching sites to geocode their addresses again, and to read their contract if they
   are outside the EEA.

## Don't

1. Don't load, open, format or decompile Google's script, and don't record its network traffic.
2. Don't use a Maps Platform key for this work, and don't accept its terms in the project's
   name.
3. Don't copy text from the docs without credit. Don't copy images or icons at all.
4. Don't write "clone", "replica", "free Google Maps" or "100 % compatible".
5. Don't use `google` or `gmaps` in a domain, package or file name, in keywords or in ads.
6. Don't imitate the pin, the logo, Street View's figure or the map's colours.
7. Don't pass on Swiss charging data, weather warnings, Autobahn events or, for now, aerial
   images.
8. Don't promise "GDPR-compliant, no consent needed", and don't write "no liability
   whatsoever".
9. Don't take money, ads or sponsoring for it before the points in section 6 were checked
   again.
10. Don't offer anything that fetches or stores Google's data.

## Ask a lawyer before going public

One appointment with a lawyer for IT and trade mark law should cover these, in this order:

1. **The layer itself:** copying the names and signatures from MIT/Apache sources, and defining
   `google.maps`. Is there a remaining claim under general copyright, trade mark law or § 4
   UWG?
2. **The page's wording and the pin**, with screenshots, and a search for the pin in the EU and
   German design and trade mark registers.
3. **The terms**, above all the liability clause, and whether §§ 521, 599 BGB apply to a free
   API.
4. **The data protection role:** controller of our own, or joint with the site? Is an
   arrangement under art. 26 needed, and does the text for site owners hold?
5. **A private person as provider:** the owner is liable with everything they own. Would a UG
   (small company), an association, or an insurance be better? This is the question with the
   biggest effect on the owner's life, and this note didn't research it.
6. **From when is it "commercial"?** Donations, sponsors, a paid plan (CRA, product liability,
   tax).
7. **The Autobahn closures** inside public routing answers.

**If a letter from a law firm comes:** don't sign anything, don't answer in a hurry, note the
deadline, and call a lawyer the same day. German warning letters (Abmahnungen) come with short
deadlines, and a signed declaration binds for years.

## Risks, ranked

"How bad" is for a private person. "How likely" is this note's estimate, not a measured number.

| # | Risk | How bad | How likely | What lowers it |
|---|---|---|---|---|
| 1 | Google objects to the name, the look or `google` in the code (letter, takedown at GitHub or npm) | High: costs, a stop of the layer | Low to medium, grows with success | Section 3. Amazon does it too |
| 2 | Someone is hurt or loses money after a wrong route or closure, and the owner is liable personally | Very high | Very low | Terms, "not for emergencies", insurance or a company |
| 3 | A publisher complains because its data shows up on commercial sites, or our server overloads its service | Medium: the source is lost for our own app too | **Medium to high** if we open everything | The switch per source, section 4 |
| 4 | Sites drop the OSM credit and it falls back on us | Medium: trust in the OSM community | High | Credit built into the SDK, terms, a friendly mail first |
| 5 | A copyright suit over the API's structure | Very high: such cases take years | Very low | MIT/Apache sources, the sources file. Withdraw the layer if it comes: the platform works without it |
| 6 | Data protection complaint against a site with our map, and questions to us | Medium | Low to medium | No logs, no storage, the texts for site owners |
| 7 | Google closes the owner's account for breaking the terms | Medium: mail, Play Store | Very low without a key | No key, no script |
| 8 | Companies avoid the SDK because of AGPL | Low legally, high for the goal | **Nearly certain** if nothing changes | Section 5 |
| 9 | Success costs more than the owner can pay | Medium | Medium | Limits with numbers, the right to stop |
| 10 | New rules hit us because money came in | High | Low, it is our own choice | Check before the first euro |

**Our reading of the whole:** the plan is defensible. The two things that make it so are cheap:
clean sources and an honest name. Build the layer so that it can be switched off alone, without
the APIs and the SDK. Then the worst case is losing a convenience, not the platform.

## What this note doesn't know

- No EU or German judgment on copying an API's names was found. It may exist.
- The EU and German registers for trade marks and designs weren't searched (pin, "Google
  Maps").
- "Impuls" was read as a headnote only, and Gaia and SerpApi through press and the parties'
  blogs.
- German commentaries on copyright and on §§ 521, 599 BGB sit behind paywalls. What they say
  here comes from free articles.
- Law outside the EU and the US (Switzerland and the UK, for example) wasn't checked. Swiss
  sites and data are part of our region.
- Patents weren't checked, neither Google's nor anyone's.
- Tax and social insurance weren't checked.
- Google changes its terms often. Read sections 1 and 2 again on the day before the launch.
