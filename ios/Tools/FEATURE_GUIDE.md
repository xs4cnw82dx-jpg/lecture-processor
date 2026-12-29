# Conventions for the iOS app

The app is a native SwiftUI port of the Lecture Processor website. It uses the website's JSON API and accounts. The backend does not change for the app.

`App/` has the entry point, tabs and routes. `Core/` is shared by all features. Each folder in `Features/` is one part of the app; its main screens are opened by `App/Route.swift`. All features share one module, so give top-level types a name that is specific to their feature.

## Contract first

Read the website's own code before writing Swift: the template in `templates/`, the script in `static/js/`, and the service in `lecture_processor/services/`. The service is the truth for payloads, limits and error codes. Port behaviour, limits, copy and edge cases (empty, loading, error, offline, conflict, not enough credits). Leave out what only makes sense in a desktop browser, such as keyboard shortcuts, hover and drag handles for a mouse; use the native equivalent.

## What Core offers

- `APIClient.shared`: `get`, `json`, `send`, `upload` (background upload with progress), `download`. Errors are `APIError` with the server's message, `status`, `code`, `isConflict`, `needsCredits`. `json` returns a `JSONValue`; typed `get` decodes from snake case (`study_pack_id` → `studyPackId`; note that `Decodable` with missing keys fails, so use optionals or a custom init).
- `AppSession` (environment): profile, credits, costs, preferences, `isAdmin`. `AuthStore` (environment): sign-in and `reauthenticate`.
- `JobCenter` (environment): `track(id:mode:title:)` follows a processing job and notifies; observe `jobs` and `finishedCount`.
- `Router` (environment): `open(.route)`, `show(tab, route)`, `pop()`. Use `NavigationLink(value: Route.x)` for links.
- `Screen { }`, `.card()`, `SectionTitle`, `Badge`, `IconTile`, `StatTile`, `Banner`, `EmptyState`, `LoadState`, `FlowLayout`, `AsyncButton`, `.buttonStyle(.primary)` and `.secondary`, `CreditCostView`, `Toasts.shared.show`, `.errorAlert`.
- `MarkdownView`, `Markdown.parse`, `RemoteImage` (authenticated pictures), `ImageViewer`.
- `AudioPlayer.shared` with `AudioPlayerBar`, `RecorderSheet` and `AudioRecorder`.
- `PickedFile`, `FilePickerRow`, `ExportButton`, `ShareSheet`, `CameraPicker`, `UTType.slides`, `UTType.recordings`.
- `Format` for dates, durations, sizes and money. Colours: `.canvas`, `.surface`, `.surfaceSoft`, `.ink`, `.inkSoft`, `.muted`, `.line`, `.brand`, `.brandFill`, `.brandSoft`, and `Tone`.

## Platform and style

- iOS 18.0 minimum, Swift 5 mode, default isolation is MainActor. No third-party packages. Use `if #available(iOS 26, *)` for newer API.
- Design for one hand on an iPhone first; check that iPad and landscape still work. Use system patterns: large titles, `List` with swipe actions and context menus, sheets with detents, `searchable`, `refreshable`, haptics with `.sensoryFeedback`. Touch targets are at least 44 points.
- Support Dynamic Type, VoiceOver labels on icon-only buttons, Reduce Motion and dark mode. Use the colour tokens, never fixed colours, except in user artwork.
- Text is direct and plain, sentence case, without filler. No line above titles and no reassuring phrases.
- All user-visible text must be localizable: literals in SwiftUI views, `loc("…")` where a `String` is needed. Use `Text(verbatim:)` for data.
- Never lose user work: keep drafts, confirm destructive actions, and keep an edit on screen when saving fails.
- Write small views and an `@Observable` model per screen when there is state worth testing. Comments only where the reason is not obvious.

## Language

Add Dutch for every new text to `Resources/Localizable.xcstrings`. Use the website's words: leerkaarten, oefentoets, studiepakket, hulpmiddelen. English messages from the server are translated in `Resources/Server.xcstrings`.

## Checking your work

```sh
.venv/bin/python ios/Tools/preview_server.py --port 5199   # real Flask routes on in-memory data
ios/Tools/check.sh                                         # type check
LP_DEVICE=<simulator id> ios/Tools/test.sh                 # unit tests
LP_DEVICE=<simulator id> ios/Tools/shoot.sh /tmp/shots "tab/home" "tab/plan?dark"
```

Use only the preview server for testing, never lectureprocessor.com. Sign in with `student@example.edu` and `preview-only`. Ask for confirmation with `.alert` and a Cancel button: on iOS 26 a `confirmationDialog` on a whole screen appears far from the button.
