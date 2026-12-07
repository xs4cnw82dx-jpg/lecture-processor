# xPED Academy

The Academy is a standalone deployment of the Studio from this repository. The domain root opens the author dashboard. Learners use published links. The Studio administrator manages author access by verified email. A course invitation grants collaboration on that course.

## Studio and learner addresses

The Academy library is at `/expedities`. Each course has an overview at `/expedities/<id>`, an editor at `/expedities/<id>/bewerken` and a report at `/expedities/<id>/resultaten`. Authors enter via `/inloggen`. The workspace also has `/tekeningen`, `/resultaten`, `/vertalingen`, `/team` and `/instellingen`.

New learner links use `/start/<token>` and translation invitations use `/vertalen/<token>`. Existing Academy links under `/physio/elearning`, `/elearning/p/` and `/elearning/translate/` redirect on the same host, retaining the token, language and pilot-group query. The former `/signin` and `/account` addresses also redirect.

Courses previously made on Lecture Processor stay on the original service. Authors and learners can keep using their existing Lecture Processor links, including printed QR codes. The Academy uses its own Firebase project and private media storage.

## Production service

Deploy the repository's main branch to a Python web service using the version in `.python-version`. Use these Render settings.

| Setting | Value |
| --- | --- |
| Build command | `pip install -c requirements.constraints.txt -r requirements-academy.txt` |
| Start command | `gunicorn --bind 0.0.0.0:$PORT --workers 1 --threads 4 'lecture_processor.academy:create_app()'` |
| Health check | `/healthz` |

Gunicorn also reads `gunicorn.conf.py` from the repository root. It turns off the control socket, whose thread could leave a new worker waiting forever at startup.

The in-process rate limiter shares state across threads in one worker. Live presentations keep connected phones and on-screen answers in that worker too, so keep one worker on one instance. A restart during a live session drops the connected-phone count and any answers that were not saved to the course results; the session itself continues.

Live answers are added to the course results only when the course collects responses. The join screen tells participants which applies before they join. Answers given under different collection settings are kept in separate result rows.

A live session holds up to 500 phones, at most 150 of them from one network address (an IPv6 address counts by its /64 network, as for the request limits), and closes on its own when the presenter has not changed anything for 12 hours. One network address adds at most 300 new phones to a session in five minutes, so a full room on one school network joins without waiting. A phone that was away, for example locked for a minute, comes back with its own number and does not count as new. A question keeps the answers of at most 1,000 different phones per session; phones that answered before can still change their answer. The presenter receives the newest 200 written answers of a question, each cut at 600 characters, together with the total count. A word cloud gives each answer once, with the number of people who gave it, for the 40 most frequent answers. On the beamer, reflections, own mini-plan steps and word answers are the same cards with "Verberg"; a hidden card shows "Verborgen antwoord" instead of its text, and a card's outline colour comes from its id, never from who wrote it.

Live answers that the course collects are checked against the course's collection settings at most two seconds earlier. The write itself reads only the participant's own result row, so their earlier answers stay in it.

CI runs the Academy browser specs (`e2e/academy-*.spec.js`, `e2e/xped-*.spec.js`) as their own Playwright project in four shards, next to the four LectureProcessor shards. Run them locally with `npx playwright test --project=academy`. Another CI job installs only `requirements-academy.txt` in a clean virtualenv and runs the Academy tests there with `scripts/run_academy_pytest.py`, so an import of a package that only Lecture Processor installs fails in CI instead of at the next deploy. The deployment trusts one forwarding proxy, Render. Cloudflare hosts the DNS-only records for the apex and www. Recheck proxy trust before changing this topology.

## Live presentations

`/expedities/<id>/presenteren` is the beamer. `/expedities/<id>/presentator` is the presenter's own screen, with notes, the slide that is shown now, the next slide, a clock and the same buttons. In the same browser both screens talk to each other through a `BroadcastChannel`. On another device, such as a phone, the presenter screen reads and changes the session through the server. Both draw slides with `static/js/academy-slide-view.js`, on one canvas of 1280 × 720. On a beamer that is wider than 16:9 the canvas is wider too, up to 1480. How a slide is divided into parts is decided at 1280. Both pages preload the Academy fonts and wait for them before they draw the first slide, because the division measures text.

