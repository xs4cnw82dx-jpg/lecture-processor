# Conventions for the iPhone and Mac app

The app is a native SwiftUI port of the Lecture Processor website. It uses the website's JSON API and accounts. The backend does not change for the app.

`App/` has the entry point, tabs and routes. `Core/` is shared by all features. Each folder in `Features/` is one part of the app; its main screens are opened by `App/Route.swift`. All features share one module, so give top-level types a name that is specific to their feature.

Every function has one place in the tabs. Before adding a second entrance, move the first one. `Features/Planner` holds tasks and calendar: `PlannerStore` is the only code that talks to EventKit, `PlannerReader` turns words into a `PlannerDraft`, `PlannerPauses` decides whether something new begins after a pause (speech recognition puts a full stop at every pause, so never split on punctuation alone), `SpokenAlerts` and `SpokenRepeats` take out what was said about notifications and repeating (they leave a sign from the private area of Unicode, so the words cannot end up in a title or count as a second moment), and `PlannerSheets` opens the add, edit and voice screens from anywhere. `PlannerSeries` decides what a change to something that repeats may touch and which question comes first; `PlannerStore` only carries it out. A period of days is one `SpokenMoment` without a time and with the start of its last day as `end`; `PlannerText.period` writes it.

`Features/Assistant` works without an API key: `AssistantDesk` copies a job with `AssistantHandoff`, opens the Claude or ChatGPT app, and reads the pasted answer as a proposal. Start a job from any screen with `AssistantDesk.shared.start(_:router:)`, never with a button that needs a key.

With a key it talks to Claude (Messages API) and ChatGPT (Responses API) over HTTPS. `AssistantProvider` has the models and prices, `AssistantClient` the requests and the reading of the stream, `AssistantTools` what the model may look up or propose. A tool that changes something only makes a proposal; `AssistantChanges` carries it out after approval. The conversation is append-only: both APIs check that earlier turns come back unchanged.

`WorkoutCoach` decides on the next step of an exercise and has no state: it gets the results (`WorkoutResult`, oldest first), the weights and the rules (`WorkoutRules`), and returns a `WorkoutTip`. Every screen, the assistant and the values that a set starts with use the same tip through `WorkoutStore.tip(for:)`. Change a rule only there, and add a test to `WorkoutCoachTests`.

Cards that are due come from `HomeModel.shared.due` on every screen; do not fetch them separately. Do not combine `List(selection:)` with a `NavigationLink` outside edit mode: the link opens twice.

Pages that turn sideways use `PageTurner`, not a paging `ScrollView`: that one stops between pages and builds them during the swipe. Appointments are read in the background; never fetch from EventKit in a view update. In a list use `PlannerStore.listed(on:)`, in a timeline `items(on:)`: only the timeline shows the part after midnight.

`Features/Run` keeps runs and races in one file per account (`RunStore`). `RunPlanner` makes the running plan without AI and has no state; the plan is saved in `RunStore`, which also links runs to Apple Calendar and marks a planned run when one is logged on that day. `RunCoach` calculates load, drift, easy share and race estimates, and `RunTools` is what the assistant reads and proposes; it refuses numbers that cannot be right. A run that was logged as planned is not `isMeasured`: leave it out of anything that says how fast somebody is.

`TrainingCalendar` keeps planned workouts and runs in Apple Calendar. A list that shows appointments as well leaves out what `isListed`, so nothing stands there twice.

`Features/Strava` sends finished workouts straight to Strava, without the website. `WorkoutStore.onFinished` tells `StravaStore` about a workout once, when the website has it, on the device where it was finished. `StravaWorkout` makes the JSON file (developers.strava.com/docs/uploads) and `StravaExercise` gives an exercise one of Strava's names: one wrong name and Strava refuses the whole workout, so compare `StravaExercise.all` with that page after a change. Notes and body weight never go along. `StravaWorkout.text` writes the description in the format that the owner chose: exercise with equipment, one line for each set, and the muscles at the end. Before every upload the store looks whether the workout is there already, so a lost answer does not make a second activity. Strava remembers an upload by its external id: after an activity was deleted there, the same one only answers "The created activity has been deleted", without an error. Then the store sends it as a new attempt, with another id and a second later. The user has an own app at Strava; its keys are only in the keychain. Strava does not take pictures from other apps and makes its own muscle map; `WorkoutMusclePicture` is for sharing by hand. Test builds talk to `Tools/preview_strava.py`, and `-LPStrava YES` connects to it without the page in the browser.

