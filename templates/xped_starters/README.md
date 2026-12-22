# xPED Starters & AI-Agent Ontwerphandleiding

Deze map bevat kant-en-klare, direct importeerbare xPED-expedities (`.json`) voor zowel **live interactieve presentaties** als **zelfstandige e-learnings**. Ze worden ook rechtstreeks aangeboden in xPED Academy via **Nieuwe expeditie → Opzet** (`GET /api/academy/starters/<key>`).

Gebruik deze gids als **volledig handboek** wanneer een menselijke auteur of AI-agent een nieuwe xPED-pijneducatie of interactieve presentatie ontwerpt.

---

## 1. Kernregels voor Toon, Taal & Didactiek (VERPLICHT)

1. **Menselijk, helder Nederlands zonder AI-signalen:**
   - **GEEN em-dashes (`—`)** in teksten voor deelnemers of slides. Gebruik gewone punten, komma's of dubbele punten.
   - **GEEN onnatuurlijke middelpunt-opstapelingen (`·`)** in lopende zinnen.
   - **GEEN stopwoorden of "AI-voorzichtigheid"**: herhaal niet steeds woorden als *"veilige dit"*, *"veilige dat"*, *"zonder verwijt"*, of vijf *"maar..."*-disclaimers achter elkaar. Zeg gewoon helder, eerlijk en direct wat je wilt uitleggen.
   - **Begrijpelijke taal**: schrijf voor WIJ-teams op B1/A2-niveau (korte zinnen, geen jargon zonder uitleg). Over meedoen zeg je precies: *"Deelname is anoniem."* Gebruik het woord anoniem verder niet.
   - **Direct, zonder vulwoorden:** geen "rustig(e)" als vulwoord ("kleine, rustige stappen"), geen geruststelling ("dat is niet jouw schuld", "je kunt gerust...") en geen paren als "zwaarder / lichter". Gebruik de eigen woorden *Belasting* en *Belastbaarheid*.
   - **Eén boodschap per dia**, hoogstens ongeveer 45 woorden lopende tekst. De spreker vertelt de rest (spreeknotities).
2. **Conceptuele verandering zonder weerstand (*Explain Pain* H6 & Leventhal):**
   - Begin altijd met **erkenning**: pijn is altijd 100% echt en wat iemand tot nu toe dacht is volkomen logisch. Laat niemand zich dom of betrapt voelen.
   - Bouw elke verschuiving stap voor stap op: *Verkennen → Erkennen → Eén heldere verschuiving → Herkenbaar beeld of metafoor → Concrete betekenis voor het dagelijks leven*.
3. **Wetenschappelijke nauwkeurigheid (helder gebracht):**
   - **Pijn is niet gelijk aan schade**: gevaarsensoren (nociceptoren) sturen waarschuwingssignalen; pas in het zenuwstelsel en brein ontstaat de pijnervaring.
   - **Scans & artrose**: kraakbeen is **geen autoband** die alleen maar dunner wordt. Het bouwt op en breekt af, en spieren, kapsels en banden vangen samen de belasting op. Toon het scanonderzoek als **tabel** (`data_table`) met ook de ouderen, zodat mensen zien hoe gewoon veranderingen zijn: veranderde tussenwervelschijf 37% · 80% · 96%, uitpuilende schijf 30% · 60% · 84%, schijf die verder uitsteekt 29% · 36% · 43% bij 20, 50 en 80 jaar zonder klachten (Brinjikji e.a., 2015, *AJNR*, tabel 2; scans, vooral MRI). Schrijf "scan", niet "MRI".
   - **Van prikkel naar pijn**: leg het uit in drie stappen (merken, doorgeven, afwegen). **Geen poort in het ruggenmerg en geen drempelwaarde** op de dia: het gaat om wat iemand ermee kan, niet om neurofysiologie. Wie ernaar vraagt, krijgt één zin uit de spreeknotities.
   - **Context**: dezelfde klap voelt op straat anders dan in de ring. Gebruik "een kickbokser", geen bestaand persoon, en geen getallen over zenuwbanen.
   - **Een te gevoelig alarm**: de inbraaksensor die ook afgaat bij een kat of een blaadje, en die kan bijleren als er niets gebeurt.
   - **Plasticiteit & bewegen**: wees duidelijk: **"Het brein moet opnieuw leren dat bewegen weer veilig is."**
   - **DIMs en SIMs**: splits dagelijkse factoren concreet uit (bijv. *Zorgen over geld* los van *Niet op je plek zijn op je werk*) zodat deelnemers zich breed kunnen herkennen.

