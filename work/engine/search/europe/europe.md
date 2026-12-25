
| country | questions | server: among the first five | pack | won | lost |
|---|---:|---:|---:|---:|---:|
| ES | 1436 | 90.5 % | 89.5 % | 34 | 49 |
| FR | 1472 | 90.4 % | 89.5 % | 23 | 36 |
| MD | 227 | 91.2 % | 90.3 % | 2 | 4 |
| PT | 526 | 90.3 % | 89.9 % | 7 | 9 |
| BG | 443 | 95.3 % | 95.0 % | 1 | 2 |
| CY | 15 | 93.3 % | 93.3 % | 1 | 1 |
| FI | 1350 | 95.1 % | 95.1 % | 0 | 0 |
| RO | 1113 | 92.5 % | 92.5 % | 11 | 11 |
| XK | 66 | 98.5 % | 98.5 % | 0 | 0 |
| IS | 223 | 93.7 % | 93.7 % | 1 | 1 |
| ME | 72 | 87.5 % | 87.5 % | 0 | 0 |
| SI | 118 | 97.5 % | 97.5 % | 0 | 0 |
| JE | 5 | 60.0 % | 60.0 % | 0 | 0 |
| AL | 175 | 94.9 % | 94.9 % | 0 | 0 |
| MK | 116 | 97.4 % | 97.4 % | 0 | 0 |
| LU | 24 | 100.0 % | 100.0 % | 0 | 0 |
| FO | 20 | 100.0 % | 100.0 % | 0 | 0 |
| MT | 15 | 100.0 % | 100.0 % | 0 | 0 |
| GR | 634 | 90.7 % | 91.0 % | 7 | 5 |
| CH | 293 | 90.8 % | 91.1 % | 3 | 2 |
| NL | 247 | 93.9 % | 94.3 % | 1 | 0 |
| LT | 540 | 93.9 % | 94.4 % | 8 | 5 |
| IT | 1398 | 95.0 % | 95.6 % | 20 | 12 |
| GB | 928 | 88.8 % | 89.4 % | 20 | 14 |
| BE | 257 | 94.2 % | 94.9 % | 2 | 0 |
| NO | 1312 | 94.0 % | 94.9 % | 13 | 1 |
| HU | 556 | 92.6 % | 93.7 % | 10 | 4 |
| DE | 1486 | 95.6 % | 96.7 % | 21 | 4 |
| RS | 431 | 92.1 % | 94.0 % | 12 | 4 |
| EE | 474 | 85.2 % | 87.1 % | 12 | 3 |
| HR | 503 | 94.2 % | 96.2 % | 10 | 0 |
| CZ | 596 | 93.0 % | 95.0 % | 18 | 6 |
| AT | 574 | 92.5 % | 94.8 % | 15 | 2 |
| PL | 1432 | 89.5 % | 91.9 % | 42 | 8 |
| BA | 272 | 85.3 % | 88.2 % | 8 | 0 |
| DK | 573 | 90.8 % | 93.7 % | 18 | 1 |
| SK | 321 | 91.9 % | 95.0 % | 10 | 0 |
| LV | 452 | 87.8 % | 92.0 % | 23 | 4 |
| IE | 455 | 82.9 % | 87.7 % | 22 | 0 |
| SE | 1025 | 83.7 % | 91.2 % | 77 | 0 |

| kind | questions | server: among the first five | pack | won | lost |
|---|---:|---:|---:|---:|---:|
| name + town | 3192 | 98.9 % | 98.1 % | 2 | 27 |
| number first | 2204 | 98.0 % | 97.2 % | 3 | 20 |
| address | 2204 | 98.0 % | 97.5 % | 4 | 16 |
| a town from far away | 2935 | 92.9 % | 92.8 % | 2 | 5 |
| half a name near the map | 3122 | 89.2 % | 89.1 % | 11 | 14 |
| name near the map | 3192 | 96.7 % | 96.7 % | 0 | 0 |
| address, typo | 2204 | 86.7 % | 87.1 % | 74 | 65 |
| name + town, typo | 3122 | 74.8 % | 84.8 % | 356 | 41 |