`WorkoutStore.refresh()` is for after a change: its answer is always from after that change. Screens that open use `activate()`, which shares a request that is already on its way.

`App/ActivityCenter` follows `FocusStore` and the open workout, and starts, updates and ends the Live Activities. The clocks there count by themselves. Buttons on the lock screen are `LiveActivityIntent`s in `Shared`, which run in the app. iOS does not always run them in the order of the taps, so a button says itself what it is about. The widget gets translated texts, because it does not know the language of the app. `WorkoutLogger.asked` is the question about reps in reserve in the app, which needs the room for the next set; `askedOutside` is the one on the lock screen.

`CardTranslations` puts Dutch texts over English cards and questions. Screens show `model.card(_:)`, `model.question(_:)` or `CardTranslations.shared.shown(_:)`. Answers, progress and saved places always keep the words of the account, so translate what is tapped back with `onAccount(_:)` before it goes to the session model.

## iPhone and Mac

One target builds both apps. A screen in `Features` is written once, for the phone, and does not ask on which device it runs.

- `Core/Platform` has one name for what both can do: `Platform` (copying, opening, notifications of the app), `PlatformColor`, `PlatformFont`, `PlatformImage`, `SoundSession`, `Haptics`. Never use UIKit or AppKit in `Features` outside `#if os(…)`.
- `Mac/PhoneModifiers.swift` gives the Mac what only iOS has, such as `keyboardType` and `navigationBarTitleDisplayMode`, mostly doing nothing. It also has its own `NavigationStack` (gives sheets a size), `TextField` and `ToolbarItem` (Mac looks), so shared code gets those by itself.
- `Mac/` has what is really different: `ManagementMacApp` (windows, sidebar, menus), `MacMenuBar`, `MacText` (text, notes and PDF with AppKit), `MacTimelineDrag`, `MacInbox`. Everything there is inside `#if os(macOS)`.
- `MacPlace` (`Mac/MacShell.swift`) is a place in the sidebar: a tab with at most one route. `Router` stays the only source of where you are, so `router.show` and `router.open` work the same. `router.spot` splits the path into the place, its first page and what is open.
- The library and Voice notes are a `RouteList`: the list stays in sight and `.opens(.pack(id))` shows the page next to it. Use `router.openNext` for a button in such a list. A page that needs the width (`Route.isWide`) lies over both, and a study session takes the whole window.
- A page with much on it uses `Columns { main.column(); side.column() }` in a `Screen(maxWidth: Metrics.wideWidth)`, and keeps the order of the phone under `if Platform.isMac`.
- In a `List(selection:)` the `.tag` comes last and a row has no gestures of its own. A badge around a tag, or a tap next to it, looks right and makes the row do nothing. So test rows by choosing them (`MacShellTests`), not with a route or a picture.
- A sheet has no bar: `.searchable` and toolbar items for the phone move into it by themselves (`PhoneModifiers`). Return begins a new line in a `TextField(axis: .vertical)`; add `.wrapsOnly()` for a name or a link, and `.returnSends { }` for a message.
- Coming to the front happens all day on a Mac. Load in `.task` and `.onReturn` with the `open()` of a store, which skips what is fresh, and with `load()` only after a change. `.onLeaving` is for what has to stop when another app comes in front.
- What a menu or shortcut does goes through `MacCommands.go`, which waits for an open sheet. A window opens with `AppDelegate.show(_:)`, also from a notification when all windows are closed.
- Fonts: always `.font(.app(.subheadline))`, never `.font(.subheadline)`. macOS has no text size setting and its small styles are too small; `TypeScale` has the sizes for the Mac.
- Rows in lists and forms have `.listRowBackground(Color.row)`.
- A row that can be swiped needs the same with the right mouse button: `.rowActions`, or a `contextMenu` next to `swipeActions`.
- `.reloads { }` instead of `refreshable`, `.takesFiles` next to every `fileImporter`, `.key(.space, …)` for studying with a keyboard, `.command("f")` for other shortcuts.
- A sheet without a navigation stack gets `.standsAlone()`.
- Texts that say tap, swipe, hold or iPhone have a second version for the Mac in `Localizable.xcstrings`, as a variation by device.
- `ControlRow` puts a name in front of a control outside a form, `ActionStack` puts the buttons under a page next to each other, and `.lightsUp()` is for a row that opens something.
- Tests and previews on a Mac run next to the user's own data. They have another bundle identifier, and never ask for the calendar, the microphone or notifications. `-LPPlannerSample YES` gives a made-up week in memory.

