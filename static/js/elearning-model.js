(function (root) {
  'use strict';

  var uiText = root.Xped && root.Xped.i18n ? root.Xped.i18n.t : function (message) { return message; };
  var SUPPORTED_LANGS = ['nl', 'en', 'de'];

  var LANG_LABELS = {
    nl: 'Nederlands (NL)',
    en: 'English (EN)',
    de: 'Deutsch (DE)',
  };

  // The most characters the server keeps in each text, as in lecture_processor/domains/elearning/model.py.
  // A save with a longer text is refused as a whole, so the editor stops typing and pasting at the same
  // number. Block fields are listed per block type; `entry` holds the fields of list items (choices,
  // pins, factors, sources, rows), `picture` those of picture choices and cards.
  var LIMITS = {
    course: { title: 200 },
    startPage: { eyebrow: 120, title: 300, subtitle: 1000, ctaLabel: 120, highlight: 300, heroVideoUrl: 500,
      summaryTitle: 1000, summaryIntro: 1000, summaryPlanHeading: 1000, summaryClosing: 1000,
      // Texts an Academy course can word itself in place of the built-in ones (START_PAGE_TEXT_LOCATIONS).
      routeTitle: 120, routeCount: 120, highlightsTitle: 120, scanToJoin: 80, anonymousNotice: 120, joinLine: 300 },
    takeaway: { label: 400, detail: 300, contact: 160, note: 300 },
    module: { title: 300, subtitle: 500, milestoneMessage: 600 },
    step: { title: 300, authorNotes: 4000, presenterNotes: 4000, phoneText: 600, branchValue: 120 },
    entry: { label: 400, feedback: 1200, detail: 1500, citation: 800, url: 600, question: 200, lowLabel: 80, highLabel: 80, postTitle: 80 },
    picture: { label: 400, detail: 300, alt: 400 },
    tableCell: 40,
    statements: 12,
    url: 600,
    drawing: 45000,
    blocks: {
      richtext: { heading: 300, body: 8000 },
      video: { title: 300, url: 500, caption: 600, transcript: 6000 },
      image: { alt: 400, caption: 600, sideHeading: 300, sideBody: 3000 },
      audio: { title: 300, description: 1000, transcript: 6000 },
      callout: { title: 300, body: 3000 },
      story: { speakerName: 120, speakerRole: 200, quote: 2500 },
      sources: { title: 200 },
      stat_highlight: { value: 24, headline: 300, caption: 1000, sourceLabel: 200, sourceUrl: 600 },
      mcq: { question: 600, subtitle: 600, explanation: 2000 },
      myth_fact: { statement: 600, mythLabel: 80, factLabel: 80, explanation: 2500, sourceLabel: 200, sourceUrl: 600 },
      scale: { question: 600, minLabel: 200, maxLabel: 200, feedback: 1500 },
      reflection: { prompt: 800, placeholder: 300, helperNote: 600 },
      wordcloud: { question: 600, placeholder: 200 },
      ranking: { question: 600 },
      hotspot: { title: 400, instruction: 600, alt: 400 },
      balance_scale: { title: 400, intro: 1000, loadLabel: 150, resourceLabel: 150, overloadTip: 1200, balancedTip: 1200,
        textChooseScore: 200, textHint: 200, textEmpty: 120, textHeavier: 80, textEven: 80, textLighter: 80,
        textLoadQuestion: 200, textLoadLow: 80, textLoadHigh: 80, textResourceQuestion: 200, textResourceLow: 80,
        textResourceHigh: 80, textAddTile: 80, textAdd: 80, textAddName: 120, textAddPlaceholder: 120, textArea: 120,
        textAddButton: 40, textNeedName: 200, textNeedScore: 200, textOwnFull: 200, textDone: 40, textRemove: 40,
        textOther: 80, textTipsTitle: 120 },
      bps_triad: { title: 400, intro: 1000, bioTitle: 150, bioBody: 2000, psychoTitle: 150, psychoBody: 2000,
        socialTitle: 150, socialBody: 2000 },
      mini_plan: { title: 400, intro: 1000 },
      image_choice: { question: 600, subtitle: 300, explanation: 2000 },
      image_cards: { title: 600 },
      profile_form: { title: 400, intro: 1000, alt: 400 },
      data_table: { title: 400, caption: 600, sourceLabel: 400, sourceUrl: 600 },
      statement_flip: { instruction: 300, negativeTitle: 200, positiveTitle: 200 },
      custom_visual: { title: 300, caption: 600, alt: 400, agentBrief: 2500, citation: 600, sourceUrl: 600 },
    },
  };

  /* Where the texts that an Academy course can word itself stand, for the translation list, as in model.py. An empty
     text is the built-in one in the shown language, so it has nothing to translate. */
  var START_PAGE_TEXT_LOCATIONS = {
    routeTitle: 'Start Page · Route heading', routeCount: 'Start Page · Route length',
    highlightsTitle: 'Start Page · Highlights heading', scanToJoin: 'Waiting Screen · QR code heading',
    anonymousNotice: 'Waiting Screen · Anonymous notice', joinLine: 'Waiting Screen · Join line',
  };

  /* The limit of one text: a block type or a group of LIMITS, and the field. 0 when there is none. */
  function textLimit(group, key) {
    var fields = LIMITS.blocks[group] || LIMITS[group];
    return (fields && typeof fields === 'object' && fields[key]) || 0;
  }

  var DOMAIN_LABELS = {
    bio: { nl: 'Biologisch', en: 'Biological', de: 'Biologisch' },
    psycho: { nl: 'Psychologisch', en: 'Psychological', de: 'Psychologisch' },
    social: { nl: 'Sociaal', en: 'Social', de: 'Sozial' },
    coral: { nl: 'Accent (Koraal)', en: 'Accent (Coral)', de: 'Akzent (Koralle)' },
    general: { nl: 'Algemeen', en: 'General', de: 'Allgemein' },
  };

  var UI_STRINGS = {
    nl: {
      consentHeading: 'Jouw gegevens',
      consentChoiceRequired: 'Kies een van de twee opties om verder te gaan.',
      courseHighlights: 'Wat je kunt verwachten',
      answerPrivacy: 'Over je antwoorden',
      reflectionAccess: 'De makers van deze cursus kunnen je reflectie lezen.',
      consentCohort: 'Bij je gedeelde antwoorden staat je groep: {group}.',
      consentChangeNote: 'Je keuze geldt vanaf nu. De makers houden de antwoorden die je al hebt gedeeld.',
      consentDetails: 'Wat deel ik nog meer als ik ja kies?',
      consentTitle: "Maar eerst dit nog even…",
      consentIntro: "Je kunt de hele expeditie volgen, welke keuze je ook maakt.",
      consentQuestion: "Wil je je antwoorden delen met de cursusmakers?",
      consentShare: "Ja, ik deel mijn antwoorden",
      consentPrivate: "Nee, ik houd mijn antwoorden privé",
      consentPrivateNote: "Je nieuwe antwoorden en je verdere voortgang blijven bij jou.",
      consentFeedback: "Ook feedback die je instuurt, kunnen de makers lezen.",
      changeConsent: "Mijn keuze voor gegevens delen wijzigen",
      authorAccess: 'De makers ontvangen je voortgang en antwoorden, ook ingevulde tekst, onder een sessiecode.',
      authorAccessWithTime: 'De makers ontvangen je voortgang, hoe lang je actief bent per stap en je antwoorden, ook ingevulde tekst, onder een sessiecode.',
      deviceResume: 'Dit apparaat bewaart je antwoorden zodat je later verder kunt gaan.',
      sharedResults: 'Bij vragen met gedeelde resultaten kunnen anderen groepsuitkomsten zien.',
      sharedWords: 'Woorden die je aan een gedeelde woordenwolk toevoegt, zijn voor andere deelnemers zichtbaar.',
      progress: 'Voortgang',
      station: 'station',
      returnHome: 'Terug naar startpagina',
      smallText: 'Kleinere tekst',
      defaultText: 'Standaardtekst',
      largeText: 'Grotere tekst',
      language: 'Taal',
      close: 'Sluiten',
      stepCommentLimit: 'Je hebt 60 stapopmerkingen verstuurd. Je kunt deze tekst kopiëren en verdergaan.',
      feedbackRequired: 'Kies een beoordeling of schrijf een opmerking.',
      feedbackFailed: 'Versturen is niet gelukt. Probeer het opnieuw.',
      storageUnavailable: 'Je browser kan de voortgang op dit apparaat niet bewaren.',
      unavailable: 'Deze xPEDitie is niet beschikbaar',
      retry: 'Opnieuw proberen',
      startExpedition: 'Start de xPEDitie',
      continueExpedition: 'Verder met je xPEDitie',
      routeTitle: 'Jouw xPEDitieroute',
      routeButton: 'Route',
      minutes: 'min',
      stations: 'stations',
      stepOf: 'Stap {cur} van {total}',
      back: 'Vorige',
      next: 'Volgende',
      finish: 'Afronden',
      myth: 'Fabel',
      fact: 'Feit',
      rightLead: 'Klopt helemaal',
      wrongMythLead: 'Toelichting',
      yourAnswer: 'Jouw keuze',
      correctChoice: 'Juiste antwoord',
      incorrectChoice: 'Onjuist antwoord',
      peerResults: 'Zo antwoordden anderen (anoniem)',
      responsesCount: '{n} reacties',
      addWordPlaceholder: 'Typ een woord en druk op Enter…',
      addWordBtn: 'Toevoegen',
      load: 'Belasting',
      resource: 'Belastbaarheid',
      bio: 'Biologisch',
      psycho: 'Psychologisch',
      social: 'Sociaal',
      generalDomain: 'Algemeen',
      coralDomain: 'Accent',
      customGoalPlaceholder: 'Of voeg je eigen kleine stap toe…',
      addGoal: 'Toevoegen',
      sourcesDefault: 'Wetenschappelijke bronnen & meer lezen',
      transcriptDefault: 'Bekijk samenvatting / transcript',
      savedAutomatically: 'Je voortgang wordt op dit apparaat bewaard. Je kunt later verdergaan.',
      milestoneTitle: 'Station afgerond!',
      milestoneNext: 'Door naar het volgende station',
      milestoneNextPreview: 'Volgende: {title} (~{min} min)',
      milestonePause: 'Even pauzeren · terug naar route',
      summaryTitle: 'Jouw persoonlijke xPEDitie-samenvatting',
      summarySubtitle: 'Hieronder vind je wat je uit deze xPEDitie meeneemt.',
      summaryEmpty: 'Je hebt deze xPEDitie afgerond.',
      copySummary: 'Kopieer tekst',
      saveSummaryImage: 'Bewaar als afbeelding',
      summaryImageSaved: 'Afbeelding opgeslagen.',
      summaryImageFailed: 'Afbeelding maken is niet gelukt.',
      summaryCopied: 'Tekst gekopieerd.',
      summaryCopyManual: 'Selecteer en kopieer de tekst hieronder.',
      printSummary: 'Print / Bewaar als PDF',
      restart: 'Terug naar startpagina',
      replayFresh: 'Opnieuw beginnen',
      myReflections: 'Mijn reflecties',
      myMiniPlan: 'Mijn kleine stappen',
      myBalance: 'Mijn balans',
      myInsights: 'Belangrijkste inzichten',
      readingComfort: 'Leescomfort',
      textSize: 'Tekstgrootte',
      themeMode: 'Weergave',
      themeWarm: 'Warm zand',
      themeContrast: 'Hoog contrast',
      stepCommentBtn: 'Opmerking bij deze stap',
      stepCommentTitle: 'Review-opmerking voor deze stap',
      stepCommentPlaceholder: 'Bijv. tekst duidelijker maken, medische nuance of ontwerp-tip…',
      stepCommentSend: 'Opmerking opslaan',
      stepCommentSent: 'Opmerking opgeslagen bij deze stap!',
      revealHint: 'Beantwoord de vraag hierboven om het vervolg te zien.',
      pilotTitle: 'Help ons verbeteren (korte testfeedback)',
      pilotClarity: 'Hoe duidelijk vond je deze module? (1–5)',
      pilotEngagement: 'Hoe prettig en betrokken voelde de vormgeving? (1–5)',
      pilotComment: 'Wat viel op of kan nog beter?',
      pilotSubmit: 'Verstuur feedback',
      pilotThanks: 'Bedankt! Je feedback helpt ons onderzoek enorm.',
      pausedFallback: 'Deze module is tijdelijk gepauzeerd.',
      notFound: 'Deze link bestaat niet of is niet meer actief.',
      hotspotListLabel: 'Kies een punt om te bekijken:',
      hotspotUnselected: 'Kies een punt op de afbeelding om uitleg te bekijken.',
      checkAnswers: 'Controleer antwoorden',
      allCorrect: 'Alle juiste antwoorden gekozen!',
      partialCorrect: 'Je hebt een deel goed — bekijk de toelichting hieronder.',
      notChosenYet: 'Nog niet gekozen',
      chooseMidpoint: 'Kies midden ({n})',
      wordsRemaining: '{n} van {max} woorden toegevoegd',
      wordsLimitReached: 'Maximum van {max} woorden bereikt — verwijder eerst een woord om een nieuw woord toe te voegen.',
      removeWord: 'Verwijder "{word}"',
      goalsSelectedCount: '{n} van {max} gekozen',
      goalsLimitReached: 'Maximum van {max} stappen bereikt — deselecteer eerst een stap om deze toe te voegen.',
      movedItem: '{label} verplaatst naar positie {pos} van {total}',
      sourcesBar: 'Bron',
      sourcesBarMany: 'Bronnen ({n})',
      multipleAnswers: 'Meerdere antwoorden mogelijk',
      enlargeDrawing: 'Vergroot de tekening',
      closeDrawing: 'Sluiten',
      openSource: 'Open bron ({host})',
      up: 'Omhoog',
      down: 'Omlaag',
    },
    en: {
      consentHeading: 'Your information',
      consentChoiceRequired: 'Choose one of the two options to continue.',
      courseHighlights: 'What to expect',
      answerPrivacy: 'About your answers',
      reflectionAccess: 'Course authors can read your reflection.',
      consentCohort: 'Shared answers include your group: {group}.',
      consentChangeNote: 'Your choice applies from now on. The authors keep any answers you already shared.',
      consentDetails: 'What else is included if I choose to share?',
      consentTitle: "Before we begin…",
      consentIntro: "You can take the whole course with either choice.",
      consentQuestion: "Would you like to share your answers with the course authors?",
      consentShare: "Yes, share my answers",
      consentPrivate: "No, keep my answers private",
      consentPrivateNote: "Your new answers and further progress stay with you.",
      consentFeedback: "The authors can also read any feedback you send.",
      changeConsent: "Change my sharing choice",
      authorAccess: 'Course authors receive your progress and answers, including written responses, under a session ID.',
      authorAccessWithTime: 'Course authors receive your progress, how long you are active on each step and your answers, including written responses, under a session ID.',
      deviceResume: 'This device stores your answers so you can return later.',
      sharedResults: 'Other learners can see group results for questions where sharing is enabled.',
      sharedWords: 'Words you add to a shared word cloud are visible to other learners.',
      progress: 'Progress',
      station: 'station',
      returnHome: 'Return to the start page',
      smallText: 'Smaller text',
      defaultText: 'Default text',
      largeText: 'Larger text',
      language: 'Language',
      close: 'Close',
      stepCommentLimit: 'You have sent 60 step comments. You can copy this draft and continue.',
      feedbackRequired: 'Choose a rating or write a comment.',
      feedbackFailed: 'Feedback could not be sent. Please try again.',
      storageUnavailable: 'Your browser cannot save progress on this device.',
      unavailable: 'This expedition is unavailable',
      retry: 'Try again',
      startExpedition: 'Start the xPEDitie',
      continueExpedition: 'Continue your xPEDitie',
      routeTitle: 'Your xPEDitie route',
      routeButton: 'Route',
      minutes: 'min',
      stations: 'stations',
      stepOf: 'Step {cur} of {total}',
      back: 'Back',
      next: 'Next',
      finish: 'Finish',
      myth: 'Myth',
      fact: 'Fact',
      rightLead: 'Spot on',
      wrongMythLead: 'Explanation',
      yourAnswer: 'Your choice',
      correctChoice: 'Correct answer',
      incorrectChoice: 'Incorrect answer',
      peerResults: 'How others answered (anonymous)',
      responsesCount: '{n} responses',
      addWordPlaceholder: 'Type a word and press Enter…',
      addWordBtn: 'Add',
      load: 'Load',
      resource: 'Resources',
      bio: 'Biological',
      psycho: 'Psychological',
      social: 'Social',
      generalDomain: 'General',
      coralDomain: 'Accent',
      customGoalPlaceholder: 'Or add your own small step…',
      addGoal: 'Add',
      sourcesDefault: 'Scientific sources & further reading',
      transcriptDefault: 'View video summary / transcript',
      savedAutomatically: 'Your progress is saved on this device. You can continue later.',
      milestoneTitle: 'Station completed!',
      milestoneNext: 'Continue to next station',
      milestoneNextPreview: 'Up next: {title} (~{min} min)',
      milestonePause: 'Take a break · back to route',
      summaryTitle: 'Your personal xPEDitie summary',
      summarySubtitle: 'Here’s what you’re taking away from this expedition.',
      summaryEmpty: 'You’ve completed this expedition.',
      copySummary: 'Copy text',
      saveSummaryImage: 'Save as image',
      summaryImageSaved: 'Image saved.',
      summaryImageFailed: 'Could not create image.',
      summaryCopied: 'Text copied.',
      summaryCopyManual: 'Select and copy the text below.',
      printSummary: 'Print / Save as PDF',
      restart: 'Return to start page',
      replayFresh: 'Start over',
      myReflections: 'My reflections',
      myMiniPlan: 'My small steps',
      myBalance: 'My balance',
      myInsights: 'Key takeaways',
      readingComfort: 'Reading comfort',
      textSize: 'Text size',
      themeMode: 'Appearance',
      themeWarm: 'Warm sand',
      themeContrast: 'High contrast',
      stepCommentBtn: 'Comment on this step',
      stepCommentTitle: 'Reviewer note for this step',
      stepCommentPlaceholder: 'E.g. wording nuance, clinical note, or layout feedback…',
      stepCommentSend: 'Save note',
      stepCommentSent: 'Note saved for this step!',
      revealHint: 'Answer the question above to reveal the takeaway.',
      pilotTitle: 'Help us improve (quick pilot feedback)',
      pilotClarity: 'How clear was this module? (1–5)',
      pilotEngagement: 'How engaging did the design feel? (1–5)',
      pilotComment: 'What stood out or could be improved?',
      pilotSubmit: 'Submit feedback',
      pilotThanks: 'Thank you! Your feedback directly helps our thesis research.',
      pausedFallback: 'This module is temporarily paused.',
      notFound: 'This link could not be found or is no longer active.',
      hotspotListLabel: 'Select a point to explore:',
      hotspotUnselected: 'Choose a point on the image to read its explanation.',
      checkAnswers: 'Check answers',
      allCorrect: 'All correct answers selected!',
      partialCorrect: 'You got part of it — check the explanation below.',
      notChosenYet: 'Not chosen yet',
      chooseMidpoint: 'Choose midpoint ({n})',
      wordsRemaining: '{n} of {max} words added',
      wordsLimitReached: 'Limit of {max} words reached — remove a word first to add another.',
      removeWord: 'Remove "{word}"',
      goalsSelectedCount: '{n} of {max} selected',
      goalsLimitReached: 'Limit of {max} steps reached — deselect one first to add this.',
      movedItem: 'Moved {label} to position {pos} of {total}',
      sourcesBar: 'Source',
      sourcesBarMany: 'Sources ({n})',
      multipleAnswers: 'You can choose more than one answer',
      enlargeDrawing: 'Enlarge the drawing',
      closeDrawing: 'Close',
      openSource: 'Open source ({host})',
      up: 'Up',
      down: 'Down',
    },
    de: {
      consentHeading: 'Ihre Daten',
      consentChoiceRequired: 'Wählen Sie eine der beiden Optionen, um fortzufahren.',
      courseHighlights: 'Was Sie erwartet',
      answerPrivacy: 'Über Ihre Antworten',
      reflectionAccess: 'Die Kursverantwortlichen können Ihre Reflexion lesen.',
      consentCohort: 'Bei Ihren geteilten Antworten steht Ihre Gruppe: {group}.',
      consentChangeNote: 'Ihre Wahl gilt ab jetzt. Bereits geteilte Antworten bleiben beim Kursteam.',
      consentDetails: 'Was wird außerdem geteilt, wenn ich zustimme?',
      consentTitle: "Bevor es losgeht…",
      consentIntro: "Sie können den gesamten Kurs mit beiden Optionen durchlaufen.",
      consentQuestion: "Möchten Sie Ihre Antworten mit dem Kursteam teilen?",
      consentShare: "Ja, meine Antworten teilen",
      consentPrivate: "Nein, meine Antworten bleiben privat",
      consentPrivateNote: "Ihre neuen Antworten und Ihr weiterer Fortschritt bleiben bei Ihnen.",
      consentFeedback: "Das Kursteam kann auch Ihr eingesendetes Feedback lesen.",
      changeConsent: "Meine Auswahl zur Datenfreigabe ändern",
      authorAccess: 'Die Kursverantwortlichen erhalten Ihren Fortschritt und Ihre Antworten einschließlich eigener Texte unter einer Sitzungskennung.',
      authorAccessWithTime: 'Die Kursverantwortlichen erhalten Ihren Fortschritt, Ihre aktive Zeit pro Schritt und Ihre Antworten einschließlich eigener Texte unter einer Sitzungskennung.',
      deviceResume: 'Ihre Antworten werden auf diesem Gerät gespeichert, damit Sie später weitermachen können.',
      sharedResults: 'Bei Fragen mit freigegebenen Ergebnissen können andere Teilnehmende Gruppenergebnisse sehen.',
      sharedWords: 'Wörter, die Sie zu einer geteilten Wortwolke hinzufügen, sind für andere Teilnehmende sichtbar.',
      progress: 'Fortschritt',
      station: 'Station',
      returnHome: 'Zur Startseite',
      smallText: 'Kleinere Schrift',
      defaultText: 'Standardschrift',
      largeText: 'Größere Schrift',
      language: 'Sprache',
      close: 'Schließen',
      stepCommentLimit: 'Sie haben 60 Schrittkommentare gesendet. Sie können diesen Entwurf kopieren und fortfahren.',
      feedbackRequired: 'Wählen Sie eine Bewertung oder schreiben Sie einen Kommentar.',
      feedbackFailed: 'Das Feedback konnte nicht gesendet werden. Bitte erneut versuchen.',
      storageUnavailable: 'Dieser Browser kann den Fortschritt auf diesem Gerät nicht speichern.',
      unavailable: 'Diese Expedition ist nicht verfügbar',
      retry: 'Erneut versuchen',
      startExpedition: 'xPEDition starten',
      continueExpedition: 'xPEDition fortsetzen',
      routeTitle: 'Ihre xPEDitionsroute',
      routeButton: 'Route',
      minutes: 'Min.',
      stations: 'Stationen',
      stepOf: 'Schritt {cur} von {total}',
      back: 'Zurück',
      next: 'Weiter',
      finish: 'Abschließen',
      myth: 'Mythos',
      fact: 'Fakt',
      rightLead: 'Genau richtig',
      wrongMythLead: 'Erläuterung',
      yourAnswer: 'Ihre Wahl',
      correctChoice: 'Richtige Antwort',
      incorrectChoice: 'Falsche Antwort',
      peerResults: 'So haben andere geantwortet (anonym)',
      responsesCount: '{n} Antworten',
      addWordPlaceholder: 'Wort eingeben und Enter drücken…',
      addWordBtn: 'Hinzufügen',
      load: 'Belastung',
      resource: 'Belastbarkeit',
      bio: 'Biologisch',
      psycho: 'Psychologisch',
      social: 'Sozial',
      generalDomain: 'Allgemein',
      coralDomain: 'Akzent',
      customGoalPlaceholder: 'Oder eigenen kleinen Schritt hinzufügen…',
      addGoal: 'Hinzufügen',
      sourcesDefault: 'Wissenschaftliche Quellen & weiterlesen',
      transcriptDefault: 'Zusammenfassung / Transkript anzeigen',
      savedAutomatically: 'Ihr Fortschritt wird auf diesem Gerät gespeichert. Sie können später weitermachen.',
      milestoneTitle: 'Station abgeschlossen!',
      milestoneNext: 'Weiter zur nächsten Station',
      milestoneNextPreview: 'Als Nächstes: {title} (~{min} Min.)',
      milestonePause: 'Kurze Pause · zurück zur Route',
      summaryTitle: 'Ihre persönliche xPEDitions-Übersicht',
      summarySubtitle: 'Hier finden Sie, was Sie aus dieser Expedition mitnehmen.',
      summaryEmpty: 'Sie haben diese Expedition abgeschlossen.',
      copySummary: 'Text kopieren',
      saveSummaryImage: 'Als Bild speichern',
      summaryImageSaved: 'Bild gespeichert.',
      summaryImageFailed: 'Bild konnte nicht erstellt werden.',
      summaryCopied: 'Text kopiert.',
      summaryCopyManual: 'Markieren und kopieren Sie den folgenden Text.',
      printSummary: 'Drucken / Als PDF speichern',
      restart: 'Zur Startseite',
      replayFresh: 'Neu starten',
      myReflections: 'Meine Reflexionen',
      myMiniPlan: 'Meine kleinen Schritte',
      myBalance: 'Meine Balance',
      myInsights: 'Wichtigste Erkenntnisse',
      readingComfort: 'Lesekomfort',
      textSize: 'Textgröße',
      themeMode: 'Ansicht',
      themeWarm: 'Warmer Sand',
      themeContrast: 'Hoher Kontrast',
      stepCommentBtn: 'Kommentar zu diesem Schritt',
      stepCommentTitle: 'Review-Notiz für diesen Schritt',
      stepCommentPlaceholder: 'Z.B. Formulierung, fachlicher Hinweis oder Design-Feedback…',
      stepCommentSend: 'Notiz speichern',
      stepCommentSent: 'Notiz für diesen Schritt gespeichert!',
      revealHint: 'Beantworten Sie zuerst die Frage oben, um die Erklärung zu sehen.',
      pilotTitle: 'Helfen Sie uns, besser zu werden (kurzes Test-Feedback)',
      pilotClarity: 'Wie verständlich war dieses Modul? (1–5)',
      pilotEngagement: 'Wie ansprechend fanden Sie das Design? (1–5)',
      pilotComment: 'Was hat Ihnen gefallen oder kann verbessert werden?',
      pilotSubmit: 'Feedback senden',
      pilotThanks: 'Vielen Dank! Ihr Feedback hilft unserer Forschung sehr.',
      pausedFallback: 'Dieses Modul ist vorübergehend pausiert.',
      notFound: 'Dieser Link wurde nicht gefunden oder ist nicht mehr aktiv.',
      hotspotListLabel: 'Wählen Sie einen Punkt zum Entdecken:',
      hotspotUnselected: 'Wählen Sie einen Punkt auf dem Bild, um die Erklärung zu lesen.',
      checkAnswers: 'Antworten prüfen',
      allCorrect: 'Alle richtigen Antworten gewählt!',
      partialCorrect: 'Ein Teil stimmt – sehen Sie sich die Erklärung unten an.',
      notChosenYet: 'Noch nicht gewählt',
      chooseMidpoint: 'Mitte wählen ({n})',
      wordsRemaining: '{n} von {max} Wörtern hinzugefügt',
      wordsLimitReached: 'Limit von {max} Wörtern erreicht – entfernen Sie zuerst ein Wort, um ein neues hinzuzufügen.',
      removeWord: '„{word}“ entfernen',
      goalsSelectedCount: '{n} von {max} gewählt',
      goalsLimitReached: 'Limit von {max} Schritten erreicht – wählen Sie zuerst einen ab, um diesen hinzuzufügen.',
      movedItem: '{label} auf Position {pos} von {total} verschoben',
      sourcesBar: 'Quelle',
      sourcesBarMany: 'Quellen ({n})',
      multipleAnswers: 'Mehrere Antworten möglich',
      enlargeDrawing: 'Zeichnung vergrößern',
      closeDrawing: 'Schließen',
      openSource: 'Quelle öffnen ({host})',
      up: 'Hoch',
      down: 'Runter',
    },
  };

  var DEFAULT_GLOSSARY = [
    { id: 'gls_xped', nl: 'xPEDitie Pijn', en: 'xPEDitie Pain', de: 'xPEDition Schmerz' },
    { id: 'gls_load', nl: 'Belasting', en: 'Load', de: 'Belastung' },
    { id: 'gls_res', nl: 'Belastbaarheid', en: 'Resources', de: 'Belastbarkeit' },
    { id: 'gls_nerve', nl: 'Zenuwstelsel', en: 'Nervous system', de: 'Nervensystem' },
    { id: 'gls_alarm', nl: 'Alarmsysteem', en: 'Alarm system', de: 'Alarmsystem' },
  ];

  var XPED_ASSETS = [
    {
      id: 'wandelaar-kaart',
      label: 'Expeditie kaart',
      path: '/static/images/xped/xped-wandelaar-met-kaart.png',
      alt: {
        nl: 'Een wandelaar met rugzak, kaart en wandelstok.',
        en: 'A hiker carries a backpack, a map and a walking stick.',
        de: 'Eine Person wandert mit Rucksack, Karte und Stock.',
      },
      previousAlt: {
        nl: 'Illustratie van een wandelaar met rugzak die een routekaart vasthoudt',
        en: 'Illustration of a hiker with a backpack holding a route map',
        de: 'Illustration einer wandernden Person mit Rucksack und Routenkarte',
      },
    },
    {
      id: 'jan',
      label: 'Jan',
      path: '/static/images/xped/xped-jan.png',
      alt: {
        nl: 'Drie mensen verkennen de route. Een van hen kijkt vanuit een rolstoel door een verrekijker.',
        en: 'Three people explore a route. One looks through binoculars from a wheelchair.',
        de: 'Drei Menschen erkunden den Weg. Eine Person im Rollstuhl schaut durch ein Fernglas.',
      },
      previousAlt: {
        nl: 'Portretillustratie van Jan uit de xPEDitie Pijn-verhalen',
        en: 'Portrait illustration of Jan from the xPEDitie Pain stories',
        de: 'Porträtillustration von Jan aus den xPEDition-Schmerz-Geschichten',
      },
    },
    {
      id: 'inge',
      label: 'Inge',
      path: '/static/images/xped/xped-inge.png',
      alt: {
        nl: 'Een oudere vrouw leest in een leunstoel. Haar wandelstokken en een kat zijn dichtbij.',
        en: 'An older woman reads in an armchair with her walking poles and a cat nearby.',
        de: 'Eine ältere Frau liest im Sessel. Ihre Gehstöcke und eine Katze sind in der Nähe.',
      },
      previousAlt: {
        nl: 'Portretillustratie van Inge uit de xPEDitie Pijn-verhalen',
        en: 'Portrait illustration of Inge from the xPEDitie Pain stories',
        de: 'Porträtillustration von Inge aus den xPEDition-Schmerz-Geschichten',
      },
    },
    {
      id: 'esther',
      label: 'Esther',
      path: '/static/images/xped/xped-esther.png',
      alt: {
        nl: 'Een moeder ligt op haar rug en speelt vliegtuigje met haar kind.',
        en: 'A mother lies on her back and lifts her child into the air to play aeroplane.',
        de: 'Eine Mutter liegt auf dem Rücken und spielt mit ihrem Kind Flieger.',
      },
      previousAlt: {
        nl: 'Portretillustratie van Esther uit de xPEDitie Pijn-verhalen',
        en: 'Portrait illustration of Esther from the xPEDitie Pain stories',
        de: 'Porträtillustration von Esther aus den xPEDition-Schmerz-Geschichten',
      },
    },
    {
      id: 'arts',
      label: 'Arts & patiënt',
      path: '/static/images/xped/xped-arts.png',
      alt: {
        nl: 'Een arts en een patiënt staan naast elkaar in gesprek.',
        en: 'A clinician and a patient stand side by side in conversation.',
        de: 'Eine Ärztin und ein Patient stehen nebeneinander im Gespräch.',
      },
      previousAlt: {
        nl: 'Illustratie van een zorgverlener in gesprek met een patiënt',
        en: 'Illustration of a clinician talking with a patient',
        de: 'Illustration einer Fachperson im Gespräch mit einer Patientin oder einem Patienten',
      },
    },
    {
      id: 'wandelen',
      label: 'Wandelen',
      path: '/static/images/xped/xped-wandelen.png',
      alt: {
        nl: 'Twee volwassenen wandelen met een kind op de schouders. Een van de wandelaars draagt een beenprothese.',
        en: 'Two adults walk with a child riding on shoulders. One walker wears a leg prosthesis.',
        de: 'Zwei Erwachsene gehen spazieren, ein Kind sitzt auf den Schultern. Eine Person trägt eine Beinprothese.',
      },
      previousAlt: {
        nl: 'Illustratie van iemand die rustig buiten wandelt langs een pad',
        en: 'Illustration of a person walking calmly along an outdoor path',
        de: 'Illustration einer Person beim ruhigen Spaziergang auf einem Weg',
      },
    },
    {
      id: 'brein-mascotte',
      label: 'Brein mascotte',
      path: '/static/images/xped/xped-brein-mascotte-met-gloeilamp.png',
      alt: {
        nl: 'Illustratie van het xPED-brein met een brandende gloeilamp voor inzicht',
        en: 'Illustration of the xPED brain character holding a lit lightbulb for insight',
        de: 'Illustration der xPED-Gehirnfigur mit einer leuchtenden Glühbirne',
      },
    },
    {
      id: 'icon-brein',
      label: 'Icon: Brein',
      path: '/static/images/xped/icon-brein.png',
      alt: {
        nl: 'Pictogram van een brein als symbool voor het zenuwstelsel',
        en: 'Brain icon representing the nervous system',
        de: 'Gehirn-Symbol für das Nervensystem',
      },
    },
    {
      id: 'icon-lamp',
      label: 'Icon: Inzicht',
      path: '/static/images/xped/icon-lamp.png',
      alt: {
        nl: 'Pictogram van een gloeilamp als symbool voor een inzicht',
        en: 'Lightbulb icon representing an insight',
        de: 'Glühbirnen-Symbol für eine Erkenntnis',
      },
    },
    {
      id: 'icon-sociaal',
      label: 'Icon: Sociaal',
      path: '/static/images/xped/icon-sociaal.png',
      alt: {
        nl: 'Pictogram van mensen samen als symbool voor sociale steun',
        en: 'People icon representing social support',
        de: 'Personen-Symbol für soziale Unterstützung',
      },
    },
    {
      id: 'icon-voetstappen',
      label: 'Icon: Stappen',
      path: '/static/images/xped/icon-voetstappen.png',
      alt: {
        nl: 'Pictogram van voetstappen als symbool voor kleine haalbare stappen',
        en: 'Footsteps icon representing small achievable steps',
        de: 'Fußspuren-Symbol für kleine machbare Schritte',
      },
    },
    {
      id: 'logo-nl',
      label: 'xPED Logo',
      path: '/static/images/xped/logo_nl.svg',
      alt: {
        nl: 'Logo van xPEDitie Pijn',
        en: 'xPEDitie Pain logo',
        de: 'Logo von xPEDition Schmerz',
      },
    },
    {
      id: 'checklist', academyOnly: true,
      label: 'Vragenlijst', labels: { nl: 'Vragenlijst', de: 'Fragebogen', en: 'Checklist' },
      path: '/static/images/xped/checklist.png',
      alt: { nl: 'Een lijst met afgevinkte vakjes.', de: 'Eine Liste mit abgehakten Kästchen.', en: 'A list with ticked boxes.' },
    },
    {
      id: 'samen-op-route', academyOnly: true,
      label: 'Samen op pad', labels: { nl: 'Samen op pad', de: 'Gemeinsam unterwegs', en: 'Travelling together' },
      path: '/static/images/xped/academy-together.webp',
      alt: { nl: 'Drie mensen verkennen samen een blauwe route. Eén van hen kijkt vanuit een rolstoel door een verrekijker.', de: 'Drei Menschen erkunden gemeinsam einen blauen Weg. Eine Person schaut vom Rollstuhl aus durch ein Fernglas.', en: 'Three people explore a blue trail together. One looks through binoculars from a wheelchair.' },
    },
    {
      id: 'rustmoment', academyOnly: true,
      label: 'Rustmoment', labels: { nl: 'Rustmoment', de: 'Ruhepause', en: 'A moment of rest' },
      path: '/static/images/xped/academy-rest.webp',
      alt: { nl: 'Een persoon zit met gekruiste benen.', de: 'Eine Person sitzt im Schneidersitz.', en: 'A person sits cross-legged.' },
    },
    {
      id: 'eerste-stappen', academyOnly: true,
      label: 'Eerste stappen', labels: { nl: 'Eerste stappen', de: 'Erste Schritte', en: 'First steps' },
      path: '/static/images/xped/academy-steps.webp',
      alt: { nl: 'Een spoor van mintgroene voetstappen.', de: 'Eine Spur mintgrüner Fußabdrücke.', en: 'A trail of mint-green footprints.' },
    },
  ];

  // Natural [width, height] of the first-party illustrations, with the narrower WebP
  // renditions each one ships. Stored courses keep their PNG paths; every PNG here
  // also has a same-size `<name>.webp`, and `<name>-<width>.webp` for each width.
  var XPED_ART = {
    'academy-choices': [529, 514, []],
    'academy-detour': [544, 690, []],
    'academy-finish': [798, 690, []],
    'academy-library': [811, 690, []],
    'academy-mark': [354, 192, []],
    'academy-rest': [218, 228, []],
    'academy-steps': [163, 214, []],
    'academy-together': [840, 331, []],
    'academy-welcome': [435, 588, []],
    'bed-en-slaap': [197, 214, [96]],
    'checklist': [301, 301, [96, 192]],
    'brein-symbool': [241, 241, [96]],
    'gesprek-aan-tafel-met-flipover': [1254, 1254, [96, 192, 600]],
    'gesprek': [287, 249, [96, 192]],
    'gloeilamp': [241, 241, [96]],
    'groep-mensen': [301, 301, [96, 192]],
    'icon-brein': [301, 301, [96, 192]],
    'icon-lamp': [301, 301, [96, 192]],
    'icon-sociaal': [301, 301, [96, 192]],
    'icon-voetstappen': [301, 301, [96]],
    'samen-oefenen-en-balans': [481, 480, [96, 192]],
    'samen-op-pad-met-route': [1229, 485, [96, 192, 600]],
    'samen-steun-en-verbinding': [600, 506, [96, 192]],
    'sterke-arm': [271, 271, [96, 192]],
    'thuis-lezen-en-rusten': [868, 842, [96, 192, 600]],
    'twee-mensen-met-drinkbekers': [903, 619, [96, 192, 600]],
    'verandering-met-pijlen': [259, 292, [96]],
    'voetstappen-mint': [271, 271, [96, 192]],
    'xped-arts': [1505, 1031, [96, 192, 600]],
    'xped-beeldmerk-kleur': [307, 154, [96]],
    'xped-brein-mascotte-met-gloeilamp': [1254, 1254, [96, 192, 600]],
    'xped-esther': [961, 959, [96, 192, 600]],
    'xped-inge': [964, 935, [96, 192, 600]],
    'xped-jan': [1210, 1009, [96, 192, 600]],
    'xped-wandelaar-met-kaart': [1024, 1536, [96, 192, 600]],
    'xped-wandelen': [621, 839, [96, 192]],
  };
  var XPED_ART_DIR = '/static/images/xped/';

  // Recognises a stored illustration path, its WebP twin or one of its renditions.
  function xpedArt(path) {
    var match = /^\/static\/images\/xped\/([a-z0-9-]+)\.(png|webp)$/.exec(String(path || ''));
    if (!match) return null;
    var name = match[1];
    if (!Object.prototype.hasOwnProperty.call(XPED_ART, name)) {
      var sized = /^(.+)-(\d+)$/.exec(name);
      var base = sized && match[2] === 'webp' && Object.prototype.hasOwnProperty.call(XPED_ART, sized[1]) ? XPED_ART[sized[1]] : null;
      if (!base || base[2].indexOf(Number(sized[2])) < 0) return null;
      name = sized[1];
    }
    var entry = XPED_ART[name];
    return { name: name, width: entry[0], height: entry[1], widths: entry[2] };
  }

  // The same-size WebP for a stored PNG illustration path; other paths are returned unchanged.
  function optimizedXpedPath(path) {
    var art = /\.png$/.test(path) ? xpedArt(path) : null;
    return art ? XPED_ART_DIR + art.name + '.webp' : path;
  }

  // Responsive attributes for drawing an illustration inside a CSS box of at most
  // `box.width` × `box.height` pixels (object-fit: contain). Returns null for other media.
  function xpedImageSources(path, box) {
    var art = xpedArt(path);
    if (!art) return null;
    var full = XPED_ART_DIR + art.name + '.webp';
    var drawn = art.width;
    if (box) drawn = Math.min(box.width || Infinity, box.height ? box.height * art.width / art.height : Infinity, art.width);
    var candidates = art.widths.map(function (width) { return { url: XPED_ART_DIR + art.name + '-' + width + '.webp', width: width }; });
    candidates.push({ url: full, width: art.width });
    // Without srcset support the fallback still suits a sharp (2x) screen.
    var fallback = candidates.find(function (candidate) { return candidate.width >= drawn * 2; }) || candidates[candidates.length - 1];
    return {
      src: box ? fallback.url : full,
      srcset: box && candidates.length > 1 ? candidates.map(function (candidate) { return candidate.url + ' ' + candidate.width + 'w'; }).join(', ') : '',
      sizes: box && candidates.length > 1 ? Math.max(1, Math.ceil(drawn)) + 'px' : '',
      width: art.width,
      height: art.height,
    };
  }

  // Sets size-aware sources and intrinsic dimensions on an <img> for an illustration path.
  // Returns false (leaving the image untouched) for uploads and unknown media.
  function applyXpedImage(img, path, box) {
    var sources = xpedImageSources(path, box);
    if (!img || !sources) return false;
    img.width = sources.width;
    img.height = sources.height;
    img.decoding = 'async';
    if (sources.srcset) {
      img.sizes = sources.sizes;
      img.srcset = sources.srcset;
    } else {
      img.removeAttribute('srcset');
      img.removeAttribute('sizes');
    }
    img.src = sources.src;
    return true;
  }

  XPED_ASSETS.forEach(function (asset) {
    var art = xpedArt(asset.path);
    if (art) {
      asset.width = art.width;
      asset.height = art.height;
    }
  });

  var BLOCK_CATEGORIES = [
    { key: 'explain', label: uiText('Explain & illustrate') },
    { key: 'ask', label: uiText('Ask a question') },
    { key: 'pain_tools', label: uiText('Pain education tools') },
    { key: 'advanced', label: uiText('Advanced') },
  ];

  var BLOCK_CATALOG = [
    { type: 'richtext', category: 'explain', label: uiText('Heading & Text'), desc: uiText('Clean readable explanation or story section.'), aliases: ['tekst', 'alinea', 'kop', 'uitleg', 'paragraph', 'text', 'absatz', 'überschrift'] },
    { type: 'video', category: 'explain', label: uiText('YouTube / Vimeo Video'), desc: uiText('Privacy-friendly embed with optional start/end timestamps.'), aliases: ['filmpje', 'youtube', 'vimeo', 'clip', 'uitlegvideo', 'erklärvideo'] },
    { type: 'image', category: 'explain', label: uiText('Image & Visual'), desc: uiText('Upload photo or pick an official xPED illustration.'), aliases: ['afbeelding', 'foto', 'illustratie', 'plaatje', 'bild', 'grafik', 'picture'] },
    { type: 'audio', category: 'explain', label: uiText('Audio Exercise'), desc: uiText('Breathing, pacing, or spoken explanation player.'), aliases: ['geluid', 'ademhaling', 'ontspanning', 'luisteren', 'podcast', 'atmung', 'hörbeitrag'] },
    { type: 'callout', category: 'explain', label: uiText('Key Takeaway'), desc: uiText('Bio / Psycho / Social / Tip highlight card.'), aliases: ['tip', 'inzicht', 'kader', 'samenvatting', 'hinweis', 'merksatz', 'highlight'] },
    { type: 'story', category: 'explain', label: uiText('Patient / Expert Story'), desc: uiText('Authentic quote card with optional portrait.'), aliases: ['verhaal', 'citaat', 'ervaring', 'patiënt', 'quote', 'case', 'geschichte', 'zitat'] },
    { type: 'sources', category: 'explain', label: uiText('Scientific Sources'), desc: uiText('Collapsible academic references drawer.'), aliases: ['bronnen', 'bron', 'referentie', 'literatuur', 'doi', 'citation', 'references', 'quellen'] },
    { type: 'stat_highlight', category: 'explain', label: uiText('Stat & Bar Highlight'), desc: uiText('Large visual percentage or number with bar and source.'), aliases: ['cijfer', 'percentage', 'statistiek', 'balk', 'onderzoek', 'scan', 'kennzahl', 'prozent'] },
    { type: 'mcq', category: 'ask', label: uiText('Multiple Choice / Poll'), desc: uiText('Single or multi-select with optional peer stats & feedback.'), aliases: ['meerkeuze', 'peiling', 'poll', 'quiz', 'vraag', 'umfrage', 'auswahlfrage'] },
    { type: 'myth_fact', category: 'ask', label: uiText('Myth vs. Fact'), desc: uiText('Modern accessible Feit of Fabel reveal card.'), aliases: ['feit', 'fabel', 'stelling', 'waar', 'onwaar', 'mythos', 'fakt', 'statement'] },
    { type: 'scale', category: 'ask', label: uiText('Confidence Slider'), desc: uiText('Mentimeter-style 0–10 belief or readiness scale.'), aliases: ['schaal', 'schuifbalk', 'slider', 'score', 'cijfer', 'skala', 'regler'] },
    { type: 'reflection', category: 'ask', label: uiText('Open Reflection'), desc: uiText('Written response that course authors can read.'), aliases: ['reflectie', 'open vraag', 'schrijven', 'gedachten', 'reflexion', 'freitext'] },
    { type: 'wordcloud', category: 'ask', label: uiText('Word Cloud'), desc: uiText('Quick 1–3 word associations with optional peer cloud.'), aliases: ['woordenwolk', 'associatie', 'kernwoorden', 'wortwolke', 'tags'] },
    { type: 'ranking', category: 'ask', label: uiText('Priority Ranking'), desc: uiText('Order personal values, activities, or coping tips.'), aliases: ['rangschikken', 'volgorde', 'prioriteit', 'sortieren', 'rangfolge'] },
    { type: 'hotspot', category: 'ask', label: uiText('Pin on Image'), desc: uiText('Interactive diagram hotspots with text fallback.'), aliases: ['hotspot', 'pin', 'aanwijzen', 'diagram', 'kaart', 'bildpunkte'] },
    { type: 'balance_scale', category: 'pain_tools', label: uiText('Balance Scale (Waage)'), desc: uiText('Interactive scale of load and resources.'), aliases: ['weegschaal', 'belasting', 'belastbaarheid', 'balans', 'waage', 'belastung', 'belastbarkeit', 'ressourcen'] },
    { type: 'bps_triad', category: 'pain_tools', label: uiText('Biopsychosocial Triad'), desc: uiText('Interactive Bio · Psycho · Sociaal explorer.'), aliases: ['bps', 'biopsychosociaal', 'driehoek', 'pijlers', 'biopsychosozial'] },
    { type: 'mini_plan', category: 'pain_tools', label: uiText('Personal Mini-Plan'), desc: uiText('Action chip selector compiled into printable summary.'), aliases: ['actieplan', 'doel', 'kleine stap', 'mini-plan', 'plan', 'ziel', 'schritte'] },
    { type: 'image_choice', category: 'ask', academyOnly: true, label: uiText('model.imageChoice'), desc: uiText('model.imageChoiceHelp'), aliases: ['plaatjes', 'plaatjeskeuze', 'afbeelding', 'drie vakken', 'foto', 'keuze', 'check-up', 'bildauswahl', 'bilder'] },
    { type: 'profile_form', category: 'ask', academyOnly: true, label: uiText('model.profileForm'), desc: uiText('model.profileFormHelp'), aliases: ['dataverzameling', 'gegevens', 'over jou', 'achtergrond', 'opleiding', 'werk', 'pensioen', 'sport', 'profiel', 'daten', 'ausbildung', 'arbeit'] },
    { type: 'image_cards', category: 'explain', academyOnly: true, label: uiText('model.imageCards'), desc: uiText('model.imageCardsHelp'), aliases: ['drie vakken', 'kaarten', 'kolommen', 'plaatjes', 'vergelijken', 'karten', 'drei felder'] },
    { type: 'data_table', category: 'explain', academyOnly: true, label: uiText('model.dataTable'), desc: uiText('model.dataTableHelp'), aliases: ['tabel', 'cijfers', 'onderzoek', 'percentages', 'tabelle', 'zahlen'] },
    { type: 'statement_flip', category: 'pain_tools', academyOnly: true, label: uiText('model.statementFlip'), desc: uiText('model.statementFlipHelp'), aliases: ['nocebo', 'placebo', 'omdraaien', 'omdraaikaart', 'uitspraken', 'gedachten', 'negatief', 'positief', 'tegenhanger', 'flip', 'umdrehen', 'aussagen', 'gedanken'] },
    { type: 'custom_visual', category: 'advanced', label: uiText('Custom SVG / Animation Slot'), desc: uiText('Reserve a stage for a coding agent SVG/animation or pick a built-in pain animation.'), aliases: ['svg', 'animatie', 'custom', 'visualisatie', 'agent', 'animation', 'grafikslot'] },
  ];

  var HOTSPOT_PIN_COLORS = [
    { hex: '#0072CE', label: uiText('xPED Blue'), text: '#FFFFFF' },
    { hex: '#062940', label: uiText('Deep Navy'), text: '#FFFFFF' },
    { hex: '#009C67', label: uiText('Emerald Mint'), text: '#FFFFFF' },
    { hex: '#C98A00', label: uiText('Warm Amber'), text: '#FFFFFF' },
    { hex: '#D63B4F', label: uiText('Coral Red'), text: '#FFFFFF' },
    { hex: '#5C4CE6', label: uiText('Indigo'), text: '#FFFFFF' },
  ];

  function pinTextColor(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return '#ffffff';
    var channels = hex.slice(1).match(/../g).map(function (v) {
      var s = parseInt(v, 16) / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    var luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    return luminance > 0.179 ? '#000000' : '#ffffff';
  }

  var SCALE_ANCHOR_PRESETS = [
    {
      id: 'agreement',
      label: uiText('Agreement (0–10)'),
      min: 0,
      max: 10,
      minLabel: { nl: 'Helemaal oneens', en: 'Strongly disagree', de: 'Stimme gar nicht zu' },
      maxLabel: { nl: 'Helemaal eens', en: 'Strongly agree', de: 'Stimme voll zu' },
    },
    {
      id: 'confidence',
      label: uiText('Confidence (0–10)'),
      min: 0,
      max: 10,
      minLabel: { nl: 'Geen vertrouwen', en: 'Not confident at all', de: 'Gar kein Vertrauen' },
      maxLabel: { nl: 'Volledig vertrouwen', en: 'Completely confident', de: 'Volles Vertrauen' },
    },
    {
      id: 'readiness',
      label: uiText('Readiness to try (0–10)'),
      min: 0,
      max: 10,
      minLabel: { nl: 'Nog niet klaar', en: 'Not ready yet', de: 'Noch nicht bereit' },
      maxLabel: { nl: 'Helemaal klaar om te starten', en: 'Ready to start', de: 'Bereit loszulegen' },
    },
    {
      id: 'impact',
      label: uiText('Daily impact (0–10)'),
      min: 0,
      max: 10,
      minLabel: { nl: 'Geen invloed', en: 'No impact', de: 'Kein Einfluss' },
      maxLabel: { nl: 'Grote invloed', en: 'Major impact', de: 'Starker Einfluss' },
    },
  ];

  var EXPEDITION_TEMPLATES = {
    blank: {
      key: 'blank',
      label: uiText('Clean Blank Canvas (1 empty station)'),
      stations: 1,
      steps: 1,
      minutes: 5,
      summary: uiText('Start from scratch with one neutral station and one blank step.'),
      outline: [uiText('Station 1 · Blank starter step')],
    },
    'bps-skeleton': {
      key: 'bps-skeleton',
      label: uiText('Biopsychosocial 3-Station Skeleton (Bio · Psycho · Social)'),
      stations: 3,
      steps: 7,
      minutes: 15,
      summary: uiText('Three pre-structured BPS stations with opening question, video, triad, balance scale, and mini-plan.'),
      outline: [
        uiText('Station 1 (Bio) · Opening question, video & reflection'),
        uiText('Station 2 (Psycho) · BPS overview, slider & sources'),
        uiText('Station 3 (Social) · Balance scale & mini-plan'),
      ],
    },
    showcase: {
      key: 'showcase',
      label: uiText('xPED Showcase Example (2 stations with sample blocks)'),
      stations: 2,
      steps: 5,
      minutes: 10,
      summary: uiText('Ready-to-preview pilot with a filled Myth vs. Fact, explainer step, balance scale, and mini-plan.'),
      outline: [
        uiText('Station 1 · Myth vs. Fact, video & reflection'),
        uiText('Station 2 · Balance scale & personal mini-plan'),
      ],
    },
    'wij-teams-live': {
      key: 'wij-teams-live',
      label: uiText('library.templateWij'),
      stations: 4,
      steps: 22,
      minutes: 60,
      summary: uiText('library.templateWijSummary'),
      outline: [
        uiText('library.templateWijO1'),
        uiText('library.templateWijO2'),
        uiText('library.templateWijO3'),
        uiText('library.templateWijO4'),
      ],
    },
    'bedrijven-fysiek': {
      key: 'bedrijven-fysiek',
      label: uiText('library.templateBedrijven'),
      stations: 5,
      steps: 15,
      minutes: 25,
      summary: uiText('library.templateBedrijvenSummary'),
      outline: [
        uiText('library.templateBedrijvenO1'),
        uiText('library.templateBedrijvenO2'),
        uiText('library.templateBedrijvenO3'),
        uiText('library.templateBedrijvenO4'),
        uiText('library.templateBedrijvenO5'),
      ],
    },
  };

  /* The words of a balance that an Academy author can write (XpedBalance.TEXTS), with the name of each field. A block
     holds one only once it is written; an empty one shows the built-in word. */
  var BALANCE_TEXTS = {
    textChooseScore: uiText('balanceTexts.chooseScore'),
    textHint: uiText('balanceTexts.hint'),
    textEmpty: uiText('balanceTexts.empty'),
    textHeavier: uiText('balanceTexts.heavier'),
    textEven: uiText('balanceTexts.even'),
    textLighter: uiText('balanceTexts.lighter'),
    textLoadQuestion: uiText('balanceTexts.loadQuestion'),
    textLoadLow: uiText('balanceTexts.loadLow'),
    textLoadHigh: uiText('balanceTexts.loadHigh'),
    textResourceQuestion: uiText('balanceTexts.resourceQuestion'),
    textResourceLow: uiText('balanceTexts.resourceLow'),
    textResourceHigh: uiText('balanceTexts.resourceHigh'),
    textAddTile: uiText('balanceTexts.addTile'),
    textAdd: uiText('balanceTexts.add'),
    textAddName: uiText('balanceTexts.addName'),
    textAddPlaceholder: uiText('balanceTexts.addPlaceholder'),
    textArea: uiText('balanceTexts.area'),
    textAddButton: uiText('balanceTexts.addButton'),
    textNeedName: uiText('balanceTexts.needName'),
    textNeedScore: uiText('balanceTexts.needScore'),
    textOwnFull: uiText('balanceTexts.ownFull'),
    textDone: uiText('balanceTexts.done'),
    textRemove: uiText('balanceTexts.remove'),
    textOther: uiText('balanceTexts.other'),
    textTipsTitle: uiText('balanceTexts.tipsTitle'),
  };

  var FIELD_LABELS = {
    ...BALANCE_TEXTS,
    'summaryTitle': uiText('Title'), 'summaryIntro': uiText('Introduction'), 'summaryPlanHeading': uiText('Mini-plan heading'), 'summaryClosing': uiText('Closing text'),
    heading: uiText('Heading'),
    body: uiText('Body text'),
    title: uiText('Title'),
    subtitle: uiText('Subtitle'),
    caption: uiText('Caption'),
    transcript: uiText('Transcript'),
    alt: uiText('Image description (alt text)'),
    sideHeading: uiText('Side panel heading'),
    sideBody: uiText('Side panel text'),
    description: uiText('Description'),
    speakerRole: uiText('Speaker role'),
    speakerName: uiText('Speaker name'),
    agentBrief: uiText('Designer brief'),
    quote: uiText('Quote'),
    question: uiText('Question'),
    explanation: uiText('Explanation'),
    statement: uiText('Statement'),
    mythLabel: uiText('First answer'),
    factLabel: uiText('Second answer'),
    sourceLabel: uiText('Source label'),
    minLabel: uiText('Low end label'),
    maxLabel: uiText('High end label'),
    lowLabel: uiText('Low end label'),
    highLabel: uiText('High end label'),
    feedback: uiText('Feedback'),
    prompt: uiText('Prompt'),
    placeholder: uiText('Input placeholder'),
    helperNote: uiText('Helper note'),
    instruction: uiText('Instruction'),
    intro: uiText('Introduction'),
    loadLabel: uiText('Load side label'),
    resourceLabel: uiText('Resources side label'),
    overloadTip: uiText('Overload guidance'),
    balancedTip: uiText('Balanced guidance'),
    bioTitle: uiText('Biological heading'),
    bioBody: uiText('Biological explanation'),
    psychoTitle: uiText('Psychological heading'),
    psychoBody: uiText('Psychological explanation'),
    socialTitle: uiText('Social heading'),
    socialBody: uiText('Social explanation'),
    negativeTitle: uiText('Heading of the negative side'),
    positiveTitle: uiText('Heading of the positive side'),
    options: uiText('Option'),
    items: uiText('Item'),
    pins: uiText('Pin'),
    factors: uiText('Factor'),
    suggestions: uiText('Suggestion'),
    label: uiText('Label'),
    detail: uiText('Detail'),
    citation: uiText('Reference'),
  };

  // The two sides of a statement that turns around, in place of the names other lists use.
  var STATEMENT_LABELS = { label: uiText('Negative statement'), detail: uiText('Positive counterpart') };

  function getBlockMeta(type) {
    for (var i = 0; i < BLOCK_CATALOG.length; i += 1) {
      if (BLOCK_CATALOG[i].type === type) return BLOCK_CATALOG[i];
    }
    return { type: type, category: 'explain', label: type || 'Block', desc: '', aliases: [] };
  }

  function normalizeCitationLink(raw) {
    var text = String(raw || '').trim();
    if (!text) return { url: '', label: '', host: '' };
    var doiMatch = text.match(/^(?:doi:\s*)?(10\.\d{4,9}\/\S+)$/i);
    if (doiMatch) {
      var doi = doiMatch[1];
      return { url: 'https://doi.org/' + doi, label: 'DOI: ' + doi, host: 'doi.org' };
    }
    try {
      var parsed = new URL(text);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { url: '', label: '', host: '' };
      var host = (parsed.hostname || '').replace(/^www\./, '');
      var label = host === 'doi.org' ? ('DOI: ' + parsed.pathname.replace(/^\/+/, '')) : host;
      return { url: parsed.href, label: label, host: host };
    } catch (_e) {
      return { url: '', label: '', host: '' };
    }
  }

  // Every source a step names: reference lists, key figures, percentages and myth/fact answers.
  // The same link or the same text is listed once, with its most complete wording.
  function collectStepSources(blocks, lang, defaultLang) {
    var items = [];
    var byKey = Object.create(null);
    function add(citation, url) {
      var text = getLocalized(citation, lang, defaultLang).trim();
      var link = normalizeCitationLink(url).url;
      if (!text && !link) return;
      var linkKey = link && 'url:' + link.toLowerCase().replace(/\/+$/, '');
      var textKey = text && 'text:' + text.toLowerCase();
      var known = (linkKey && byKey[linkKey]) || (textKey && byKey[textKey]);
      if (!known) {
        known = { text: '', url: '', citation: null };
        items.push(known);
      }
      if (text.length > known.text.length) {
        known.text = text;
        known.citation = citation;
      }
      known.url = known.url || link;
      if (linkKey) byKey[linkKey] = known;
      if (textKey) byKey[textKey] = known;
    }
    (blocks || []).forEach(function (block) {
      var data = block.data || {};
      if (block.type === 'sources') (data.items || []).forEach(function (item) { add(item.citation, item.url); });
      else if (block.type === 'stat_highlight' || block.type === 'myth_fact' || block.type === 'data_table') add(data.sourceLabel, data.sourceUrl);
      else if (block.type === 'custom_visual' && data.preset === 'percentage') add(data.citation, data.sourceUrl);
    });
    return items;
  }

  // "Bron" or "Bronnen (3)", unless the author gave the list a heading of its own.
  function sourcesTitle(blocks, count, lang, defaultLang) {
    var own = (blocks || []).map(function (block) {
      return block.type === 'sources' ? getLocalized((block.data || {}).title, lang, defaultLang).trim() : '';
    }).find(Boolean) || '';
    if (own && !/^(bron(nen)?|sources?|quellen?)$/i.test(own)) return own;
    return count > 1 ? ui(lang, 'sourcesBarMany', { n: count }) : ui(lang, 'sourcesBar');
  }

  function scaleRange(data) {
    return (data.min ?? 0) + '–' + (data.max ?? 10);
  }

  // Authors often type the number themselves ("0 = nog niet"), so it is added only when it is missing.
  function scaleEndLabel(value, label) {
    var text = String(label || '').trim();
    if (!text) return String(value);
    return new RegExp('^' + value + '(?!\\d)').test(text) ? text : value + ' · ' + text;
  }

  // The choices of one background question. Removed choices stay only in the results.
  function profileOptions(data, questionId) {
    return (data.options || []).filter(function (option) { return option.question === questionId && !option.retired; });
  }

  // A check-up asks an earlier picture question again and always has that question's choices.
  function syncCheckups(exp) {
    var earlier = {};
    (exp.modules || []).forEach(function (mod) {
      (mod.steps || []).forEach(function (step) {
        (step.blocks || []).forEach(function (block) {
          if (block.type !== 'image_choice') return;
          var first = earlier[block.data.checkupOf];
          if (first) {
            block.data.options = JSON.parse(JSON.stringify(first.data.options));
            block.settings.allowMultiple = first.settings.allowMultiple;
          } else {
            block.data.checkupOf = '';
            earlier[block.id] = block;
          }
        });
      });
    });
  }

  function hasMeaningfulAnswer(val) {
    if (val === null || val === undefined) return false;
    if (typeof val === 'number') return Number.isFinite(val);
    if (typeof val === 'boolean') return true;
    if (typeof val === 'string') return val.trim().length > 0;
    if (Array.isArray(val)) return val.length > 0;
    if (typeof val === 'object') {
      if (Array.isArray(val.ids) || Array.isArray(val.custom)) {
        return ((val.ids && val.ids.length) || 0) + ((val.custom && val.custom.length) || 0) > 0;
      }
      return Object.keys(val).length > 0;
    }
    return false;
  }

  var MAX_FACTORS = 30;
  /* The standard items of the balance: id, side, group, then the name, the question and what scores 1 and 5 mean,
     each in Dutch, English and German, then the Instagram post for a high score and whether the item starts hidden. */
  var BALANCE_FACTORS = [
    ['sleep', 'load', 'bio', ['Slecht slapen', 'Sleeping badly', 'Schlecht schlafen'],
      ['Hoe vaak slaap je slecht?', 'How often do you sleep badly?', 'Wie oft schlafen Sie schlecht?'],
      ['Af en toe', 'Now and then', 'Ab und zu'], ['Bijna elke nacht', 'Almost every night', 'Fast jede Nacht'], 'DZaELprlpcO'],
    ['tired', 'load', 'bio', ['Moe zijn', 'Being tired', 'Müde sein'],
      ['Hoe vaak ben je moe?', 'How often are you tired?', 'Wie oft sind Sie müde?'],
      ['Af en toe', 'Now and then', 'Ab und zu'], ['Bijna altijd', 'Almost always', 'Fast immer'], 'DZCn1OxFQix'],
    ['move', 'load', 'psycho', ['Bang om te bewegen', 'Afraid to move', 'Angst vor Bewegung'],
      ['Hoeveel houdt angst je tegen om te bewegen?', 'How much does fear hold you back from moving?', 'Wie sehr hält Angst Sie vom Bewegen ab?'],
      ['Een beetje', 'A little', 'Ein wenig'], ['Heel veel', 'A lot', 'Sehr stark'], 'DPv0H9YgObK'],
    ['fear', 'load', 'psycho', ['Angst of ongerust zijn', 'Fear or unease', 'Angst oder Unruhe'],
      ['Hoe vaak voel je je angstig of ongerust?', 'How often do you feel anxious or uneasy?', 'Wie oft fühlen Sie sich ängstlich oder unruhig?'],
      ['Af en toe', 'Now and then', 'Ab und zu'], ['Bijna altijd', 'Almost always', 'Fast immer'], 'DU-cuh6kSkQ'],
    ['worry', 'load', 'psycho', ['Zorgen of piekeren', 'Worries or brooding', 'Sorgen oder Grübeln'],
      ['Hoe vaak pieker je?', 'How often do you worry?', 'Wie oft grübeln Sie?'],
      ['Af en toe', 'Now and then', 'Ab und zu'], ['Bijna de hele dag', 'Almost all day', 'Fast den ganzen Tag'], 'DWYkhRBjRyl'],
    ['mind', 'load', 'psycho', ['Veel aan je hoofd', 'A lot on your mind', 'Viel im Kopf'],
      ['Hoe vol zit je hoofd?', 'How full is your head?', 'Wie voll ist Ihr Kopf?'],
      ['Een beetje', 'A little', 'Ein wenig'], ['Overvol', 'Too full', 'Übervoll'], 'DbXzn0Ul7nK'],
    ['workload', 'load', 'social', ['Werkdruk', 'Work pressure', 'Arbeitsdruck'],
      ['Hoe hoog is je werkdruk?', 'How high is your work pressure?', 'Wie hoch ist Ihr Arbeitsdruck?'],
      ['Goed te doen', 'Manageable', 'Gut machbar'], ['Te hoog', 'Too high', 'Zu hoch'], ''],
    ['workplace', 'load', 'social', ['Niet op je plek op je werk', 'Not at home in your job', 'Am Arbeitsplatz fehl am Platz'],
      ['Hoe vaak voel je je niet op je plek op je werk?', 'How often do you feel out of place at work?', 'Wie oft fühlen Sie sich bei der Arbeit fehl am Platz?'],
      ['Af en toe', 'Now and then', 'Ab und zu'], ['Bijna altijd', 'Almost always', 'Fast immer'], 'DTNJoCkDNkR'],
    ['money', 'load', 'social', ['Geldzaken', 'Money matters', 'Geldsorgen'],
      ['Hoeveel zorgen maak je je over geld?', 'How much do you worry about money?', 'Wie viele Sorgen machen Sie sich um Geld?'],
      ['Een beetje', 'A little', 'Ein wenig'], ['Heel veel', 'A lot', 'Sehr viele'], ''],
    ['alone', 'load', 'social', ['Je alleen voelen', 'Feeling alone', 'Sich allein fühlen'],
      ['Hoe vaak voel je je eenzaam?', 'How often do you feel lonely?', 'Wie oft fühlen Sie sich einsam?'],
      ['Af en toe', 'Now and then', 'Ab und zu'], ['Bijna altijd', 'Almost always', 'Fast immer'], 'DbqNNAUl8ws'],
    ['belief', 'load', 'social', ['Niet geloofd worden', 'Not being believed', 'Nicht ernst genommen werden'],
      ['Hoe vaak merk je dat mensen je pijn niet geloven?', 'How often do you notice that people don\'t believe your pain?', 'Wie oft merken Sie, dass man Ihnen Ihre Schmerzen nicht glaubt?'],
      ['Af en toe', 'Now and then', 'Ab und zu'], ['Bijna altijd', 'Almost always', 'Fast immer'], 'DSHoMzVDPvi'],
    ['gain', 'load', 'psycho', ['Pijn levert soms ook iets op, zoals rust', 'Pain sometimes brings something too, such as rest', 'Schmerz bringt manchmal auch etwas, zum Beispiel Ruhe'],
      ['Hoeveel herken je dit?', 'How much do you recognise this?', 'Wie sehr erkennen Sie das wieder?'],
      ['Een beetje', 'A little', 'Ein wenig'], ['Heel sterk', 'Very much', 'Sehr stark'], '', true],
    ['walk', 'resource', 'bio', ['Wandelen', 'Walking', 'Spazieren gehen'],
      ['Hoeveel helpt wandelen je?', 'How much does walking help you?', 'Wie sehr hilft Ihnen Spazierengehen?'],
      ['Een beetje', 'A little', 'Ein wenig'], ['Heel veel', 'A lot', 'Sehr viel'], 'DfhnSkDjRt0'],
    ['sport', 'resource', 'bio', ['Sporten', 'Exercise', 'Sport treiben'],
      ['Hoeveel helpt sporten je?', 'How much does exercise help you?', 'Wie sehr hilft Ihnen Sport?'],
      ['Een beetje', 'A little', 'Ein wenig'], ['Heel veel', 'A lot', 'Sehr viel'], 'DViSBDOjFnf'],
    ['rest', 'resource', 'bio', ['Korte rustpauzes overdag', 'Short breaks during the day', 'Kurze Pausen am Tag'],
      ['Hoe vaak neem je overdag een korte pauze?', 'How often do you take a short break during the day?', 'Wie oft machen Sie tagsüber eine kurze Pause?'],
      ['Zelden', 'Rarely', 'Selten'], ['Meerdere keren per dag', 'Several times a day', 'Mehrmals am Tag'], 'DbS-p2hl5AM'],
    ['rhythm', 'resource', 'bio', ['Goed slapen', 'Sleeping well', 'Gut schlafen'],
      ['Hoe vaak slaap je goed?', 'How often do you sleep well?', 'Wie oft schlafen Sie gut?'],
      ['Af en toe', 'Now and then', 'Ab und zu'], ['Bijna elke nacht', 'Almost every night', 'Fast jede Nacht'], ''],
    ['relax', 'resource', 'psycho', ['Ontspanning', 'Relaxing', 'Entspannung'],
      ['Hoe vaak lukt het je om te ontspannen?', 'How often do you manage to relax?', 'Wie oft gelingt es Ihnen, sich zu entspannen?'],
      ['Zelden', 'Rarely', 'Selten'], ['Bijna elke dag', 'Almost every day', 'Fast jeden Tag'], 'Dahrf1MF0Ew'],
    ['self', 'resource', 'psycho', ['Tijd voor jezelf', 'Time for yourself', 'Zeit für sich selbst'],
      ['Hoeveel tijd heb je voor jezelf?', 'How much time do you have for yourself?', 'Wie viel Zeit haben Sie für sich selbst?'],
      ['Weinig', 'Little', 'Wenig'], ['Genoeg', 'Enough', 'Genug'], ''],
    ['hobby', 'resource', 'psycho', ['Tijd voor hobby’s', 'Time for hobbies', 'Zeit für Hobbys'],
      ['Hoe vaak maak je tijd voor je hobby’s?', 'How often do you make time for your hobbies?', 'Wie oft nehmen Sie sich Zeit für Ihre Hobbys?'],
      ['Zelden', 'Rarely', 'Selten'], ['Elke week', 'Every week', 'Jede Woche'], 'DcNgTsTF7vS'],
    ['together', 'resource', 'social', ['Tijd met anderen', 'Time with others', 'Zeit mit anderen'],
      ['Hoe vaak ben je met mensen die je graag ziet?', 'How often are you with people you like to see?', 'Wie oft sind Sie mit Menschen zusammen, die Sie gern sehen?'],
      ['Zelden', 'Rarely', 'Selten'], ['Elke week', 'Every week', 'Jede Woche'], 'DbqNNAUl8ws'],
    ['support', 'resource', 'social', ['Steun van anderen', 'Support from others', 'Unterstützung von anderen'],
      ['Hoeveel steun krijg je van mensen om je heen?', 'How much support do you get from the people around you?', 'Wie viel Unterstützung bekommen Sie von Menschen um Sie herum?'],
      ['Weinig', 'Little', 'Wenig'], ['Veel', 'A lot', 'Viel'], 'Db8BAZrF2gp'],
    ['understood', 'resource', 'social', ['Begrip van anderen', 'Understanding from others', 'Verständnis von anderen'],
      ['Hoeveel begrip krijg je voor je pijn?', 'How much understanding do you get for your pain?', 'Wie viel Verständnis bekommen Sie für Ihre Schmerzen?'],
      ['Weinig', 'Little', 'Wenig'], ['Veel', 'A lot', 'Viel'], 'DfH3SuECOXI'],
  ];
  // Dutch and German titles for the posts referenced by stored courses.
  var BALANCE_POSTS = {
    DZaELprlpcO: ['Als pijn je wakker houdt: de 5-4-3-2-1-methode', 'Wenn Schmerz Sie wach hält: die 5-4-3-2-1-Methode'],
    DZCn1OxFQix: ['Energie verdelen: tussen te veel doen en vermijden', 'Energie einteilen: zwischen Überlastung und Vermeidung'],
    DPv0H9YgObK: ['Bang om te bewegen? Pijn als overgevoelige rookmelder', 'Angst vor Bewegung? Schmerz wie ein Rauchmelder'],
    'DU-cuh6kSkQ': ['Angst en pijn versterken elkaar: 3 tips', 'Wie Angst Schmerz verstärkt – und 3 Tipps dagegen'],
    DWYkhRBjRyl: ['Gedachten als volumeknop voor je pijn', 'Gedanken als Lautstärkeregler für Ihren Schmerz'],
    DbXzn0Ul7nK: ['Stress en pijn: wat er in je lichaam gebeurt', 'Stress und Schmerz: was in Ihrem Körper passiert'],
    DTNJoCkDNkR: ['Pijn op het werk: aanpassingen, steun en je rechten', 'Schmerz bei der Arbeit: Anpassungen und Ihre Rechte'],
    DbqNNAUl8ws: ['Eenzaamheid en pijn: wat sociaal contact doet', 'Einsamkeit und Schmerz: was soziale Nähe bewirkt'],
    DSHoMzVDPvi: ['Onzichtbare pijn is echt: 4 pijnmythes ontkracht', 'Unsichtbarer Schmerz ist echt: 4 Schmerzmythen widerlegt'],
    DfhnSkDjRt0: ['Wandelen in het bos: wat het doet met stress', 'Waldspaziergang: was er mit Stress macht'],
    DViSBDOjFnf: ['Sporten en pijn: wat training met je zenuwstelsel doet', 'Sport und Schmerz: Training und Ihr Nervensystem'],
    'DbS-p2hl5AM': ['Belasting spreiden: op tijd pauze, geleidelijk opbouwen', 'Belastung verteilen: rechtzeitig Pausen, schrittweise steigern'],
    Dahrf1MF0Ew: ['3 Tai Chi-oefeningen voor ontspanning', '3 Tai-Chi-Übungen zur Entspannung'],
    DcNgTsTF7vS: ['Hobby\'s bij pijn: zo pas je ze aan op slechte dagen', 'Hobbys bei Schmerz: so passen Sie sie an schlechte Tage an'],
    Db8BAZrF2gp: ['Steun van lotgenoten: wat een zelfhulpgroep biedt', 'Selbsthilfegruppe: was Betroffene einander geben'],
    DfH3SuECOXI: ['Het masker van \'het gaat goed\': open zijn over pijn', 'Die Maske „Mir geht\'s gut“: offen über Schmerz reden'],
  };
  /* The standard choices for the balance. Their ids stay the same, so missing ones can be put back. An item keeps
     the title of its post, so learner pages need not load the list of posts. */
  function balanceFactors() {
    return BALANCE_FACTORS.map(function (row) {
      var factor = { id: 'std_' + row[0], label: loc.apply(null, row[3]), category: row[1], domain: row[2],
        question: loc.apply(null, row[4]), lowLabel: loc.apply(null, row[5]), highLabel: loc.apply(null, row[6]) };
      var title = BALANCE_POSTS[row[7]];
      if (title) {
        factor.post = row[7];
        factor.postTitle = loc(title[0], title[0], title[1]);
      }
      if (row[8]) factor.hidden = true;
      return factor;
    });
  }

  /* One title for the lobby, the phone, the player and everything people take home. */
  function expeditionTitle(exp, lang) {
    var start = exp.startPage || {};
    return getLocalized(start.title, lang, exp.defaultLanguage) || getLocalized(exp.localizedTitle, lang, exp.defaultLanguage) || exp.title || 'xPEDitie Pijn';
  }

  /* The name the author gave the expedition, as it stands in the library. */
  function courseName(exp, lang) {
    return (lang !== exp.defaultLanguage && exp.localizedTitle && exp.localizedTitle[lang]) || exp.title || expeditionTitle(exp, lang);
  }

  function normalizeMiniPlanAnswer(raw, suggestions) {
    var list = Array.isArray(suggestions) ? suggestions : [];
    var validIds = new Set(list.map(function (item) { return item.id; }));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return {
        ids: Array.from(new Set(Array.isArray(raw.ids) ? raw.ids.filter(function (id) { return validIds.has(id); }) : [])),
        custom: Array.from(new Set(Array.isArray(raw.custom) ? raw.custom.filter(function (item) { return typeof item === 'string' && item.trim(); }) : [])),
      };
    }
    var ids = new Set();
    var custom = new Set();
    (Array.isArray(raw) ? raw : []).forEach(function (entry) {
      var text = String(entry || '').trim();
      if (!text) return;
      if (validIds.has(text)) { ids.add(text); return; }
      var matches = list.filter(function (item) {
        return SUPPORTED_LANGS.some(function (code) { return (item.label?.[code] || '').trim() === text; });
      });
      if (matches.length === 1) ids.add(matches[0].id);
      else custom.add(text);
    });
    return { ids: Array.from(ids), custom: Array.from(custom) };
  }

  function deriveStepContentState(step) {
    if (!step) return 'empty';
    var explicit = step.status || '';
    var hasBlocks = Array.isArray(step.blocks) && step.blocks.length > 0;
    if (!hasBlocks) return explicit === 'review' || explicit === 'ready' ? explicit : 'empty';
    if (explicit === 'ready' || explicit === 'review' || explicit === 'draft') return explicit;
    return 'draft';
  }

  function uid(prefix) {
    return (prefix || 'el') + '_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  function loc(nl, en, de) {
    return { nl: nl || '', en: en || '', de: de || '' };
  }

  /* A course's own words for a text that has built-in words (START_PAGE_TEXT_LOCATIONS): the text in `lang`, else in
     the course's own language, else '', so the built-in words of `lang` show. Unlike getLocalized it never shows a
     third language: a course that wrote only its German heading keeps the Dutch built-in one in Dutch. */
  function ownLocalized(map, lang, courseLang) {
    if (typeof map === 'string') return map;
    if (!map || typeof map !== 'object') return '';
    if (String(map[lang] || '').trim()) return map[lang];
    return String(map[courseLang] || '').trim() ? map[courseLang] : '';
  }

  function getLocalized(map, lang, fallbackLang) {
    if (typeof map === 'string') return map;
    if (!map || typeof map !== 'object') return '';
    var primary = String(map[lang] || '').trim();
    if (primary) return map[lang];
    var fb = fallbackLang || 'nl';
    if (String(map[fb] || '').trim()) return map[fb];
    for (var i = 0; i < SUPPORTED_LANGS.length; i += 1) {
      var candidate = map[SUPPORTED_LANGS[i]];
      if (String(candidate || '').trim()) return candidate;
    }
    return '';
  }

  /* Speaker notes to show in `lang`: its own notes, else those of `fallbackLang` (the course's language), else any.
     Older courses keep one plain text, in `fallbackLang`. Says which language is shown and whether its notes are to be
     checked because the notes they were translated from changed. */
  function notesIn(notes, lang, fallbackLang) {
    var source = fallbackLang || 'nl';
    var map = typeof notes === 'string' ? setLocalized(null, source, notes) : (notes || {});
    var shown = [lang, source].concat(SUPPORTED_LANGS).find(function (code) { return String(map[code] || '').trim(); });
    return { text: shown ? map[shown] : '', lang: shown || lang, review: !!(shown && map._review && map._review[shown]) };
  }

  // Slide texts that show another language's text because the language being edited has none yet (Academy).
  var untranslated = typeof WeakMap === 'function' ? new WeakMap() : null;
  function sameText(a, b) {
    var clean = function (text) { return String(text || '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim(); };
    return clean(a) === clean(b);
  }
  /* Marks a slide text that shows `fallback` because the language being edited has no text of its own. Once it can
     be typed in, it shows as not translated, and the keyboard or a click selects all of it, so typing replaces it
     instead of adding to it. Leaving the shown text as it is keeps the translation empty, so the course still counts
     it as missing (typedTranslation). */
  function markUntranslated(node, fallback, description) {
    if (!untranslated || !String(fallback || '').trim()) return node;
    var known = untranslated.has(node);
    untranslated.set(node, { text: fallback, description: description || '' });
    if (typeable(node)) showUntranslated(node, true);
    if (!known) {
      node.addEventListener('focus', function () {
        if (!node.classList.contains('el-untranslated')) return;
        // After the click has put the caret, the whole text is chosen.
        setTimeout(function () {
          if (document.activeElement !== node || !node.classList.contains('el-untranslated')) return;
          var range = document.createRange();
          range.selectNodeContents(node);
          var selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }, 0);
      });
    }
    return node;
  }
  function typeable(node) {
    var editable = node.getAttribute('contenteditable');
    return editable === 'true' || editable === 'plaintext-only' || editable === '';
  }
  function showUntranslated(node, shown) {
    var mark = untranslated.get(node);
    node.classList.toggle('el-untranslated', shown);
    if (shown && mark.description) node.dataset.academyTip = mark.description;
    else delete node.dataset.academyTip;
  }
  /* What a marked slide text stores after typing: nothing while it still reads as the text it shows from the other
     language (`shown`, by default the text it was marked with), else what was typed. Other texts store `value`. */
  function typedTranslation(node, value, shown) {
    if (!untranslated || !untranslated.has(node)) return value;
    var unchanged = sameText(value, shown === undefined ? untranslated.get(node).text : shown);
    showUntranslated(node, unchanged);
    return unchanged ? '' : value;
  }

  /* A text emptied by deleting all of it can keep a lone <br> or an empty line behind, so it is not :empty and its
     placeholder or default does not show. Such leftovers go, with the caret kept in the text while it has the focus.
     A text with anything else in it is left as it is. */
  function clearEmptyLeftover(node) {
    if (!node.firstChild || node.textContent !== '' || node.querySelector(':not(br, div, p, span)')) return;
    var doc = node.ownerDocument;
    var focused = doc.activeElement === node;
    node.replaceChildren();
    if (!focused) return;
    var range = doc.createRange();
    range.setStart(node, 0);
    range.collapse(true);
    var selection = doc.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function bindEditableText(node, placeholder, editable, onInput) {
    if (!editable) return node;
    node.contentEditable = 'plaintext-only';
    node.spellcheck = true;
    node.classList.add('el-inline-edit');
    node.setAttribute('data-placeholder', placeholder || '');
    if (untranslated && untranslated.has(node)) showUntranslated(node, true);
    node.addEventListener('input', function () {
      clearEmptyLeftover(node);
      // Browsers can represent a pasted or inserted line break with <br> or
      // a block. Read its visible separators without replacing the active DOM.
      var text = node.childElementCount ? node.innerText : node.textContent;
      onInput(typedTranslation(node, text === '\n' && !node.textContent ? '' : text));
    });
    node.addEventListener('blur', function () { clearEmptyLeftover(node); });
    return node;
  }

  function setLocalized(map, lang, value) {
    var out = (map && typeof map === 'object') ? Object.assign({ nl: '', en: '', de: '' }, map) : { nl: '', en: '', de: '' };
    out[lang] = String(value || '');
    root.XpedInlineEditor?.write(out, map, lang);
    return out;
  }

  // The translation workspace writes plain strings, so old character positions
  // are no longer meaningful after a replacement. Review-only edits keep them.
  function replaceTranslationText(map, lang, text) {
    if (map[lang] !== text && map._format?.[lang]) {
      delete map._format[lang];
      if (!Object.keys(map._format).length) delete map._format;
    }
    map[lang] = text;
  }

  // Academy uses formal German in learner-facing guidance, including the author preview.
  var ACADEMY_LEARNER_DE = {
    courseHighlights: 'Was Sie erwartet',
    answerPrivacy: 'Über Ihre Antworten',
    reflectionAccess: 'Das Kursteam kann Ihre Reflexion lesen.',
    consentCohort: 'Ihre geteilten Antworten werden der Gruppe {group} zugeordnet.',
    consentChangeNote: 'Ihre Wahl gilt ab jetzt. Bereits geteilte Antworten bleiben beim Kursteam.',
    consentIntro: 'Sie können die gesamte Expedition unabhängig von Ihrer Wahl durchlaufen.',
    consentQuestion: 'Möchten Sie Ihre Antworten mit dem Kursteam teilen?',
    consentPrivateNote: 'Ihre neuen Antworten und Ihr weiterer Fortschritt bleiben auf diesem Gerät.',
    consentFeedback: 'Das Kursteam kann auch die Rückmeldungen lesen, die Sie einsenden.',
    authorAccess: 'Das Kursteam erhält Ihren Fortschritt und Ihre Antworten einschließlich eigener Texte unter einer Sitzungskennung.',
    authorAccessWithTime: 'Das Kursteam erhält Ihren Fortschritt, Ihre aktive Zeit pro Schritt und Ihre Antworten einschließlich eigener Texte unter einer Sitzungskennung.',
    deviceResume: 'Ihre Antworten werden auf diesem Gerät gespeichert, damit Sie später fortfahren können.',
    sharedWords: 'Wörter, die Sie zu einer geteilten Wortwolke hinzufügen, sind für andere Teilnehmende sichtbar.',
    routeTitle: 'Ihre Expeditionsroute',
    yourAnswer: 'Ihre Auswahl',
    savedAutomatically: 'Ihr Fortschritt wird auf diesem Gerät gespeichert. Sie können später weitermachen.',
    summaryTitle: 'Ihre Expedition im Überblick',
    summarySubtitle: 'Hier sehen Sie, was Sie aus der Expedition mitnehmen.',
    summaryEmpty: 'Sie haben diese Expedition abgeschlossen.',
    summaryCopyManual: 'Markieren und kopieren Sie den folgenden Text.',
    customGoalPlaceholder: 'Oder tippen Sie Ihren eigenen kleinen Schritt…',
    copySummary: 'Als Text kopieren',
    revealHint: 'Beantworten Sie zuerst die Frage oben, um die Erklärung zu sehen.',
    pilotTitle: 'Wie war der Pilotkurs für Sie?',
    pilotEngagement: 'Wie ansprechend fanden Sie die Gestaltung? (1–5)',
    pilotComment: 'Was hat Ihnen gefallen? Was können wir verbessern?',
    pilotThanks: 'Vielen Dank für Ihre Rückmeldung.',
    hotspotListLabel: 'Wählen Sie einen Punkt.',
    hotspotUnselected: 'Wählen Sie einen Punkt auf dem Bild, um die Erklärung zu lesen.',
    partialCorrect: 'Ein Teil ist richtig. Lesen Sie die Erklärung unten.',
    wordsLimitReached: 'Sie haben {max} Wörter hinzugefügt. Entfernen Sie zuerst ein Wort, um ein neues einzutragen.',
    goalsLimitReached: 'Sie haben {max} Schritte ausgewählt. Wählen Sie zuerst einen ab, um einen weiteren hinzuzufügen.'
  };

  // The Academy's learner pages use the words of its live phone where Lecture Processor has its own.
  var ACADEMY_LEARNER = {
    nl: { copySummary: 'Kopieer als tekst', customGoalPlaceholder: 'Of typ je eigen kleine stap…' },
    en: { copySummary: 'Copy as text', customGoalPlaceholder: 'Or type your own small step…' },
  };

  function ui(lang, key, vars) {
    var dict = UI_STRINGS[lang] || UI_STRINGS.nl;
    var academy = root.Xped?.i18n;
    var formal = academy && lang === 'de' && ACADEMY_LEARNER_DE[key];
    var own = academy && (ACADEMY_LEARNER[lang] || {})[key];
    var text = formal || own || dict[key] || UI_STRINGS.en[key] || key;
    if (vars) {
      Object.keys(vars).forEach(function (k) {
        text = text.replace('{' + k + '}', String(vars[k]));
      });
    }
    return text;
  }

  function detectBrowserLanguage(enabledLanguages, defaultLang, queryLang, navigatorLangs) {
    var enabled = (Array.isArray(enabledLanguages) && enabledLanguages.length) ? enabledLanguages : SUPPORTED_LANGS;
    var fallback = enabled.indexOf(defaultLang) >= 0 ? defaultLang : enabled[0];
    function match(raw) {
      var low = String(raw || '').trim().toLowerCase();
      if (!low) return '';
      if (enabled.indexOf(low) >= 0) return low;
      var shortCode = low.split(/[-_]/)[0];
      return enabled.indexOf(shortCode) >= 0 ? shortCode : '';
    }
    if (queryLang) {
      var qMatch = match(queryLang);
      if (qMatch) return qMatch;
    }
    var list = Array.isArray(navigatorLangs) ? navigatorLangs : [];
    for (var i = 0; i < list.length; i += 1) {
      var m = match(list[i]);
      if (m) return m;
    }
    return fallback;
  }

  function parseTimestampSeconds(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      var n = Math.floor(raw);
      return (n >= 0 && n <= 86400) ? n : null;
    }
    var text = String(raw).trim().toLowerCase();
    if (!text) return null;
    if (/^\d+$/.test(text)) {
      var secs = parseInt(text, 10);
      return (secs >= 0 && secs <= 86400) ? secs : null;
    }
    var hms = text.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
    if (hms && (hms[1] || hms[2] || hms[3])) {
      var total = (parseInt(hms[1] || '0', 10) * 3600) + (parseInt(hms[2] || '0', 10) * 60) + parseInt(hms[3] || '0', 10);
      return (total >= 0 && total <= 86400) ? total : null;
    }
    var colon = text.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
    if (colon) {
      var t = colon[3] !== undefined
        ? (parseInt(colon[1], 10) * 3600) + (parseInt(colon[2], 10) * 60) + parseInt(colon[3], 10)
        : (parseInt(colon[1], 10) * 60) + parseInt(colon[2], 10);
      return (t >= 0 && t <= 86400) ? t : null;
    }
    return null;
  }

  function parseVideoUrl(rawUrl) {
    var url = String(rawUrl || '').trim();
    if (!url) return { provider: '', videoId: '', embedUrl: '', startSeconds: null };
    var parsed;
    try {
      parsed = new URL(url);
    } catch (_err) {
      return { provider: '', videoId: '', embedUrl: '', startSeconds: null, error: 'Invalid URL' };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { provider: '', videoId: '', embedUrl: '', startSeconds: null, error: 'Unsupported protocol' };
    }
    var host = parsed.hostname.toLowerCase();
    var startHint = parseTimestampSeconds(parsed.searchParams.get('t') || parsed.searchParams.get('start'));
    var provider = '';
    var videoId = '';
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      var candidate = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      if (/^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
        provider = 'youtube';
        videoId = candidate;
      }
    } else if (/^(?:www\.|m\.)?youtube(?:-nocookie)?\.com$/.test(host)) {
      var yt = '';
      if (parsed.pathname.indexOf('/watch') === 0) {
        yt = parsed.searchParams.get('v') || '';
      } else {
        var segs = parsed.pathname.replace(/^\/+/, '').split('/');
        if (['embed', 'shorts', 'live'].indexOf(segs[0]) >= 0) yt = segs[1] || '';
      }
      if (/^[a-zA-Z0-9_-]{11}$/.test(yt)) {
        provider = 'youtube';
        videoId = yt;
      }
    } else if (/^(?:www\.|player\.)?vimeo\.com$/.test(host)) {
      var vSegs = parsed.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      var last = vSegs[vSegs.length - 1] || '';
      if (/^\d{5,15}$/.test(last)) {
        provider = 'vimeo';
        videoId = last;
      }
    }
    if (!provider || !videoId) {
      return { provider: '', videoId: '', embedUrl: '', startSeconds: null, error: 'Unsupported video link' };
    }
    var embedUrl = provider === 'youtube'
      ? ('https://www.youtube-nocookie.com/embed/' + videoId)
      : ('https://player.vimeo.com/video/' + videoId);
    return { provider: provider, videoId: videoId, embedUrl: embedUrl, startSeconds: startHint };
  }

  function buildEmbedSrc(videoData, lang) {
    if (!videoData) return '';
    var override = videoData.mediaOverrides && videoData.mediaOverrides[lang];
    var base = (override && override.embedUrl) || videoData.embedUrl || '';
    if (!base) return '';
    if (base.indexOf('youtube-nocookie.com') >= 0) {
      var params = ['rel=0', 'modestbranding=1'];
      if (videoData.startSeconds !== null && videoData.startSeconds !== undefined) {
        params.push('start=' + parseInt(videoData.startSeconds, 10));
      }
      if (videoData.endSeconds !== null && videoData.endSeconds !== undefined) {
        params.push('end=' + parseInt(videoData.endSeconds, 10));
      }
      return base + '?' + params.join('&');
    }
    return base;
  }

  function resolveMediaUrl(mediaRef, overrides, lang, assetUrlBuilder) {
    var chosen = (overrides && overrides[lang] && overrides[lang].kind !== 'none') ? overrides[lang] : mediaRef;
    if (!chosen || chosen.kind === 'none') return '';
    if (chosen.kind === 'xped') return optimizedXpedPath(chosen.staticPath || '');
    if (chosen.kind === 'asset' && chosen.assetId && typeof assetUrlBuilder === 'function') {
      return assetUrlBuilder(chosen.assetId);
    }
    return '';
  }

  // The standard questions about someone's background. Only buttons, so nobody can type a name.
  function createProfile() {
    var rather = ['Zeg ik liever niet', 'I would rather not say', 'Möchte ich nicht sagen'];
    var asked = [
      ['Wat is je hoogst afgeronde opleiding?', 'What is your highest completed education?', 'Was ist Ihr höchster Abschluss?', [
        ['Geen of basisonderwijs', 'None or primary school', 'Kein oder Grundschulabschluss'],
        ['Vmbo of mbo 1', 'Lower secondary or vocational level 1', 'Hauptschul- oder vergleichbarer Abschluss'],
        ['Havo, vwo of mbo 2 tot 4', 'Upper secondary or vocational level 2 to 4', 'Mittlerer Schulabschluss, Abitur oder Ausbildung'],
        ['Hbo of universiteit', 'College or university', 'Hochschule oder Universität'],
        ['Anders', 'Other', 'Anderer Abschluss'], rather]],
      ['Werk je op dit moment?', 'Do you have paid work at the moment?', 'Arbeiten Sie zurzeit?', [
        ['Nee, ik werk niet', 'No, I do not work', 'Nein, ich arbeite nicht'],
        ['Ja, minder dan 12 uur per week', 'Yes, less than 12 hours a week', 'Ja, weniger als 12 Stunden pro Woche'],
        ['Ja, 12 tot 24 uur per week', 'Yes, 12 to 24 hours a week', 'Ja, 12 bis 24 Stunden pro Woche'],
        ['Ja, 25 tot 36 uur per week', 'Yes, 25 to 36 hours a week', 'Ja, 25 bis 36 Stunden pro Woche'],
        ['Ja, meer dan 36 uur per week', 'Yes, more than 36 hours a week', 'Ja, mehr als 36 Stunden pro Woche'], rather]],
      ['Doe je aan sport?', 'Do you do sports?', 'Treiben Sie Sport?', [['Ja', 'Yes', 'Ja'], ['Nee', 'No', 'Nein'], rather]],
      ['Heb je de pensioenleeftijd bereikt?', 'Have you reached retirement age?', 'Haben Sie das Rentenalter erreicht?',
        [['Nee, nog niet', 'No, not yet', 'Nein, noch nicht'], ['Ja', 'Yes', 'Ja'], rather]],
    ];
    var questions = [], options = [];
    asked.forEach(function (entry) {
      var id = uid('q');
      questions.push({ id: id, label: loc(entry[0], entry[1], entry[2]), multiple: false });
      entry[3].forEach(function (label) { options.push({ id: uid('opt'), question: id, label: loc(label[0], label[1], label[2]) }); });
    });
    return {
      title: loc('Vertel kort iets over jezelf', 'Tell us a little about yourself', 'Erzählen Sie kurz etwas über sich'),
      // "Deelname is anoniem" is not part of the text: the phone shows it under the intro with its lock.
      intro: loc('Dit helpt ons om de resultaten te begrijpen. Elke vraag mag je overslaan.',
        'This helps us understand the results. You can skip any question.',
        'Das hilft uns, die Ergebnisse zu verstehen. Sie können jede Frage überspringen.'),
      media: { kind: 'xped', assetId: '', staticPath: '/static/images/xped/checklist.png' },
      alt: loc('Een lijst met afgevinkte vakjes.', 'A list with ticked boxes.', 'Eine Liste mit abgehakten Kästchen.'),
      questions: questions,
      options: options,
    };
  }

  function createBlock(type, variant) {
    var id = uid('blk');
    var settings = {
      required: false,
      showPeerResults: type === 'mcq' || type === 'scale' || type === 'wordcloud',
      allowMultiple: false,
      saveToSummary: type === 'reflection' || type === 'balance_scale' || type === 'mini_plan',
    };
    var data = {};
    if (type === 'richtext') {
      data = { heading: loc('', '', ''), body: loc('', '', '') };
    } else if (type === 'video') {
      data = { title: loc('', '', ''), url: '', provider: '', videoId: '', embedUrl: '', startSeconds: null, endSeconds: null, caption: loc('', '', ''), transcript: loc('', '', ''), mediaOverrides: {} };
    } else if (type === 'image') {
      data = { media: { kind: 'none', assetId: '', staticPath: '' }, layout: 'full', align: 'center', focalX: 50, focalY: 50, alt: loc('', '', ''), caption: loc('', '', ''), sideHeading: loc('', '', ''), sideBody: loc('', '', ''), mediaOverrides: {} };
    } else if (type === 'audio') {
      data = { title: loc('', '', ''), description: loc('', '', ''), media: { kind: 'none', assetId: '', staticPath: '' }, transcript: loc('', '', ''), mediaOverrides: {} };
    } else if (type === 'callout') {
      data = { tone: 'tip', title: loc('Belangrijk inzicht', 'Key takeaway', ''), body: loc('', '', '') };
    } else if (type === 'story') {
      data = { speakerName: '', speakerRole: loc('Ervaringsverhaal', 'Patient story', ''), quote: loc('', '', ''), media: { kind: 'xped', assetId: '', staticPath: '/static/images/xped/xped-inge.png' } };
    } else if (type === 'sources') {
      data = { title: loc('Bron', 'Source', 'Quelle'), items: [{ id: uid('src'), citation: loc('', '', ''), url: '' }] };
    } else if (type === 'stat_highlight') {
      data = {
        value: '37%',
        percent: 37,
        tone: 'bio',
        headline: loc('van de 20-jarigen zonder rugklachten heeft tekenen van discusdegeneratie op een MRI-scan.', 'of 20-year-olds without back pain show disc degeneration on MRI.', 'der 20-Jährigen ohne Rückenschmerzen zeigen Bandscheibenveränderungen im MRT.'),
        caption: loc('Veranderingen op een scan komen veel voor en betekenen niet automatisch dat pijn door schade komt.', 'Scan findings are common and do not automatically mean pain comes from damage.', 'Veränderungen im Scan sind häufig und bedeuten nicht automatisch Schäden als Schmerzursache.'),
        sourceLabel: loc('Brinjikji et al. (2015), AJNR', 'Brinjikji et al. (2015), AJNR', 'Brinjikji et al. (2015), AJNR'),
        sourceUrl: 'https://doi.org/10.3174/ajnr.A4173',
      };
    } else if (type === 'mcq') {
      data = {
        question: loc('', '', ''),
        subtitle: loc('', '', ''),
        graded: false,
        checkMode: 'immediate',
        options: [
          { id: uid('opt'), label: loc('Optie 1', 'Option 1', ''), isCorrect: false, feedback: loc('', '', '') },
          { id: uid('opt'), label: loc('Optie 2', 'Option 2', ''), isCorrect: false, feedback: loc('', '', '') },
        ],
        explanation: loc('', '', ''),
      };
    } else if (type === 'myth_fact') {
      data = { statement: loc('', '', ''), correctAnswer: 'myth', explanation: loc('', '', ''), sourceUrl: '', sourceLabel: loc('', '', '') };
    } else if (type === 'scale') {
      data = { question: loc('', '', ''), min: 0, max: 10, minLabel: loc('Helemaal oneens', 'Strongly disagree', ''), maxLabel: loc('Helemaal eens', 'Strongly agree', ''), feedback: loc('', '', '') };
    } else if (type === 'reflection') {
      data = { prompt: loc('', '', ''), placeholder: loc('Schrijf hier je gedachten…', 'Write your thoughts here…', 'Schreib hier deine Gedanken auf…') };
    } else if (type === 'wordcloud') {
      data = { question: loc('', '', ''), placeholder: loc('Bijv. vermoeidheid, hoop, beweging', 'e.g. fatigue, hope, movement', ''), maxWords: 3 };
    } else if (type === 'ranking') {
      data = {
        question: loc('', '', ''),
        items: [
          { id: uid('opt'), label: loc('Item 1', 'Item 1', '') },
          { id: uid('opt'), label: loc('Item 2', 'Item 2', '') },
          { id: uid('opt'), label: loc('Item 3', 'Item 3', '') },
        ],
      };
    } else if (type === 'hotspot') {
      data = {
        title: loc('', '', ''),
        instruction: loc('Klik op een punt in de afbeelding voor uitleg.', 'Tap a point on the image to explore.', ''),
        mode: 'explore',
        media: { kind: 'xped', assetId: '', staticPath: '/static/images/xped/xped-brein-mascotte-met-gloeilamp.png' },
        alt: Object.assign({}, XPED_ASSETS[6].alt),
        pins: [
          { id: uid('opt'), label: loc('Punt 1', 'Point 1', ''), detail: loc('', '', ''), x: 35, y: 40, color: '#0072CE' },
          { id: uid('opt'), label: loc('Punt 2', 'Point 2', ''), detail: loc('', '', ''), x: 65, y: 55, color: '#009C67' },
        ],
      };
    } else if (type === 'balance_scale') {
      data = {
        title: loc('Belasting en belastbaarheid', 'Load and resources', 'Belastung und Belastbarkeit'),
        intro: loc('Wat belast jou, en wat geeft je kracht? Kies alleen wat je wilt delen.', 'What is a load for you, and what gives you strength? Only choose what you want to share.', 'Was belastet Sie, und was gibt Ihnen Kraft? Wählen Sie nur, was Sie teilen möchten.'),
        loadLabel: loc('Belasting', 'Load', 'Belastung'),
        resourceLabel: loc('Belastbaarheid', 'Resources', 'Belastbarkeit'),
        allowLearnerPersonalize: true,
        factors: balanceFactors(),
        overloadTip: loc('Er ligt nu meer aan de kant van belasting. Je zenuwstelsel kan dan meer dreiging ervaren. Wat zou die dreiging voor jou een beetje kunnen verminderen? Kies één punt om mee te beginnen.',
          'Right now there is more on the side of load. Your nervous system may then sense more threat. What could reduce that threat a little for you? Choose one point to start with.',
          'Gerade liegt mehr auf der Seite der Belastung. Ihr Nervensystem kann dann mehr Bedrohung wahrnehmen. Was könnte diese Bedrohung für Sie etwas verringern? Wählen Sie einen Punkt, mit dem Sie beginnen.'),
        balancedTip: loc('Je belastbaarheid is nu minstens even groot als je belasting. Wat helpt je om dat vast te houden?',
          'Your resources are now at least as large as your load. What helps you keep it that way?',
          'Ihre Belastbarkeit ist gerade mindestens so groß wie Ihre Belastung. Was hilft Ihnen, das beizubehalten?'),
      };
    } else if (type === 'bps_triad') {
      data = {
        title: loc('Wat speelt allemaal mee bij pijn?', 'What influences pain?', ''),
        intro: loc('Verken de drie pijlers van het biopsychosociale model.', 'Explore the three pillars of the biopsychosocial model.', ''),
        bioTitle: loc('Biologisch', 'Biological', 'Biologisch'),
        bioBody: loc('', '', ''),
        psychoTitle: loc('Psychologisch', 'Psychological', 'Psychologisch'),
        psychoBody: loc('', '', ''),
        socialTitle: loc('Sociaal', 'Social', 'Sozial'),
        socialBody: loc('', '', ''),
      };
    } else if (type === 'mini_plan') {
      data = {
        title: loc('Jouw kleine stap voor deze week', 'Your small step for this week', ''),
        intro: loc('Kies 1 tot 3 haalbare stappen om mee te nemen.', 'Pick 1 to 3 realistic steps to take with you.', ''),
        suggestions: [
          { id: uid('opt'), label: loc('5 minuten rustig wandelen', '5-minute gentle walk', '') },
          { id: uid('opt'), label: loc('Bewust pauzeren vóór de pijn piekt', 'Take a planned pause before pain spikes', '') },
          { id: uid('opt'), label: loc('Met iemand delen wat ik geleerd heb', 'Share one takeaway with someone close', '') },
        ],
        allowCustom: true,
        maxSelect: 3,
      };
      if (variant?.planVersion === 2) {
        data.planVersion = 2;
        data.title.de = 'Ihr kleiner Schritt für diese Woche';
        data.intro.de = 'Wählen Sie ein bis drei Schritte, die Sie umsetzen können.';
        data.suggestions[0].label.de = 'Fünf Minuten in Ruhe spazieren gehen';
        data.suggestions[1].label.de = 'Bewusst eine Pause machen, bevor die Schmerzen stärker werden';
        data.suggestions[2].label.de = 'Jemandem erzählen, was ich gelernt habe';
        data.followUpEnabled = true;
        data.followUps = [
          loc('Wat ga ik doen?', 'What will I do?', 'Was werde ich tun?'),
          loc('Wanneer ga ik het doen?', 'When will I do it?', 'Wann werde ich es tun?'),
          loc('Hoe weet ik dat het lukt?', 'How will I know it is working?', 'Woran merke ich, dass es klappt?'),
          loc('Welke obstakels zijn er?', 'What might get in the way?', 'Welche Hindernisse gibt es?'),
        ].map(function (label) { return { id: uid('q'), actionId: '', label: label }; });
      }
    } else if (type === 'image_choice' || type === 'image_cards') {
      var pictures = [['Links', 'Left', 'Links'], ['Midden', 'Middle', 'Mitte'], ['Rechts', 'Right', 'Rechts']].map(function (entry) {
        return { id: uid('opt'), label: loc(entry[0], entry[1], entry[2]), detail: loc('', '', ''), alt: loc('', '', ''), isCorrect: false,
          media: { kind: 'none', assetId: '', staticPath: '' }, svgMarkup: '' };
      });
      data = type === 'image_choice'
        ? { question: loc('', '', ''), subtitle: loc('', '', ''), options: pictures, graded: false, explanation: loc('', '', ''), checkupOf: '' }
        : { title: loc('', '', ''), options: pictures };
      settings.allowMultiple = type === 'image_choice';
      settings.saveToSummary = type === 'image_choice';
    } else if (type === 'profile_form') {
      data = createProfile();
    } else if (type === 'data_table') {
      data = {
        title: loc('', '', ''), caption: loc('', '', ''), bars: true, sourceLabel: loc('', '', ''), sourceUrl: '',
        columns: [0, 1].map(function (index) { return { id: uid('col'), label: loc('Kolom ' + (index + 1), 'Column ' + (index + 1), 'Spalte ' + (index + 1)) }; }),
        rows: [0, 1].map(function (index) { return { id: uid('row'), label: loc('Rij ' + (index + 1), 'Row ' + (index + 1), 'Zeile ' + (index + 1)), values: ['', ''] }; }),
      };
    } else if (type === 'statement_flip') {
      // Each item is a pair: its label is the negative statement, its detail the positive one behind it.
      data = {
        instruction: loc('Klik op een blokje.', 'Click a statement.', 'Klicken Sie auf eine Aussage.'),
        negativeTitle: loc('Negatieve uitspraken/gedachten', 'Negative statements/thoughts', 'Negative Aussagen/Gedanken'),
        positiveTitle: loc('Positieve uitspraken/gedachten', 'Positive statements/thoughts', 'Positive Aussagen/Gedanken'),
        items: [
          [['Ik sta scheef', 'My body is crooked', 'Ich stehe schief'],
            ['Elk lijf is anders, dit betekent niet dat het verkeerd is.', 'Every body is different, this does not mean that it is wrong.', 'Jeder Körper ist anders, das bedeutet nicht, dass er falsch ist.']],
          [['Mijn spieren zijn zwak', 'My muscles are weak', 'Meine Muskeln sind schwach'],
            ['Je spieren kunnen sterker worden en we bouwen het op.', 'Your muscles can get stronger and we build it up.', 'Ihre Muskeln können stärker werden und wir bauen das auf.']],
          [['Mijn knie heeft slijtage', 'My knee is worn', 'Mein Knie hat Verschleiß'],
            ['Je knie heeft verminderd kraakbeen, bewegen houdt het sterk.', 'Your knee has less cartilage, moving keeps it strong.', 'Ihr Knie hat weniger Knorpel, Bewegung hält es stark.']],
          [['Mijn bekken of rug is instabiel', 'My pelvis or back is unstable', 'Mein Becken oder Rücken ist instabil'],
            ['Je rug is een stevige constructie, geen kaartenhuis.', 'Your back is a sturdy structure, not a house of cards.', 'Ihr Rücken ist eine stabile Konstruktion, kein Kartenhaus.']],
        ].map(function (pair) {
          return { id: uid('opt'), label: loc.apply(null, pair[0]), detail: loc.apply(null, pair[1]) };
        }),
      };
    } else if (type === 'custom_visual') {
      data = {
        title: loc('Interactieve visualisatie', 'Interactive visual', 'Interaktive Visualisierung'),
        caption: loc('', '', ''),
        alt: loc('Aangepaste educatieve animatie', 'Custom educational animation', ''),
        agentBrief: uiText('Create a calm, accessible animated SVG in xPED navy (#062940), blue (#007ACC), mint (#1FE4A9), and warm sand (#F6F1E9) showing how the nervous system alarm dial calms down step by step.'),
        slotId: 'visual_' + Math.random().toString(36).slice(2, 7),
        height: 'medium',
        preset: 'placeholder',
        svgMarkup: '',
      };
    }
    return { id: id, type: type, data: data, settings: settings };
  }

  function effectiveStepDomain(mod, step) {
    if (step && step.domain && step.domain !== 'inherit') return step.domain;
    return (mod && mod.domain) || 'general';
  }

  function createStep(titleNl, titleEn) {
    return {
      id: uid('stp'),
      title: loc(titleNl || 'Nieuwe stap', titleEn || 'New step', ''),
      layout: 'focused',
      status: 'empty',
      authorNotes: '',
      blocks: [],
      branching: [],
    };
  }

  function createModule(recipe, index, academyText) {
    var num = (index || 0) + 1;
    var mod = {
      id: uid('mod'),
      title: academyText ? academyText('workspace.history.stationHeading', num) : loc('Station ' + num, 'Station ' + num, ''),
      subtitle: loc('', '', ''),
      domain: 'general',
      estimatedMinutes: 5,
      status: 'empty',
      visibleToLearners: true,
      milestoneMessage: loc('', '', ''),
      steps: [],
    };
    function draftedStep(key, titleNl, titleEn, blocks) {
      var st = createStep(titleNl, titleEn);
      st.blocks = blocks || [];
      st.status = st.blocks.length ? 'draft' : 'empty';
      if (academyText) {
        st.title = academyText('builder.station.' + key);
        st.blocks.forEach(function (block) {
          var data = block.data;
          if (block.type === 'callout') data.title = academyText('builder.station.insight');
          if (block.type === 'reflection') data.placeholder = academyText('builder.station.thoughts');
          if (block.type === 'bps_triad') {
            data.title = academyText('builder.station.influences');
            data.intro = academyText('builder.station.pillars');
          }
          if (block.type === 'scale') {
            data.minLabel = academyText('builder.station.disagree');
            data.maxLabel = academyText('builder.station.agree');
          }
          if (block.type === 'mini_plan') {
            data.title = academyText('builder.station.smallStep');
            data.intro = academyText('builder.station.choose');
            ['walk', 'break', 'share'].forEach(function (name, i) {
              data.suggestions[i].label = academyText('builder.station.' + name);
            });
          }
        });
      }
      return st;
    }
    if (recipe === 'myth-buster') {
      var mbMyth = createBlock('myth_fact');
      var mbCallout = createBlock('callout');
      mbCallout.settings.revealAfterAnswer = true;
      mod.steps = [
        draftedStep('myth', 'Feit of Fabel?', 'Myth or Fact?', [mbMyth, mbCallout]),
        draftedStep('meaning', 'Wat betekent dit voor jou?', 'What does this mean for you?', [createBlock('richtext'), createBlock('reflection')]),
      ];
      mod.status = 'draft';
    } else if (recipe === 'video-reflection') {
      mod.steps = [
        draftedStep('video', 'Korte uitlegvideo', 'Short explainer video', [createBlock('video'), createBlock('callout')]),
        draftedStep('pause', 'Even stilstaan', 'Pause & reflect', [createBlock('reflection')]),
      ];
      mod.status = 'draft';
    } else if (recipe === 'ask-teach-reflect') {
      mod.steps = [
        draftedStep('opening', 'Prikkelende vraag', 'Opening question', [createBlock('myth_fact')]),
        draftedStep('explanation', 'Uitleg & video', 'Explanation & video', [createBlock('video'), createBlock('callout')]),
        draftedStep('reflection', 'Korte reflectie', 'Short reflection', [createBlock('reflection')]),
      ];
      mod.status = 'draft';
    } else if (recipe === 'pain-science') {
      mod.steps = [
        draftedStep('overview', 'Biopsychosociaal overzicht', 'Biopsychosocial overview', [createBlock('bps_triad')]),
        draftedStep('checkIn', 'Check-in & bronnen', 'Check-in & sources', [createBlock('scale'), createBlock('sources')]),
      ];
      mod.status = 'draft';
    } else if (recipe === 'action-balance') {
      mod.steps = [
        draftedStep('balance', 'Belasting en belastbaarheid', 'Load and resources', [createBlock('balance_scale')]),
        draftedStep('plan', 'Jouw mini-plan', 'Your mini-plan', [createBlock('mini_plan')]),
      ];
      mod.status = 'draft';
    } else {
      mod.steps = [createStep('Stap 1', 'Step 1')];
      if (academyText) mod.steps[0].title = academyText('workspace.history.stepHeading', 1);
    }
    return mod;
  }

  function createExpeditionPreset(presetKey, title, defaultLang, options) {
    var lang = SUPPORTED_LANGS.indexOf(defaultLang) >= 0 ? defaultLang : 'nl';
    var cleanTitle = title || 'Untitled Expedition';
    // The Academy names a course without a name in its own language, as the server does.
    if (options && options.academy && !String(title || '').trim()) cleanTitle = lang === 'de' ? 'Unbenannte Expedition' : 'Expeditie zonder titel';
    var startTitle = loc('', '', '');
    startTitle[lang] = cleanTitle;
    var base = {
      title: cleanTitle,
      defaultLanguage: lang,
      enabledLanguages: ['nl', 'en', 'de'],
      theme: { preset: 'xped-warm-sand', showRouteMap: true },
      startPage: {
        eyebrow: options && options.academy ? loc('', '', '') : loc('XPEDITIE PIJN', 'XPEDITION PAIN', 'XPEDITION SCHMERZ'),
        title: startTitle,
        subtitle: loc(
          'Een interactieve ontdekkingsreis over hoe pijn werkt en wat jou kan helpen.',
          'A calm, interactive journey to understand how pain works and what can help you.',
          ''
        ),
        heroMedia: { kind: 'xped', assetId: '', staticPath: '/static/images/xped/xped-wandelaar-met-kaart.png' },
        heroMediaOverrides: {},
        heroVideoUrl: '',
        highlights: [
          { id: uid('hl'), text: loc('Korte, overzichtelijke stappen in jouw eigen tempo', 'Short, focused steps at your own pace', '') },
          { id: uid('hl'), text: loc('Interactieve vragen en voorbeelden zonder toetsdruk', 'Interactive questions and examples without exam pressure', '') },
        ],
        ctaLabel: loc('Start de xPEDitie', 'Start the xPEDitie', 'xPEDition starten'),
      },
      glossary: DEFAULT_GLOSSARY.map(function (g) { return Object.assign({}, g); }),
      modules: [],
    };
    if (options?.academy) {
      var coverId = { 'bps-skeleton': 'rustmoment', showcase: 'eerste-stappen' }[presetKey] || 'samen-op-route';
      base.startPage.heroMedia.staticPath = XPED_ASSETS.find(function (asset) { return asset.id === coverId; }).path;
    }
    if (presetKey === 'bps-skeleton') {
      var mBio = createModule('ask-teach-reflect', 0);
      mBio.title = loc('Station 1: Het zenuwstelsel (Bio)', 'Station 1: The nervous system (Bio)', '');
      mBio.domain = 'bio';
      var mPsy = createModule('pain-science', 1);
      mPsy.title = loc('Station 2: Gedachten & gevoel (Psycho)', 'Station 2: Thoughts & feelings (Psycho)', '');
      mPsy.domain = 'psycho';
      var mSoc = createModule('action-balance', 2);
      mSoc.title = loc('Station 3: Omgeving & balans (Sociaal)', 'Station 3: Environment & balance (Social)', '');
      mSoc.domain = 'social';
      base.modules = [mBio, mPsy, mSoc];
    } else if (presetKey === 'showcase') {
      var mod1 = createModule('ask-teach-reflect', 0);
      mod1.title = loc('Station 1: Feit of Fabel?', 'Station 1: Myth or Fact?', '');
      mod1.domain = 'bio';
      mod1.steps[0].blocks[0].data.statement = loc(
        'Aanhoudende pijn betekent altijd dat er nog steeds nieuwe weefselschade ontstaat.',
        'Persistent pain always means new tissue damage is still happening.',
        ''
      );
      mod1.steps[0].blocks[0].data.explanation = loc(
        'Fabel — bij chronische pijn raakt het alarmsysteem (zenuwstelsel) vaak extra gevoelig, ook als weefsel al hersteld is.',
        'Myth — with persistent pain, the alarm system (nervous system) can stay extra sensitive even after tissue has healed.',
        ''
      );
      var mod2 = createModule('action-balance', 1);
      mod2.title = loc('Station 2: Jouw balans & plan', 'Station 2: Your balance & plan', '');
      mod2.domain = 'social';
      base.modules = [mod1, mod2];
    } else {
      base.modules = [createModule('blank', 0)];
    }
    return base;
  }

  function extractTranslationRows(exp, sourceLang, targetLang, includeEmptyKeys) {
    var src = sourceLang || 'nl';
    var tgt = targetLang || 'de';
    var canRequireReview = !root.Xped || tgt !== (exp.defaultLanguage || 'nl');
    var altLang = SUPPORTED_LANGS.find(function (lang) { return lang !== src && lang !== tgt; });
    var rows = [];
    function pushField(key, location, locObj, blockId, notes, context) {
      if (!locObj || typeof locObj !== 'object') return;
      var srcVal = String(locObj[src] || '');
      var altVal = altLang !== tgt ? String(locObj[altLang] || '') : '';
      var tgtVal = String(locObj[tgt] || '');
      var anyVal = String(locObj.nl || '') + String(locObj.en || '') + String(locObj.de || '');
      // A cleared field drops out of the list, but Academy can still need that
      // particular field for undo or a pending edit. Never recreate removed fields.
      if (!anyVal.trim() && !(root.Xped && includeEmptyKeys?.has(key))) return;
      var needsReview = canRequireReview && !!(locObj._review && locObj._review[tgt]);
      var status = needsReview ? 'needs_review' : (tgtVal.trim() ? 'translated' : 'untranslated');
      rows.push({
        ...context,
        key: key,
        location: location,
        source: srcVal,
        altSource: altVal && altVal.trim() !== srcVal.trim() ? altVal : '',
        altLang: altLang,
        target: tgtVal,
        status: status,
        locObj: locObj,
        blockId: blockId || '',
        // Speaker notes are translated like other texts, but participants never see them.
        notes: !!notes,
      });
    }
    if (exp && exp.startPage) {
      pushField('startPage.eyebrow', 'Start Page · Eyebrow', exp.startPage.eyebrow, '');
      pushField('startPage.title', 'Start Page · Title', exp.startPage.title, '');
      pushField('startPage.subtitle', 'Start Page · Subtitle', exp.startPage.subtitle, '');
      pushField('startPage.ctaLabel', 'Start Page · Button', exp.startPage.ctaLabel, '');
      ['summaryTitle', 'summaryIntro', 'summaryPlanHeading', 'summaryClosing'].forEach(function (key) {
        pushField('startPage.' + key, 'Completion · ' + FIELD_LABELS[key], exp.startPage[key], '');
      });
      if (root.Xped && exp.startPage.feedback) {
        ['title', 'intro', 'clarity', 'engagement', 'comment', 'thanks'].forEach(function (key) {
          pushField('startPage.feedback.' + key, 'Completion · Feedback ' + key, exp.startPage.feedback[key], '');
        });
      }
      var takeaway = exp.startPage.takeaway || {};
      [['points', 'Point to remember'], ['help', 'Help']].forEach(function (group) {
        (takeaway[group[0]] || []).forEach(function (entry, idx) {
          var card = { cardKind: group[0], number: idx + 1 };
          pushField('startPage.takeaway.' + entry.id + '.label', 'Completion · ' + group[1] + ' ' + (idx + 1), entry.label, '', false, card);
          if (entry.detail) pushField('startPage.takeaway.' + entry.id + '.detail', 'Completion · ' + group[1] + ' ' + (idx + 1), entry.detail, '', false, card);
        });
      });
      if (takeaway.note) pushField('startPage.takeaway.note', 'Completion · Note', takeaway.note, '');
      Object.keys(takeaway.titles || {}).forEach(function (key) { pushField('startPage.takeaway.titles.' + key, 'Completion · Card title', takeaway.titles[key], ''); });
      (exp.startPage.highlights || []).forEach(function (hl, idx) {
        pushField('startPage.highlights.' + hl.id, 'Start Page · Highlight ' + (idx + 1), hl.text, '');
      });
      Object.keys(START_PAGE_TEXT_LOCATIONS).forEach(function (key) {
        pushField('startPage.' + key, START_PAGE_TEXT_LOCATIONS[key], exp.startPage[key], '');
      });
    }
    var repeats = new Set();
    if (root.Xped) (exp?.modules || []).filter(mod => mod.visibleToLearners !== false).forEach(mod =>
      (mod.steps || []).forEach(step => (step.blocks || []).forEach(block => {
        if (block.data?.checkupOf) repeats.add(block.data.checkupOf);
      })));
    ((exp && exp.modules) || []).forEach(function (mod, mIdx) {
      var hidden = root.Xped && mod.visibleToLearners === false;
      var mKey = 'mod.' + mod.id;
      var mLab = 'Station ' + (mIdx + 1);
      if (hidden && !repeats.size) return;
      var before = rows.length;
      pushField(mKey + '.title', mLab + ' · Title', mod.title, '');
      pushField(mKey + '.subtitle', mLab + ' · Subtitle', mod.subtitle, '');
      pushField(mKey + '.milestoneMessage', mLab + ' · Milestone', mod.milestoneMessage, '');
      (mod.steps || []).forEach(function (step, sIdx) {
        var sKey = mKey + '.stp.' + step.id;
        var sLab = mLab + ' · Step ' + (sIdx + 1);
        pushField(sKey + '.title', sLab + ' · Title', step.title, '');
        if (step.phoneText) pushField(sKey + '.phoneText', sLab + ' · Phone', step.phoneText, '');
        (step.blocks || []).forEach(function (blk, bIdx) {
          var bKey = sKey + '.blk.' + blk.id;
          var bMeta = getBlockMeta(blk.type);
          var bLab = sLab + ' · ' + bMeta.label + ' #' + (bIdx + 1);
          var data = blk.data || {};
          if (root.Xped && blk.type === 'custom_visual' && (!data.preset || data.preset === 'placeholder')) return;
          Object.keys(data).forEach(function (k) {
            if (blk.type === 'reflection' && k === 'helperNote') return;
            if (k === 'options' && data.checkupOf) return;
            if (k === 'followUps' && !data.followUpEnabled) return;
            // Drawings, films and pictures per language are chosen, not typed.
            if (k === 'drawingOverrides' || k === 'mediaOverrides') return;
            var fLab = FIELD_LABELS[k] || k.replace(/([a-z])([A-Z])/g, '$1 $2');
            var val = data[k];
            if (val && typeof val === 'object' && !Array.isArray(val) && ('nl' in val && 'en' in val && 'de' in val)) {
              pushField(bKey + '.' + k, bLab + ' · ' + fLab, val, blk.id);
            } else if (Array.isArray(val)) {
              val.forEach(function (item, iIdx) {
                if (!item || typeof item !== 'object' || !item.id) return;
                if (root.Xped && k === 'factors' && item.hidden) return;
                if (root.Xped && blk.type === 'profile_form' && k === 'options' && item.retired) return;
                Object.keys(item).forEach(function (sk) {
                  // The title of a post comes with the post in every language; the server keeps it out of translation.
                  if (sk === 'postTitle') return;
                  var sv = item[sk];
                  if (sv && typeof sv === 'object' && !Array.isArray(sv) && ('nl' in sv && 'en' in sv && 'de' in sv)) {
                    var sfLab = (blk.type === 'statement_flip' && STATEMENT_LABELS[sk]) || FIELD_LABELS[sk] || sk;
                    pushField(bKey + '.' + k + '.' + item.id + '.' + sk, bLab + ' · ' + fLab + ' ' + (iIdx + 1) + ' · ' + sfLab, sv, blk.id,
                      false, k === 'followUps' ? { actionId: item.actionId || '' } : undefined);
                  }
                });
              });
            }
          });
        });
        pushField(sKey + '.presenterNotes', sLab + ' · Speaker notes', step.presenterNotes, '', true);
      });
      if (hidden) {
        var choices = rows.splice(before).filter(row => repeats.has(row.blockId) && row.key.includes('.options.'));
        choices.forEach(row => rows.push(row));
      }
    });
    return rows;
  }

  function extractMediaTranslationRows(exp, targetLang) {
    var tgt = targetLang || 'de';
    var items = [];
    ((exp && exp.modules) || []).forEach(function (mod, mIdx) {
      (mod.steps || []).forEach(function (step, sIdx) {
        (step.blocks || []).forEach(function (blk) {
          if (blk.type === 'video' && blk.data && blk.data.url) {
            var ov = (blk.data.mediaOverrides && blk.data.mediaOverrides[tgt]) || null;
            items.push({
              key: 'mod.' + mod.id + '.stp.' + step.id + '.blk.' + blk.id,
              kind: 'video',
              moduleId: mod.id,
              stepId: step.id,
              blockId: blk.id,
              location: 'Station ' + (mIdx + 1) + ' · Step ' + (sIdx + 1) + ' · Video URL',
              sourceUrl: blk.data.url,
              targetUrl: ov ? (ov.url || '') : '',
              block: blk,
            });
          }
        });
      });
    });
    return items;
  }

  /* The drawing a step shows in one language: its own drawing for that language, a version that comes with the
     Academy (a page may register where to find those), or the step's drawing. Has svgMarkup and svgMarkupMobile. */
  var drawingVersions = null;
  function setDrawingVersions(find) { drawingVersions = typeof find === 'function' ? find : null; }
  function drawingFor(data, lang) {
    var source = data || {};
    var own = source.drawingOverrides && source.drawingOverrides[lang];
    if (own && own.svgMarkup) return own;
    var found = drawingVersions && source.svgMarkup ? drawingVersions(source, lang) : null;
    return found && found.svgMarkup ? found : source;
  }
  /* True when the words of a drawing are words: two letters in a row in one of its texts. Titles do not count. */
  function drawingHasWords(markup) {
    var texts = String(markup || '').match(/<text\b[^>]*>[\s\S]*?<\/text>/g) || [];
    return texts.some(function (text) { return /\p{L}{2}/u.test(text.replace(/<[^>]*>/g, ' ')); });
  }
  /* The drawing steps of a course for translating into `targetLang`: whether a step's drawing has words, and the
     drawing of its own for that language. */
  function extractDrawingTranslationRows(exp, targetLang) {
    var rows = [];
    ((exp && exp.modules) || []).forEach(function (mod, mIdx) {
      if (root.Xped && mod.visibleToLearners === false) return;
      (mod.steps || []).forEach(function (step, sIdx) {
        (step.blocks || []).forEach(function (blk) {
          var data = blk.data || {};
          if (blk.type !== 'custom_visual' || data.preset !== 'custom-svg' || !data.svgMarkup) return;
          var own = data.drawingOverrides && data.drawingOverrides[targetLang];
          rows.push({
            blockId: blk.id, block: blk, moduleIndex: mIdx, stepIndex: sIdx, step: step,
            hasWords: drawingHasWords(data.svgMarkup) || drawingHasWords(data.svgMarkupMobile),
            own: own && own.svgMarkup ? own : null,
          });
        });
      });
    });
    return rows;
  }

  function analyzeStepReadability(step, lang, defaultLang) {
    var words = 0;
    var optionalWords = 0;
    var writingChecks = [];
    var accessibilityChecks = [];
    if (!step) {
      return {
        words: 0,
        optionalWords: 0,
        seconds: 0,
        level: 'good',
        writingChecks: [],
        accessibilityChecks: [],
        tips: [],
      };
    }

    function countWords(txt) {
      return String(txt || '').trim().split(/\s+/).filter(Boolean).length;
    }

    function inspectText(txt, blockId, fieldKey, blockLabel, isOptional) {
      var clean = String(txt || '').trim();
      if (!clean) return 0;
      var w = countWords(clean);
      if (isOptional) {
        optionalWords += w;
        return w;
      }
      words += w;
      var longCount = 0;
      clean.split(/[.!?]+/).forEach(function (s) {
        if (countWords(s) > 22) longCount += 1;
      });
      if (longCount > 0) {
        writingChecks.push({
          kind: 'warn',
          group: 'writing',
          blockId: blockId || '',
          fieldKey: fieldKey || '',
          text: (blockLabel ? blockLabel + ': ' : '') + longCount + ' sentence' + (longCount > 1 ? 's exceed' : ' exceeds') + ' 22 words — consider shortening for easier reading.',
        });
      }
      return w;
    }

    inspectText(getLocalized(step.title, lang, defaultLang), '', 'title', 'Step title', false);

    (step.blocks || []).forEach(function (blk, idx) {
      var d = blk.data || {};
      var bLabel = getBlockMeta(blk.type).label + ' #' + (idx + 1);
      if ((blk.type === 'image' || blk.type === 'hotspot') && d.media && d.media.kind !== 'none') {
        if (!getLocalized(d.alt, lang, defaultLang).trim()) {
          accessibilityChecks.push({
            kind: 'info',
            group: 'accessibility',
            blockId: blk.id,
            fieldKey: 'alt',
            text: bLabel + ' needs an image description (alt text) for screen readers.',
          });
        }
      }
      if (blk.type === 'video' && d.url) {
        if (!getLocalized(d.transcript, lang, defaultLang).trim() && !getLocalized(d.caption, lang, defaultLang).trim()) {
          accessibilityChecks.push({
            kind: 'info',
            group: 'accessibility',
            blockId: blk.id,
            fieldKey: 'transcript',
            text: bLabel + ' has no caption or transcript summary yet.',
          });
        }
      }
      if (blk.type === 'audio' && d.media && d.media.kind !== 'none') {
        if (!getLocalized(d.transcript, lang, defaultLang).trim()) {
          accessibilityChecks.push({
            kind: 'info',
            group: 'accessibility',
            blockId: blk.id,
            fieldKey: 'transcript',
            text: bLabel + ' has no transcript for learners who cannot listen with sound.',
          });
        }
      }
      var blockWords = 0;
      Object.keys(d).forEach(function (k) {
        // Buttons and hints on the phone are no text to read on the slide.
        if (k === 'alt' || k === 'placeholder' || k === 'helperNote' || BALANCE_TEXTS[k]) return;
        var isOptional = (blk.type === 'sources' && k === 'items')
          || (k === 'transcript' && (blk.type === 'video' || blk.type === 'audio'));
        var v = d[k];
        if (v && typeof v === 'object' && !Array.isArray(v) && ('nl' in v || 'en' in v || 'de' in v)) {
          blockWords += inspectText(getLocalized(v, lang, defaultLang), blk.id, k, bLabel, isOptional);
        } else if (Array.isArray(v)) {
          v.forEach(function (item) {
            if (!item || typeof item !== 'object') return;
            ['label', 'detail', 'feedback', 'citation'].forEach(function (sk) {
              var sv = item[sk];
              if (sv && typeof sv === 'object' && ('nl' in sv || 'en' in sv || 'de' in sv)) {
                blockWords += inspectText(getLocalized(sv, lang, defaultLang), blk.id, k, bLabel, isOptional);
              }
            });
          });
        }
      });
      if (blk.type === 'richtext' && blockWords > 90) {
        writingChecks.push({
          kind: 'warn',
          group: 'writing',
          blockId: blk.id,
          fieldKey: 'body',
          text: bLabel + ' has ' + blockWords + ' words (>90) — consider splitting into shorter paragraphs or bullets.',
        });
      }
    });

    var tips = writingChecks.concat(accessibilityChecks);
    if (!tips.length) {
      tips.push({
        kind: 'ok',
        group: 'writing',
        blockId: '',
        fieldKey: '',
        text: 'Writing & accessibility checks look good — concise sentences and media descriptions are in place.',
      });
    }
    return {
      words: words,
      optionalWords: optionalWords,
      seconds: Math.max(5, Math.round((words / 150) * 60)),
      level: writingChecks.length ? 'warn' : (accessibilityChecks.length ? 'info' : 'good'),
      writingChecks: writingChecks,
      accessibilityChecks: accessibilityChecks,
      tips: tips,
    };
  }

  // What participants read decides the progress; speaker notes are counted on their own.
  function getTranslationStats(rows) {
    function count(list) {
      var translated = 0;
      var review = 0;
      list.forEach(function (r) {
        if (r.status === 'translated') translated += 1;
        else if (r.status === 'needs_review') review += 1;
      });
      return { total: list.length, translated: translated, review: review, untranslated: list.length - translated - review };
    }
    var stats = count(rows.filter(function (r) { return !r.notes; }));
    stats.notes = count(rows.filter(function (r) { return r.notes; }));
    return stats;
  }

  // Modern Web Guidance: Safari light-dismiss fallback for <dialog closedby="any">
  function enableDialogLightDismissFallback() {
    if (typeof window === 'undefined' || typeof HTMLDialogElement === 'undefined') return;
    if ('closedBy' in HTMLDialogElement.prototype) return;
    var outside = function (e, dlg) {
      var r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    document.querySelectorAll('dialog[closedby="any"]').forEach(function (dlg) {
      var pressedOutside = false;
      dlg.addEventListener('pointerdown', function (e) { pressedOutside = outside(e, dlg); });
      dlg.addEventListener('pointerup', function (e) {
        if (pressedOutside && outside(e, dlg) && dlg.getAttribute('closedby') === 'any') dlg.close();
        pressedOutside = false;
      });
    });
  }

  // Modern Web Guidance: Invoker Command copy-button with CommandEvent fallback & VoiceOver deduping
  var _copyTimers = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  var _lastCopyMsg = '';
  function setupCopyButtons() {
    if (typeof document === 'undefined') return;
    function report(button, ok) {
      var tip = button.nextElementSibling;
      if (!tip) return;
      if (_copyTimers) clearTimeout(_copyTimers.get(button));
      button.removeAttribute('data-copied');
      button.removeAttribute('data-failed');
      var msg = ok ? 'Copied' : 'Copy failed';
      if (msg === _lastCopyMsg) msg += '\u00A0';
      _lastCopyMsg = msg;
      tip.textContent = '';
      void button.offsetWidth;
      button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
      requestAnimationFrame(function () { tip.textContent = msg; });
      var timer = setTimeout(function () {
        button.removeAttribute('data-copied');
        button.removeAttribute('data-failed');
        tip.textContent = '';
      }, 2000);
      if (_copyTimers) _copyTimers.set(button, timer);
    }
    async function doCopy(button, target) {
      if (!target) return;
      var text = target.matches('input, textarea') ? target.value : (target.innerText || '').trim();
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        report(button, true);
      } catch (_err) {
        report(button, false);
      }
    }
    if ('CommandEvent' in window) {
      document.addEventListener('command', function (event) {
        if (event.command && event.command.indexOf('--copy') === 0) {
          doCopy(event.source, event.target);
        }
      }, true);
    } else {
      document.addEventListener('click', function (event) {
        var btn = event.target.closest('button[command^="--copy"]');
        if (!btn) return;
        var target = document.getElementById(btn.getAttribute('commandfor'));
        if (target) doCopy(btn, target);
      });
    }
  }

  // Merge independent edits by stable object ID. A collision needs the author's decision.
  // options.serverFields: top-level fields the server writes (its revision, time, who edits). They always take the
  // latest value and are never a conflict.
  function mergeCourseEdits(base, local, latest, options) {
    var conflicts = [];
    var serverFields = new Set((options && options.serverFields) || []);
    function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
    function merge(before, ours, theirs, path) {
      if (same(ours, before) || same(ours, theirs)) return theirs;
      if (same(theirs, before)) return ours;
      var values = [before, ours, theirs];
      if (values.every(Array.isArray) && values.every(function (list) {
        return list.every(function (entry) { return entry && typeof entry.id === 'string'; });
      })) {
        var lists = values.map(function (list) { return list.map(function (item) { return item.id; }); });
        var ids = merge(lists[0], lists[1], lists[2], path + '.order');
        var maps = values.map(function (list) { return new Map(list.map(function (item) { return [item.id, item]; })); });
        // A deletion on one side and an edit on the other is a conflict too.
        var allIds = new Set(lists.flat());
        var items = new Map();
        allIds.forEach(function (id) {
          items.set(id, merge(maps[0].get(id), maps[1].get(id), maps[2].get(id), path + '.' + id));
        });
        return ids.map(function (id) { return items.get(id); });
      }
      if (values.every(function (v) { return v && typeof v === 'object' && !Array.isArray(v); })) {
        var fields = [];
        new Set(values.flatMap(Object.keys)).forEach(function (key) {
          if (!path && serverFields.has(key)) {
            if (theirs[key] !== undefined) fields.push([key, theirs[key]]);
            return;
          }
          var value = merge(before[key], ours[key], theirs[key], path ? path + '.' + key : key);
          if (value !== undefined) fields.push([key, value]);
        });
        return Object.fromEntries(fields);
      }
      conflicts.push(path);
      return ours;
    }
    var expedition = merge(base, local, latest, '');
    return { expedition: expedition, conflicts: conflicts };
  }

  // Browsers get links from the host that owns the course. Standalone Node consumers
  // keep the original publishing routes when importing the domain model directly.
  var host = root.ElearningHost || (typeof module === 'object' && module.exports && module.require('./elearning-publishing-host.js'));
  var api = {
    coursePaths: function (id) { return host.coursePaths(id); },
    learnerPath: function (token) { return host.learnerPath(token); },
    mergeCourseEdits: mergeCourseEdits,
    LIMITS: LIMITS,
    textLimit: textLimit,
    SUPPORTED_LANGS: SUPPORTED_LANGS,
    LANG_LABELS: LANG_LABELS,
    DOMAIN_LABELS: DOMAIN_LABELS,
    DEFAULT_GLOSSARY: DEFAULT_GLOSSARY,
    XPED_ASSETS: XPED_ASSETS,
    BLOCK_CATEGORIES: BLOCK_CATEGORIES,
    BLOCK_CATALOG: BLOCK_CATALOG,
    HOTSPOT_PIN_COLORS: HOTSPOT_PIN_COLORS,
    pinTextColor: pinTextColor,
    SCALE_ANCHOR_PRESETS: SCALE_ANCHOR_PRESETS,
    EXPEDITION_TEMPLATES: EXPEDITION_TEMPLATES,
    FIELD_LABELS: FIELD_LABELS,
    getBlockMeta: getBlockMeta,
    normalizeCitationLink: normalizeCitationLink,
    collectStepSources: collectStepSources,
    scaleEndLabel: scaleEndLabel,
    scaleRange: scaleRange,
    profileOptions: profileOptions,
    syncCheckups: syncCheckups,
    sourcesTitle: sourcesTitle,
    hasMeaningfulAnswer: hasMeaningfulAnswer,
    expeditionTitle: expeditionTitle,
    courseName: courseName,
    MAX_FACTORS: MAX_FACTORS,
    balanceFactors: balanceFactors,
    normalizeMiniPlanAnswer: normalizeMiniPlanAnswer,
    deriveStepContentState: deriveStepContentState,
    uid: uid,
    loc: loc,
    getLocalized: getLocalized,
    ownLocalized: ownLocalized,
    setLocalized: setLocalized,
    BALANCE_TEXTS: BALANCE_TEXTS,
    replaceTranslationText: replaceTranslationText,
    notesIn: notesIn,
    bindEditableText: bindEditableText,
    markUntranslated: markUntranslated,
    typedTranslation: typedTranslation,
    ui: ui,
    detectBrowserLanguage: detectBrowserLanguage,
    parseTimestampSeconds: parseTimestampSeconds,
    parseVideoUrl: parseVideoUrl,
    buildEmbedSrc: buildEmbedSrc,
    resolveMediaUrl: resolveMediaUrl,
    optimizedXpedPath: optimizedXpedPath,
    xpedImageSources: xpedImageSources,
    applyXpedImage: applyXpedImage,
    createBlock: createBlock,
    effectiveStepDomain: effectiveStepDomain,
    createStep: createStep,
    createModule: createModule,
    createExpeditionPreset: createExpeditionPreset,
    extractTranslationRows: extractTranslationRows,
    extractMediaTranslationRows: extractMediaTranslationRows,
    extractDrawingTranslationRows: extractDrawingTranslationRows,
    drawingFor: drawingFor,
    drawingHasWords: drawingHasWords,
    setDrawingVersions: setDrawingVersions,
    analyzeStepReadability: analyzeStepReadability,
    getTranslationStats: getTranslationStats,
    enableDialogLightDismissFallback: enableDialogLightDismissFallback,
    setupCopyButtons: setupCopyButtons,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.XpedElearningModel = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