The beamer decides how a slide is divided. After drawing a slide it sends `slideParts` (`{slide, count, starts}`, the block each part starts with) with its next change of the session. The server keeps `slidePart` within that count, and the presenter screen applies the same division with `frame.useParts`. "Volgende" on a presenter screen in the same browser asks the beamer to take the step; on another device it uses the division stored in the session. Written answers that do not fit are shown a page of whole cards at a time: while the results are shown, a step first turns the page and then goes to the next part or slide. The beamer sends `cardPages` (`{slide, part, starts}`, the card each page starts with) in the same way; another slide, another part or showing or hiding the results starts at the first page, and new answers keep the page that is shown. With two beamer tabs of one course open, only the first one (a Web Lock) carries out what the presenter screen asks; the others only show.

The session document holds what both screens need: the slide, the part of a slide that needs more than one screen (`slidePart` and `slideParts`), the page of written answers (`cardPage` and `cardPages`), the group (`cohort`) and the clock (`timer`). The clock starts with the first slide and keeps running when a screen is reloaded. Participants never receive the clock or the notes, and they receive which answer is right (`isCorrect`, `correctAnswer`, the explanation) only once the presenter shows it.

After "Sessie afronden" the beamer thanks the room and offers "Nieuwe sessie starten" and, when the course collects answers, "Naar resultaten" (`/resultaten?meeting=<id>`). The presenter screen shows the same two buttons instead of its notes, clock and slide buttons. "Nieuwe sessie starten" takes over a session the presenter already started elsewhere, or starts one; starting is one at a time per course and presenter, so a double click gives one session.

That also holds when two servers run at once, for example while Render replaces the old one during a deploy. For each course and presenter, `elearning_live_running` keeps a small pointer to the session they started last. One transaction reads the pointer and the session it names: when that session still runs (lobby or active) it is resumed, otherwise a new session and the pointer to it are written together. A second server that starts at the same moment meets the first one's pointer, runs its transaction again and resumes that session. A session that ended, by hand or after 12 hours without a change, is never resumed. `forceNew` always starts another session and leaves the running one alone; the pointer then names the newest. A presenter without a pointer, such as one whose session started before pointers were kept, is found by a look through the course's sessions; a start that finds a running session that way writes the pointer in the same transaction. Erasing a course or deleting an account, in the Academy or in Lecture Processor, removes the pointers it names.

The server remembers for 30 seconds that a signed-in presenter may present a course, so a presenter poll that finds nothing new reads nothing. It checks the course with a few fields every 20 seconds and rebuilds the slides only when the course changed. A presenter screen without a session asks for one every 15 seconds and at once when the beamer in the same browser starts one; the first question reads the pointer and the one session it names, not the course's earlier sessions. Neither screen polls after a session ended. A sign-in that is no longer valid shows "Log opnieuw in" instead of a silent screen.

### Ended sessions are kept for 90 days

A session document (`elearning_live_sessions/<code>`) holds the course, the presenter and what the screens show: the slide, the group, the clock, the division of a slide and the hidden cards. Answers that the course collects are stored in the course results (`elearning_responses`) with their own code, meeting and group. Reports, "In bijeenkomsten", group management, erasing a meeting and the downloads read only those rows and the course, never the session document.