## Contract first

Read the website's own code before writing Swift: the template in `templates/`, the script in `static/js/`, and the service in `lecture_processor/services/`. The service is the truth for payloads, limits and error codes. Port behaviour, limits, copy and edge cases (empty, loading, error, offline, conflict, not enough credits). Leave out what only makes sense in a desktop browser, such as keyboard shortcuts, hover and drag handles for a mouse; use the native equivalent.

## What Core offers

- `APIClient.shared`: `json` (returns a `JSONValue`), `send`, `upload` (background upload with progress), `download`. Errors are `APIError` with the server's message, `status`, `code`, `isConflict`, `needsCredits`. Structs that are saved on the device only get optional new properties: a missing key makes the whole file unreadable.
- `AppSession` (environment): profile, credits, costs, preferences, `isAdmin`. `AuthStore` (environment): sign-in and `reauthenticate`.
- `JobCenter` (environment): `track(id:mode:title:)` follows a processing job and notifies; observe `jobs` and `finishedCount`.
- `Router` (environment): `open(.route)`, `show(tab, route)`, `pop()`. Use `NavigationLink(value: Route.x)` for links.
- `Screen { }`, `.card()`, `SectionTitle`, `Badge`, `IconTile`, `StatTile`, `Banner`, `EmptyState`, `LoadState`, `FlowLayout`, `AsyncButton`, `.buttonStyle(.primary)` and `.secondary`, `CreditCostView`, `Toasts.shared.show`, `.errorAlert`.
- `RowChevron` at the end of a row that opens something, `ChipLabel` and `CountChip` for chips, `.foldsOnClick()` on a `DisclosureGroup` on a page (macOS only reacts to the triangle), `WhenFree.run { }` for what a notification opens, so a page never changes under an open sheet.
- `UploadFate` decides what became of an upload without an answer. Everything that costs credits goes through it: never send again by yourself what can have arrived. `AudioImport.take` is the one way to bring a picked recording into the app.
- Progress belongs to the place of a card in its pack (`fc_3`), also on the website. Saving through `PackDraft` takes it along (`PackMove`, `PackProgress`); a PATCH of the cards that goes around it mixes it up. `StudyProgressStore` hears the streak of the website before it sends its own, and `StreakData.merge` joins days of two devices that touch: the one rule that differs from the website on purpose.
- Notes of a pack are shown with `NotesTextPane` or `NotesParts`, never with `MarkdownView`, which joins lines that stand under each other.
- `MarkdownView`, `Markdown.parse`, `RemoteImage` (authenticated pictures), `ImageViewer`.
- `AudioPlayer.shared` with `AudioPlayerBar`, `RecorderSheet` and `AudioRecorder`. While `AudioRecorder.isBusy`, nothing may play or change the audio session, because that ends the recording.
- `text.hasWords(of:)`, `[title, text].haveWords(of:)` and `text.marking(_:)` for every search field, so separate words work everywhere. `SpreadsheetText` for every CSV file: it follows the way numbers are written on the phone.
- `Markdown.card(_:)` for the text of a card or question. It only reads `**bold**`, because other signs can be part of a formula.
- `.staysOnWhileReading()` for a page with a long text.
- `.onReturn { }` runs when the app comes back after it was away. Do not look for `.background` in `scenePhase`: `.inactive` comes in between, so such code never runs. Pushing and popping screens is not a return.
- `BackgroundTime` for work that has to finish after the user leaves the app.
- `PickedFile`, `FilePickerRow`, `ExportButton`, `ShareSheet`, `CameraPicker`, `UTType.slides`, `UTType.recordings`.
- `Format` for dates, durations, sizes and money. Colours: `.canvas`, `.surface`, `.surfaceSoft`, `.ink`, `.inkSoft`, `.muted`, `.line`, `.brand`, `.brandFill`, `.brandSoft`, and `Tone`.