all: 22175 questions, server 91.6 %, pack 92.8 %, won 452, lost 188; failed: 0
- PT, name + town, typo: "SO S11 Chaves": server SOS 11; pack nothing
- RO, name + town, typo: "MIGH OME Horezu": server MIG HOME | The Orme Academy | One High District; pack The Mighty One Hundred
- IT, half a name near the map: "Via Prati": server Via Prati | Via Prati | Via Prati; pack Via Prati | Via Prati | Via Prati
- HU, address, typo: "Árpá dutca 6 Istvándi": server Árpád utca | Árpád utca | Árpád utca; pack Árpa utca | Árpa utca | Árpa utca
- RS, name + town, typo: "ПетефиШ андора Општина Житиште": server Петефи Шандора | Петефи Шандора | Петефи Шандора; pack Петефи Шандора | Петефи Шандора | Петефи Шандора
- ES, address, typo: "Carretear Tp-7403 4 Porrera": server Carretera Tp-7403 | 7403 | 7403; pack 7403 | 7403
- ES, address, typo: "Carreter aSo-P-3106 9 Nolay": server 3106 | Carretera So-P-3106; pack 3106 | Carretera So-P-3003
- RO, name + town, typo: "Vf.U lies Suseni": server Vf. Ulies; pack nothing
- ES, name + town: "La Cal, Sigüenza": server La Cal | Castillo de la Riba de Santiuste | Calle Angel la Corte; pack Castillo de la Riba de Santiuste | Calle de la Alameda | Calle Angel la Corte
- GB, address, typo: "TheG rove 1-3 Chesterfield": server Poolsbrook Village Store | 1-3 The Grove | The Bathroom Shop; pack The ONE food-drink-play
- ES, number first: "2 Carretera Za-611 Toro": server Carretera Za-611 | Carretera Za-P-2106 | Carretera de la Estación; pack Carretera Za-P-2106 | Carretera Za-605 | Carretera Zamora
- ES, address, typo: "Carretear Za-611 2 Toro": server Carretera Za-611 | Carretera Za-605 | Carretera Za-633; pack Carretera Zamora | Carretera Medina de Rioseco | Carretera de la Estación
- FR, half a name near the map: "Rue de la Ma": server Rue de la Mairie | Rue de la Margelle | Rue de la Marne; pack Rue de la Mairie | Rue de la Mairie | Rue de la Machère
- PL, name + town, typo: "Tankstelel mit Shop Budoradz": server Tankstelle mit Shop | Coop Pronto Shop mit Tankstelle | Coop Pronto Shop mit Tankstelle Niederbipp; pack Coop Pronto Shop mit Tankstelle
- PL, name + town: "Tankstelle mit Shop, Budoradz": server Tankstelle mit Shop; pack nothing
- FR, name + town, typo: "Impass edu Fond Le Monastier-sur-Gazeille": server Impasse du Fond | Impasse du Ruisseau | Impasse du Bief; pack nothing
- FR, address, typo: "Impass edu Fond 2 Le Monastier-sur-Gazeille": server Impasse du Fond; pack nothing
- FR, number first: "78 Boulevard de la Tara La Plaine-sur-Mer": server Boulevard de la Tara | Boulevard de la Tara; pack nothing
- FR, address: "Boulevard de la Tara 78, La Plaine-sur-Mer": server Boulevard de la Tara | Boulevard de la Tara; pack nothing
- RO, half a name near the map: "Strada V": server Strada Văii | Strada Vișinului | Strada Viilor; pack Strada Văii | Strada Vale | Strada Veronica Micle
- ES, address, typo: "Carretear Cr-613 3 Torrenueva": server Carretera Cr-613 | Carretera Cr-611 | Carretera Cr-6111; pack Carretera Torrenueva | Carretera de Torrenueva
- NO, name + town: "Lona, Vennesla": server Lona | Lona | Lona; pack Lona | Lona | Lona
- ES, address, typo: "Carretear Zp-2105 20 Valmadrid": server Carretera Zp-2105 | 2105 | LV-2105; pack 2105 | 2105 | LV-2105
- PT, address, typo: "EN3 24 900 Azinhal": server 900 | 900 | Alves Bandeira; pack 900 | 900 | 900 41
- ES, address: "Carretera Lu-P-1412 1, Cervantes": server Carretera Lu-P-1412 | Carretera Lu-P-1401 | Carretera Lu-P-1402; pack Carretera Lu-P-1402 | Carretera Lu-P-1404 | Carretera Lu-P-1407
- ES, number first: "1 Carretera Lu-P-1412 Cervantes": server Carretera Lu-P-1412 | Carretera Lu-P-1401 | Carretera Lu-P-1402; pack Carretera Lu-P-1402 | Carretera Lu-P-1404 | Carretera Lu-P-1407
- ES, address, typo: "Carreter aLu-P-1412 1 Cervantes": server 1412 | 1412 | 1412; pack 1412 | 1412 | 1412
- PL, name + town, typo: "42 dojaz dpożarowy Popowo": server 42 dojazd pożarowy | Żużlówka - Dojazd pożarowy 42 | dojazd pożarowy 42; pack Żużlówka - Dojazd pożarowy 42 | Żużlówka - Dojazd pożarowy 42 | Dojazd pożarowy 42
- ES, address, typo: "Carretear Cv-459 6 Venta del Moro": server Carretera Cv-459 | Carretera Cv-452 | Carretera Cv-465; pack nothing
- GB, name + town, typo: "Stoney aLne Cross Mid Devon": server Stoney Lane Cross | Stoney Lane | Stone Lane; pack Stoney Lane Hill | Church Lane Cross | Fanny's Lane Cross
- ES, address, typo: "Calle vAellana 18 Torlengua": server Calle Avellana | Calle Vallado | Calle Llana; pack Calle Cuesta | Calle Escalera | Calle de la Iglesia
- ES, address, typo: "Carretear a-3100 16 Villanueva de Córdoba": server Carretera a-3100 | 3100 | 3100; pack 3100 | 3100 | 3100
- HU, address, typo: "Mez őutca 2 Ebergőc": server Mező utca | Méz utca | Kéz utca; pack Mező utca | Mező utca | Mező utca
- BG, address: "3 17, Главиница": server 17 | 3; pack 17
- BG, number first: "17 3 Главиница": server 17 | 3; pack 17
- ES, number first: "12 Carretera Cm-4202 Almodóvar del Campo": server Carretera Cm-4202 | Carretera Cm-4201 | Carretera de Puertollano; pack Carretera Cm-4201 | Carretera de Tirteafuera | Carretera de Puertollano
- ES, address, typo: "Carretear Cm-4202 12 Almodóvar del Campo": server Carretera Cm-4202 | 4202 | 4202; pack 4202 | 4202 | 4202
- FR, name + town, typo: "Impasse eds Acacias L'Isle-d'Espagnac": server Impasse des Acacias | Impasse des Acacias | Impasse des Colombes; pack nothing
- FR, address, typo: "Impasse eds Acacias 9 L'Isle-d'Espagnac": server Impasse des Acacias; pack Villa Guizot
- PL, address: "Ostrowie 34, Ostrowie": server Ostrowie | Ostrowiecka | Ostrowiecka; pack Ostrowiec | Ostrowiec | Ostrowiec
- PL, number first: "34 Ostrowie Ostrowie": server Ostrowie | Ostrowiecka | Ostrowiecka; pack Ostrowiec | Ostrowiec | Ostrowiec
- FR, address, typo: "Route d eBel-Air 4 La Chapelle-Bâton": server Route de Bel-Air; pack nothing
- DE, number first: "1 Sälen Busch Haina (Kloster)": server Sälen Busch; pack nothing
- LT, address, typo: "Mūšso g. 45 Laborai": server Mūšos g. | L'Ocarina Museo Laboratorio; pack nothing
- LV, name + town, typo: "Lamias Nāgelmuiža": server Laimas; pack nothing
- ES, address: "Carretera Sa-220 20, Cristóbal": server Carretera Sa-220 | Carretera Sa-214 | Carretera de San Cristóbal; pack Carretera de La Esperanza | Carretera de San Antonio | Carretera del Rosario
- ES, number first: "20 Carretera Sa-220 Cristóbal": server Carretera Sa-220 | Carretera de San Cristóbal | Carretera Poza; pack Carretera de La Esperanza | Carretera de San Antonio | Carretera del Rosario
- FR, half a name near the map: "Rue de S": server Rue de Semur | Rue de Semur | Rue de Saint-Euphrone; pack Rue de Saint-Euphrone | Rue de Semur | Rue de Saint-Andeux
- FR, address: "Rue du Cheval Blanc 5, Le Blanc": server Rue du Cheval Blanc | Rue du Cheval Blanc | Rue du Cheval Blanc; pack Rue du Douanier Rousseau | Rue du Cheval Blanc | Rue du Cheval Blanc
- RO, half a name near the map: "Pârâul": server Pârâul Cad Mare | Pârâul Cadul Mic | Pârâul Oltovani; pack Pârâul Cad Mare | Pârâul Cadul Mic | Pârâul Locul Scurt
- ES, address, typo: "Carretear a-3127 7 Castro del Río": server Carretera a-3127 | 3127 | 3127; pack 3127 | 3127 | 3127
- FR, name + town: "Le Tourne Bride, Saint-Aubin": server Le Tourne Bride; pack Le Tourne-Bride
- FR, address: "L’Ancien Presbytere 4, Saint-Aubin": server L’Ancien Presbytere | Rue de l'Ancien Presbytère; pack Presbytère de Saint-Aubin-de-Luigné
- FR, number first: "4 L’Ancien Presbytere Saint-Aubin": server L’Ancien Presbytere | Rue de l'Ancien Presbytère; pack Presbytère de Saint-Aubin-de-Luigné
- FR, address, typo: "L’AncienP resbytere 4 Saint-Aubin": server L’Ancien Presbytere | Rue de l'Ancien Presbytère | Ancien Presbytère de Saint-Chels; pack Presbytère de Saint-Aubin-de-Luigné
- LT, name + town: "A-2, Narbutai": server Narbutai | Narbutai | A-2; pack Narbutai | Narbutai | Narbutai
- ES, address, typo: "Carretear Va-610 9 Pollos": server Carretera Va-610 | Carretera del Villar; pack Carretera del Villar
- ES, address, typo: "Carretear Se-7104 16 Hornachuelos": server Carretera Se-7104 | 7104 | 7104 BB; pack 7104 | 7104-909 | 7104 BB
- FR, a town from far away: "La Haye": server The Hague | La Haye | La Haye; pack The Hague | La Haye | La Haye
- FR, name + town: "Église Saint-Barthélemy, Les Farges": server Église Saint-Barthélemy; pack Église Saint-Barthélémy | Église Saint-Barthélemy | Église Saint-Barthélemy