Ninety days after its last change, an ended session document is removed; a session that nobody changed for 12 hours counts as ended. The answers in the course results stay, so every report, meeting and download shows the same figures. When the response that starts a new session has been sent, a short-lived thread of its own removes up to 50 of these documents, at most once an hour and one run at a time; no request waits for it. It reads only sessions older than 90 days (one query on `updatedAt`, served by Firestore's automatic single-field index; `firestore.indexes.json` has no exemption for it) and checks each one again before removing it, so a session that runs again stays. The presenter's pointer goes in the same transaction when it still names that session. A failed run is only logged; a later one continues where it stopped. A new session never gets the code of a removed session whose answers are still in the results. Someone who opens the code of a removed session hears that no session has that code; a phone that took part keeps its own closing card for 7 days. The account download lists the sessions that are still kept. The isolated preview (`scripts/run_ui_preview.py`) turns the clean-up off with `ENABLE_LIVE_SESSION_CLEANUP=0`.

## Live phones

A phone asks for the state of the session with an `ETag` made of what a phone shows, so the clock, the group, a hidden card or the division of a slide cost the room no new download. The server answers with `X-Poll-After`, the seconds to wait: 2 in a small room, rising with the number of phones to at most 6, so slide changes still reach every phone within a few seconds. Phones spread their questions at random around that time. After an error a phone waits a random time up to a doubling limit (at most 30 seconds) and respects `Retry-After`. A phone stops asking when the session no longer exists and shows its closing card; a server that restarts is waited for with "Verbinden…".

Codes never contain 0, 1, I or O. The join page says so when someone types one, and tells a wrong code apart from a code without a session (400 and 404 from the server). Someone who opens the code of a finished session without having taken part sees that the session is over. A session whose course went to the trash shows phones only that it is over, without the course's title or slides.

Each phone sends one request per question at a time, so the last tap is the answer the server keeps. A new question moves the focus to its heading and is read out by a region that is always on the page.

Showing the right answer closes every question on the slide that has one (fabel of feit, and choices with a right answer), on every part of the slide and also while the results are hidden again, because phones then know each right answer: the server refuses new and changed answers to them, and phones name them in `closedQuestions`. A written answer on the same slide stays open. A phone with older code reads only `votingLocked`, which is on when the presenter closed the answers or when every question on the slide is closed. The beamer and the presenter screen say a closed question is closed; their button to close the answers reads "Open antwoorden" when every question is closed, and then also takes the right answer away. Next to an open written answer it still reads "Sluit antwoorden". Taking the right answer away by itself opens its questions as well, unless the presenter closed them.

"Privacy" on a phone opens `/doe-mee/<code>/privacy`: what applies to participants, in the look of the phone page, with a button back to the session. The phone keeps its place there, because it restores a joined session from its own storage.

A phone keeps its answers, drafts and take-home card of a meeting for 7 days from joining. "Wis deze bijeenkomst van dit apparaat" erases them earlier. The phone offers it only on its closing card, under the take-home actions, once the session has ended; while the slides run it is not on the page.

The presenter chooses the group on the start screen. A meeting without a group keeps its own line in the results and can be linked to a group there later. “Nieuwe groep…” adds a group with `POST /api/elearning/expeditions/<id>/groups` and `{add: name}`. Every presenter response names the `meeting` of the session, and the link to the results uses it (`/resultaten?meeting=<id>`).

To change a meeting link, send its new group in `meetings` and its last known group in `previousMeetings`, both keyed by the meeting ID. An empty string represents an unlinked meeting. Older report tabs prompt the editor to reopen the report before changing links.

The bar with buttons is one row. `fitDock()` in `academy-presenter.js` measures it and hides labels step by step, again for every slide; a button without its label keeps its name for a screen reader and a tooltip. Going back is always an arrow, so the button for the next slide never moves. Only below 900 pixels may the bar wrap.

A step may have its own text for the phone (`phoneText`). Without it the phone shows the first sentences of the step. A picture, or a drawing with an upright version for phones (`svgMarkupMobile`), keeps its caption under it on the phone, as on the big screen. A wide drawing without that version opens on request with “Bekijk de tekening”.

## Saving in the editor

The editor stops each text at the length the server keeps (`Model.LIMITS` in `static/js/elearning-model.js` mirrors `lecture_processor/domains/elearning/model.py`), and a refused save names the field with `field`, `limit` and `length`. Every save reply includes `documentBytes` and `documentLimit`, the stored size of the course and its limit of about 1 MB, and the editor shows a warning from 80%. When a save meets a conflict (409) because a colleague or translator saved or the editing turn ran out, the editor takes the turn again, merges the changes and saves once more by itself; a second conflict in a row waits for the author.

Translation CSV exports use UTF-8. Imports accept commas or semicolons and preserve quoted text and line breaks. When an older Excel file could be read as either Windows or Mac text, the editor shows both readings before importing. A file with stale translations is rejected before any row is changed.

## Steps and stations in the editor

The bar above the canvas has a button to delete the current step; the only step of a station stays. A right-click on a step or station in the outline, or the menu key or Shift+F10 on it, opens a menu to duplicate or delete it. Deleting a station asks what happens to its steps: they move to the end of another station (the last one unless the author picks another), keeping their answers, or they are deleted with it. The dialog warns when the move would put a check-up before its question, which ends that link; undo links it again. A copy comes right after its original with "(kopie)" or "(Kopie)" after its names, and its station, steps and blocks get new ids, as the server requires. Jumps and check-ups inside the copy point to the copy. Results stay with the original blocks. Undo removes a copy only while it is unchanged.

## Phone preview

The editor's phone preview loads the participant's own pages, `/telefoonvoorbeeld/presentatie` and `/telefoonvoorbeeld/zelf`, in a frame with the size of a real phone. These pages are empty until the editor fills them with `GET /api/elearning/expeditions/<id>/participant-view`, the saved draft as participants would receive it. `static/js/academy-phone-frame.js` replaces `fetch` and `localStorage` inside the frame, so nothing is sent or kept. They are the only pages that may be shown in a frame, and only by the Academy itself.

## Configuration

| Variable | Source |
| --- | --- |
| `PUBLIC_BASE_URL` | Canonical HTTPS origin of the Academy. |
| `FLASK_SECRET_KEY` | A random signing secret generated for this service. |
| `ACADEMY_FIREBASE_PROJECT_ID`, `ACADEMY_FIREBASE_API_KEY`, `ACADEMY_FIREBASE_APP_ID` | Web app configuration from the Academy Firebase project. |
| `ACADEMY_FIREBASE_CREDENTIALS` | Server-only JSON for the Academy runtime service account. A Render secret file referenced by `GOOGLE_APPLICATION_CREDENTIALS` is also supported. |
| `BOOK_STORAGE_URL`, `BOOK_STORAGE_KEY`, `BOOK_STORAGE_BUCKET` | Academy Supabase project URL, server-only key for that project, and private media bucket name. |
| `LEGAL_CONTACT_EMAIL` | Set the public privacy and account support mailbox in the Academy service environment. The privacy page displays it when configured. |
| `XPED_STUDIO_ADMIN_EMAIL` | Verified sign-in email for the Studio administrator. Setting `XPED_STUDIO_ADMIN_UID` pins access to that Firebase UID and takes precedence over the email. |

Enable Google and email/password in Firebase Auth and authorize the Academy hostnames. Use a fresh Firestore database with the server-only rules in `firestore.rules`. The runtime service account needs Firestore data access and read-only Firebase Authentication access. Generate new secrets for each deployment environment and keep the production values in Render.

Course and response documents hold large nested content that no query filters on. `firestore.indexes.json` exempts those fields from automatic indexing, which makes saves cheaper and keeps large courses clear of Firestore's limit on index entries per document. The app works without the exemptions. They take effect once someone with access to the Academy Firebase project deploys the Firestore indexes there. Review the changes the Firebase CLI announces before confirming.

A learner session counts against a limit per network when it starts (300 per ten minutes), not while it continues. A course that gains more than 3,000 new sessions in an hour, from all networks together, is noted in the server log; its learners are not refused for it.

## Request limits and media

A classroom, a venue or a school often shares one network address, so the limits in `lecture_processor/services/academy_limits.py` are far above what a class of 150 phones uses. An IPv6 address counts by its /64 network, which one connection usually holds; an IPv4 address counts on its own. Each kind of request has its own count per address per minute: course media 9,000, polling a live session 12,000, opening a course or its learner page 3,000, signed-in Studio reads 2,400 and Studio changes 180. The Studio and learner API under `/api/elearning` keeps its own write limits. A refused request gets 429 with `Retry-After`.

An unknown learner link or live code is remembered for a minute, so asking again costs no database read. An address that tries more than 100 unknown links or codes in ten minutes waits until the ten minutes are over; links and codes that this process has already found keep working for it.

A request body may hold at most 2 MB (`MAX_REQUEST_BYTES` in `lecture_processor/academy.py`). The largest bodies are course saves: the 22-slide starter with its drawings is about 0.3 MB and a stored course is capped near 1 MB. Uploads set their own limit per request. Routes that need a signed-in user check that before they read the body.

The server keeps the last 64 MB of served media in memory, by file, so a repeated or partial request reads nothing from storage and counts nothing against the monthly transfer. Several phones asking for the same file at once share one storage read. Every course may use half of the monthly media transfer by default (`ACADEMY_COURSE_TRANSFER_MAX_MB`, 2048), so one course cannot stop the media of the others, while a course with spoken audio and many learners on their own still has room. Downloads are counted in memory and added to `book_usage/transfer-<month>` at most 45 seconds after they happen, also when no further download follows, and when the process stops normally; the check counts what is not written yet. A process that crashes can lose up to 45 seconds of counting.

Uploaded images are checked and shrunk one at a time. A JPEG is decoded straight at a smaller scale, so a phone photo of 24 megapixels needs about 20 MB instead of about 140 MB; the limit stays at 32 megapixels.

For local UI verification, run `.venv/bin/python scripts/run_ui_preview.py --academy --port 5114`. This starts the Studio with a synthetic identity and temporary data.

## Studio accounts

The account page at `/instellingen` is available from Settings and Privacy. It exports the signed-in user's account and membership metadata as JSON. Individual course exports remain available from the library. Learners can open shared links without a Studio account.

Account deletion requires a sign-in within five minutes and explicit confirmation. Deleting an author transfers their draft and published expeditions in place to the verified Studio administrator's **Account review** folder. Course IDs, media, learner links, responses and other collaborators remain attached to the course. Previously requested course deletions and incomplete unpublished copies finish cleanup. The departing account loses author and collaboration access, and its folders and upload attribution are removed. A minimal UID tombstone prevents work from restarting. Firebase removes the sign-in with the user's own ID token. The runtime needs only its existing Auth viewer permissions.

The confirmation explains that starting deletion ends author access and blocks editing. Return to the account page and confirm again to resume an interrupted deletion. The browser waits for the server’s retry interval between batches. If the final sign-in removal needs fresh authentication, use **Sign in again** and confirm the deletion again. A Studio administrator must first designate a successor in the Academy service configuration before deleting their own account.

## Kind of course, archive and trash

`deliveryMode` says whether a course is an e-learning, an interactive presentation or both. Authors choose it when they make a course and change it from the library, the start page in the editor or the course page. The library and the results overview filter on it.

The account menu links to the archive (`/expedities?toon=archief`) and the trash (`/expedities?toon=prullenbak`). Both are choices in the library's filter.

An author can pin up to three folders. `PUT /api/academy/folders/pinned` stores the pins in the author's own folder list. Each pin has its own colour and opens the folder with one click.

Archiving sets `archivedAt`. An archived course leaves the active list and keeps its link, content and results. Deleting is a different action and goes through the trash.

## Drawings

`/tekeningen` is one library of SVG drawings for every author of the Academy. A drawing has a title, a folder, a description for screen readers, a wide version (1120 × 500) and an optional upright version for phones (720 × 900). `GET /api/academy/drawings?light=1` lists them without their code; `GET /api/academy/drawings/<id>` gives one drawing with its code, and `?ids=a,b` the code of the drawings a page shows. `POST`, `PUT` and `DELETE /api/academy/drawings/<id>` and `POST .../restore` change them, and `/api/academy/drawing-folders` manages folders. A `PUT` carries `baseUpdatedAt`, the version the author opened; when someone saved the drawing since, it answers 409 with `code: drawing_changed` and keeps that version. Code always passes `model.sanitize_svg_markup`; the response names what was left out (`model.svg_removals`). Removing a drawing moves it to "Verwijderd"; removing it again there deletes it. Removing a folder keeps its drawings without a folder.

The drawings in `templates/xped_starters/drawings/bibliotheek.json` are added once, on the first visit; after that a visit reads only the marker of what was added. A drawing removed for good is not added again. New entries in that file are added on the next visit.

The editor gives a fixed instruction for an AI model (`XpedDrawingColors.prompt`) that asks for code only. Pasting keeps only the part from `<svg` to `</svg>`. Authors change a colour everywhere or one clicked part, and the texts inside the drawing. In the slide editor, "Kies uit Tekeningen" copies a drawing into the block and records `libraryId`; later changes in the library do not touch courses. A balance scale keeps optional `colors` (`loadText`, `loadPan`, `resourceText`, `resourcePan`) for the beamer, the phone, the summary and the take-home cards. The help page has a step-by-step guide.

Every drawing in an Academy course also stands in the library by itself (`lecture_processor/services/academy_drawing_library.py`). When a course is saved or made (also from a starter or an import), each slide drawing and each drawn picture of a picture question whose code differs from the stored version gets an entry in the folder "Uit cursussen" ("Aus Kursen" in German, until an author renames it), which names the course it came from (`fromCourse`). A copy of a course adds nothing: its original's entries hold the same code. The entry's id comes from the course and the block (`tek_auto_` and 16 characters of a SHA-256), so a later version of the drawing replaces its code; its title, folder and description stay as authors set them, and a version from an older save of the course (`courseRevision`) never replaces a newer one. Automatic changes are signed "xPED", and the list of drawings names no author. Nothing is added when the library already holds the same code: a drawing that comes with the Academy, the drawing a slide picked (`libraryId`), another entry, or a drawing removed for good, which leaves the fingerprint of its code in `academy_drawings_erased`. Entries are looked up by those fingerprints (`markupHash`, `mobileHash`) in a few batched reads per save, with single-field queries only. An entry that an author changes in the library, or keeps by hand with "Bewaar in Tekeningen" (which sends `fromSlide`), is the library's own from then on, and the slide's next version gets a new entry; after three of those, each version gets an entry of its own. A removed entry stays removed while new versions still replace its code, so putting it back brings the newest one. A drawing removed for good never comes back, but another drawing on the same slide gets a new entry. Before a course is erased, by hand or 30 days after it went to the trash, its drawings are added the same way; when the library cannot be reached, the course stays in the trash and a later attempt continues. A full library or a failure never stops a save: the course is noted in `academy_meta/drawings_from_courses` and a later visit to the drawings tries it again once there is room. The library holds 500 drawings, removed ones included; from 480 the page says so, and a drawing that does not fit is refused with `code: library_full`. The first visit to the drawings after this version adds the drawings of every course that exists, also in the trash. That marker records the progress, so the pass runs once and one visit at a time, and a visit spends at most eight seconds on it. Lecture Processor courses are left out.

## Deleting a course

Deleting a course moves it to its owner's trash, at the bottom of the library and under the account menu. `trashedAt` on the course document marks it. Its content, media and results stay, running live sessions end, and every other route answers as if the course were gone. `model.course_unavailable` is the one check for that. The owner can restore it for 30 days. An undo within two minutes also reopens the learner link; a later restore leaves the link closed. After 30 days the owner's next visit to the library starts erasing it in the background, one course at a time, and the library opens without waiting. If erasing stops halfway, the course stays in the trash marked `erasing`, shows “Wordt verwijderd” instead of a restore button, and the next visit continues. Erasing by hand is only possible from the trash and uses the same resumable removal as before.

## Learner time and course reports

An Academy learner can use a course privately. If they choose to share after seeing the active-time notice, the player counts visible time on the current step. It pauses after one minute of inactivity and counts up to fifteen minutes per continuous visit. Each save sends cumulative seconds for that session and step. Retries keep the maximum. Earlier consent choices keep their original scope.

Course reports provide the number of shared sessions, reach, progression, time quartiles and graded answers. Step drop-off counts the sessions that reached the previous step and missed the next one. A station's progression uses its last step. Only stations that learners can see have reach and drop-off; answers on a hidden station still count. People in a live meeting reach only the slides they answered, so they count for reach and answers but not for drop-off, in the report and on the overview. “Verder gegaan” and “Gestopt” for a step or station count the people on their own route (`ownReached`, `continued`, `lost`). A correct multi-select answer must match the entire answer key; unticking every option leaves no answer. Report links and exports share the same group, language and start-date filters, in Dutch calendar days (Europe/Amsterdam, with summer and winter time). A report or download holds at most 20,000 sessions; a larger one asks for a shorter period. The dashboard's completion percentage uses self-paced sessions. A live-only course shows no completion percentage. Excel workbooks can contain up to 500,000 cells across their sheets. For a larger workbook, choose a shorter period or download the participant CSV using the same filters. A second workbook download waits until the first is ready. The median and P25–P75 range use sessions that supplied measured time for the course, station or step in question. Empty timing values mean no measurement.

Background questions, live meetings and groups shape the report as well. `reporting.place_rows` gives every response its group and meeting, so linking, merging and archiving groups never changes an answer. Learner pages receive only the names of current groups. Sharing and Results save individual group edits and meeting links. Editors can change different groups at the same time. If two people change the same name or link, the second editor sees a message to reload. Removing a group requires confirmation and is possible only when the group has no results, linked meetings, or other groups merged into it. Other group edits do not read session data. The owner can erase the answers of one meeting, for example after a rehearsal. The downloads have readable headings and contain dates without times and no session ids. The hidden sheet `Technisch` holds the ids of questions and steps.

Public revision markers start with publication events on this version of the Academy. They identify the latest public revision in each week (Monday to Sunday, Amsterdam time) and contain no editor identity. The trend covers up to 26 weeks of shared session starts. Device type is not collected.