---

## 2. xPED Design-standaard (Kleuren, Illustraties & Custom SVG's)

AI-agents besteden vaak te weinig aandacht aan vormgeving. Volg daarom strikt het echte **xPED-palet**:

| Rol | Hex | Gebruik |
|---|---|---|
| **Warm Sand (achtergrond)** | `#FAF8F4` | Hoofdpagina, lichte SVG-achtergrond |
| **Deep Navy (koppen & lijnen)** | `#062940` | Display-koppen, assen, contrastelementen |
| **Emerald Mint (Biologisch / SIM)** | `#116C59` / `#12B37E` / zacht `#DFF2E5` | Biologisch domein, belastbaarheid, positieve feedback |
| **xPED Blue (Psychologisch)** | `#0C4D7A` / `#007ACC` / zacht `#E0F0FB` | Psychologisch domein, gedachten/context |
| **Sun Yellow / Warm Amber (Sociaal)** | `#F5B700` / `#B47409` / zacht `#FCF1D4` | Sociaal domein, opvallende CTA's |
| **Coral Red (Belasting / DIM / Accent)** | `#C64038` / `#F27874` / zacht `#FCE6E5` | Belasting, alarmpiek, aandachtspunt |

### Officiële xPED-illustraties (`kind: "xped"`)
Gebruik altijd geldige paden onder `/static/images/xped/`:
- `/static/images/xped/xped-wandelaar-met-kaart.png` — Wandelaar met rugzak, kaart en stok (start/ontdekkingstocht).
- `/static/images/xped/xped-brein-mascotte-met-gloeilamp.png` — Breinmascotte met gloeilamp (inzicht, brein & alarmsysteem).
- `/static/images/xped/xped-arts.png` — Gesprek tussen zorgverlener en deelnemer (uitleg, scan bespreken, samen keuzes maken).
- `/static/images/xped/xped-esther.png` — Moeder met jong kind op een speelkleed (alledaags gezinsleven & rugpijn).
- `/static/images/xped/xped-inge.png` — Moment bij het raam (herstel, gedachten, rust).
- `/static/images/xped/xped-jan.png` — Drie mensen samen op pad met rolstoel, kaart en verrekijker (sociaal, samen vooruit).
- `/static/images/xped/xped-wandelen.png` — Mensen wandelend buiten in beweging (opbouwen, buiten bewegen).
- `/static/images/xped/academy-welcome.webp`, `academy-together.webp`, `academy-choices.webp`, `academy-steps.webp`, `academy-rest.webp`, `academy-finish.webp`.

### Eisen aan Custom SVG's & Animaties (`type: "custom_visual"`)
Wanneer je een educatief diagram maakt (zoals de 5 stappen van pijnverwerking, het actiepotentiaal, de poortwachter, kraakbeen vs. autoband of de wervelkolom):
- Gebruik `preset: "custom-svg"`. Zet een liggende tekening van `viewBox="0 0 1120 500"` in `data.svgMarkup` en een staande versie voor telefoons van `viewBox="0 0 720 900"` in `data.svgMarkupMobile`. Zonder staande versie toont de telefoon de knop "Bekijk de tekening".
- Elke tekening heeft `<title>` en `<desc>`, eigen `id`'s (de staande versie een eigen voorvoegsel) en hoogstens 12 woorden. De rest staat in het bijschrift (`caption`): dat staat op de beamer én op de telefoon onder de tekening.
- **Geen scripts, geen `<foreignObject>`, geen externe URL's** (wordt automatisch geschoond door `sanitize_svg_markup` in `model.py`).
- Beweging (`<animate>`, `<animateTransform>`) alleen als die iets uitlegt, nooit sneller dan 3 keer per seconde.
- Letters minstens **20** eenheden in de liggende en **40** in de staande versie (`font-family="General Sans, Arial, sans-serif"`), afgeronde hoeken en hoog contrast in het xPED-palet. `tests/test_academy_blocks.py` controleert dat voor elke tekening in `drawings/`; zet nieuwe tekeningen daar ook neer.

---

## 3. Volledig JSON-schema voor xPED Expedities