## Platform and style

- iOS 18.0 minimum, Swift 5 mode, default isolation is MainActor. No third-party packages. Use `if #available(iOS 26, *)` for newer API.
- Design for one hand on an iPhone first; check that iPad and landscape still work. Use system patterns: large titles, `List` with swipe actions and context menus, sheets with detents, `searchable`, `refreshable`, haptics with `.sensoryFeedback`. Touch targets are at least 44 points.
- One look for one thing:
  - Sheets have `CloseButton` on the left and `ConfirmButton` or `AsyncConfirmButton` on the right. Use a word only when it says more than a check mark, such as Import.
  - Icons at the top are white (`.tint(.ink)`), a menu is `ellipsis` without a circle, and only the sparkles and the check mark are blue.
  - Large titles are for the tabs. Every other page has a small one.
  - A swipe has the colour of what it does: `.deleteFill`, `.archiveFill`, `.doneFill`, `.laterFill`, and `.brandFill` to edit or move. The system's tint is too light under a white icon.
  - `DeleteButton` stands at the bottom of a form and names what goes. "Delete" is gone for good, "Remove" only leaves a list or plan.
  - An empty page has one `.primaryCompact` button; a second one is a plain blue link.
- Support Dynamic Type, VoiceOver labels on icon-only buttons, Reduce Motion and dark mode. Use the colour tokens, never fixed colours, except in user artwork.
- Text is direct and plain, sentence case, without filler. No line above titles and no reassuring phrases.
- All user-visible text must be localizable: literals in SwiftUI views, `loc("…")` where a `String` is needed. Use `Text(verbatim:)` for data.
- Never lose user work: keep drafts, confirm destructive actions, and keep an edit on screen when saving fails.
- Write small views and an `@Observable` model per screen when there is state worth testing. Comments only where the reason is not obvious.

## Speed

- The first screen waits for nothing that talks to the system or the network. A question to EventKit, notifications or a large file goes to a detached task, and the screen shows what was known last time (`plannerAccess`, `WorkoutDisk.readAhead`).
- Make a `JSONValue` with `JSONValue(json:)`, never with `JSONDecoder`: for a large file that is about 25 times faster.
- Nothing that grows with a pack runs for every letter in a view body. `PackDraft.isDirty` is kept, and `PackContent.changes(from:)` compares without making JSON. While somebody types a draft is written in the background; `keepNow()` writes it at once when the screen closes or the app leaves the front.
- In the date reader a pattern is a `static let`. A `/…/` inside a function is read again for every word.
- Pictures of PDF pages come from `PDFPictures`, which draws them off the main thread and keeps them. Call `forget` when a file is replaced.

## Language

Add Dutch for every new text to `Resources/Localizable.xcstrings`. Use the website's words: leerkaarten, oefentoets, studiepakket, hulpmiddelen. English messages from the server are translated in `Resources/Server.xcstrings`, through `AppLanguage.server(_:)`; a number in a message is a `#` in the key.

## Checking your work

The checks of a pull request do not touch the app. `check.sh` and `test.sh` for both devices are the gate.

```sh
.venv/bin/python ios/Tools/preview_server.py --port 5199   # real Flask routes on in-memory data
ios/Tools/check.sh                                         # type check
LP_DEVICE=<simulator id> ios/Tools/test.sh                 # unit tests
LP_DEVICE=<simulator id> ios/Tools/shoot.sh /tmp/shots "tab/today" "tab/upcoming?dark"
ios/Tools/check.sh mac                                     # the same for the Mac
LP_DEVICE=mac ios/Tools/test.sh
LP_EXTRA="-LPPlannerSample YES" python3 ios/Tools/shoot_mac.py /tmp/shots "tab/upcoming" "=menu Focus>Start"
```

Use only the preview server for testing, never lectureprocessor.com. Sign in with `student@example.edu` and `preview-only`. Ask for confirmation with `.alert` and a Cancel button: on iOS 26 a `confirmationDialog` on a whole screen appears far from the button.