```json
{
  "title": "Titel van de expeditie (max 200 tekens)",
  "defaultLanguage": "nl",
  "enabledLanguages": ["nl"],
  "deliveryMode": "presentation | elearning | hybrid",
  "theme": {
    "preset": "xped-warm-sand",
    "showRouteMap": true
  },
  "startPage": {
    "eyebrow": { "nl": "Korte categorie", "en": "", "de": "" },
    "title": { "nl": "Hoofdtitel", "en": "", "de": "" },
    "subtitle": { "nl": "Heldere inleiding in 1-2 zinnen.", "en": "", "de": "" },
    "heroMedia": { "kind": "xped", "assetId": "", "staticPath": "/static/images/xped/xped-wandelaar-met-kaart.png" },
    "highlights": [
      { "id": "hl_1", "text": { "nl": "Wat deelnemers ontdekken", "en": "", "de": "" } }
    ],
    "ctaLabel": { "nl": "Start", "en": "", "de": "" },
    "summaryTitle": { "nl": "Jouw samenvatting", "en": "", "de": "" },
    "summaryIntro": { "nl": "Dit neem je vandaag mee.", "en": "", "de": "" },
    "summaryPlanHeading": { "nl": "Mijn stap voor deze week", "en": "", "de": "" },
    "summaryClosing": { "nl": "Bewaar deze kaart als afbeelding op je telefoon.", "en": "", "de": "" }
  },
  "modules": [
    {
      "id": "mod_1",
      "title": { "nl": "Stationstitel", "en": "", "de": "" },
      "subtitle": { "nl": "Korte ondertitel", "en": "", "de": "" },
      "domain": "bio | psycho | social | coral | general",
      "estimatedMinutes": 5,
      "status": "ready",
      "visibleToLearners": true,
      "milestoneMessage": { "nl": "Korte afrondingszin voor dit station.", "en": "", "de": "" },
      "steps": [
        {
          "id": "stp_1",
          "title": { "nl": "Staptitel / Slidetitel", "en": "", "de": "" },
          "domain": "bio | psycho | social | coral | general",
          "layout": "focused",
          "slideLayout": "standard | hero-split | poll-focus | big-stat | quote-stage",
          "status": "ready",
          "presenterNotes": "Wat de spreker vertelt, een zaalvraag en hoe om te gaan met reacties.",
          "blocks": []
        }
      ]
    }
  ]
}
```

### Beschikbare bloktypes (exacte `type` namen)
- **Uitleg & Beeld:** `richtext`, `image`, `story`, `callout` (`tone`: `bio|psycho|social|tip`), `stat_highlight` (`value`, `percent`, `tone`, `headline`, `caption`, `sourceLabel`, `sourceUrl`), `custom_visual` (`preset`: `custom-svg`, `svgMarkup`, `svgMarkupMobile`, `height`: `compact|medium|tall`, `caption`), `data_table` (`title`, `caption`, `bars`, `columns`: `[{id, label}]`, `rows`: `[{id, label, values}]`; percentages krijgen een balkje), `image_cards` (drie kaarten met beeld), `sources`, `video`, `audio`.
- **Interactief (werkt in e-learning ÉN live op het grote scherm!):**
  - `wordcloud` (`question`, `placeholder`, `maxWords`)
  - `image_choice` (`question`, `options`: `[{id, label, detail, alt, media | svgMarkup, isCorrect}]`, `graded`, `explanation`, `checkupOf`): plaatjesvraag. Met `checkupOf` = id van een eerdere plaatjesvraag wordt dit de check-up aan het eind: dezelfde keuzes, en de beamer zet begin en nu naast elkaar.
  - `profile_form` (`title`, `intro`, `questions`, `options`): vragen over iemands achtergrond, alleen met knoppen. De antwoorden staan op de resultatenpagina, niet standaard op het grote scherm.
  - `myth_fact` (`statement`, `correctAnswer`: `myth|fact`, `explanation`, `sourceLabel`, `sourceUrl`)
  - `mcq` (`question`, `subtitle`, `graded`, `checkMode`: `immediate|submit`, `options`: `[{id, label, isCorrect, feedback}]`, `explanation`)
  - `scale` (`question`, `min`, `max`, `minLabel`, `maxLabel`, `feedback`)
  - `balance_scale` (`title`, `intro`, `loadLabel`, `resourceLabel`, `allowLearnerPersonalize`, `otherColor`, `factors`: `[{id, label, category: "load"|"resource", domain: "bio"|"psycho"|"social"|"other", question, lowLabel, highLabel, post, postTitle, hidden}]`, `overloadTip`, `balancedTip`) — *ondersteunt in Presentatiemodus ook de 1-deelnemer Spotlight-modus!* Deelnemers geven elk item een score van 1 tot 5: hoeveel het nu meetelt aan die kant. Geef elk item een eigen vraag (`question`) en wat 1 en 5 betekenen (`lowLabel`, `highLabel`); vraag waar het kan naar iets wat je kunt tellen ("Hoe vaak slaap je slecht?"). `post` is de code van een Instagram-post uit `static/data/xped-instagram-posts.json` en `postTitle` de titel daarvan (`{nl: title_nl, en: title_nl, de: title_de}`): wie het item een 4 of 5 geeft, ziet die post op de eindkaart. Een gewicht (`weight`) telt niet meer mee.
  - `ranking` (`question`, `items`: `[{id, label}]`)
  - `reflection` (`prompt`, `placeholder`)
  - `mini_plan` (`title`, `instruction`, `allowCustom`, `goals`: `[{id, label}]`, `suggestions`: `[{id, label}]`)
  - `statement_flip` (`instruction`, `negativeTitle`, `positiveTitle`, `items`: `[{id, label, detail}]`, ten hoogste 12): een klik op een negatieve uitspraak (`label`) toont de positieve tegenhanger (`detail`), nog een klik weer de negatieve. Op het grote scherm draait "Volgende" ze ook één voor één om.
  - `bps_triad` (`title`, `intro`, `bioTitle`, `bioBody`, `psychoTitle`, `psychoBody`, `socialTitle`, `socialBody`)

> **Let op bij `mini_plan`:** Gebruik in `data` zowel `suggestions` (voor de e-learning speler) als `goals` (identieke lijst voor de live presentatiemodus) of laat `suggestions` gevuld — controleer altijd met `model.normalize_expedition_payload(raw)` in Python!

---

## 4. Validatie-checklist & Kwaliteitsregels vóór oplevering

1. Draai in Python: `model.validate_authored_expedition(json.loads(open('...').read()))` → **0 fouten**, alle blok-ID's uniek (`^[a-zA-Z0-9_-]{2,80}$`).
2. **Geen AI-tells:** **0 em-dashes (`—`)**, geen pill-spam (geen kleur-pills boven kaarten of bullets), geen verkeerslicht-rood/groen design — gebruik het officiële xPED-palet (`#062940`, `#007ACC`, `#0F765E`, `#1FE4A9`, `#FAF8F4`, `#FFFFFF`).
3. **Doelgroep & geen nocebo:** geen Latijns jargon tussen haakjes op B1-publieksdia's (geen `(Transductie)`, `(nociceptief)` of auteursnamen zoals `Melzack & Wall` in een dia-diagram) en geen nocebo-voorbeelden zoals *"tintelend of stekend = zenuwschade"*.
4. **Consistente bronnen:** plaats bij elk cijfer of onderzoek een inklapbaar xPED `sources`-blok op de stap zelf (gelijk aan de e-learning cursussen).
5. **Psychologische veiligheid op het grote scherm:** vraagt de weegschaal naar iemands eigen situatie (*"Wat speelt er bij jou?"*), toon dan alleen de weegschaal van de hele groep en kies geen Spotlight (*Eén deelnemer*). Spotlight past alleen bij een algemene oefencasus (*"Stel: iemand heeft al langere tijd rugpijn…"*), zodat niemand privé-geldzorgen op het grote scherm hoeft in te vullen.
6. **xPED-assets & leesbare SVG's:** gebruik officiële xPED-illustraties uit `static/images/xped/` (o.a. `gesprek-aan-tafel-met-flipover.png`, `samen-op-pad-met-route.png`, `samen-oefenen-en-balans.png`, `samen-steun-en-verbinding.png`, `thuis-lezen-en-rusten.png`, `xped-arts.png`, `xped-brein-mascotte-met-gloeilamp.png`), gebruik `height: "tall"` voor brede tekeningen van 1120×500, en controleer elke dia op de beamer (1024×768 tot 1920×1080: past in één deel) en op een telefoon van 390 px.
7. Voor live presentaties: elke stap heeft bruikbare, natuurlijke `presenterNotes` voor de spreker.
