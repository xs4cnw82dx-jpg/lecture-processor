# Management for iPhone, iPad and Mac

A native SwiftUI app for tasks, appointments, studying and training. The Mac version is a real macOS app from the same code, see [On the Mac](#on-the-mac). For studying it uses the accounts and data of [Lecture Processor](https://lectureprocessor.com).

| Tab | Contents |
| --- | --- |
| Today | What is late, the day in order, and today's study and training |
| Planning | Every day ahead as a list, one day, three days or a week, with what was added last |
| Study | What to study now, study packs, new study material and the study plan |
| Training | The training log, for the administrator of the website |
| More | Voice notes, focus timer, tools and account |

**Tasks and appointments** are kept in Apple Reminders and Apple Calendar, not in this app. They are therefore also on other devices with the same Apple ID and stay when the app is deleted. The app asks for access the first time.

**Adding by voice:** say everything at once and it becomes separate tasks and appointments with a date, place, priority, list and repeat. The phone turns speech into text and reads it straight away, also without a connection. When the website offers `POST /api/planner/extract`, that route improves the result; it understands corrections and loose sentences better. "From 9 till 11" and "in my personal calendar" work; something with a time becomes an appointment unless it is clearly something to do. A pause to think does not start a new item: what comes after it is joined when it belongs to what was said ("Gym … tomorrow … from 9 till 11"), and the link button between two cards joins them when the app got it wrong. "Remind me a day and an hour before" gives that appointment two notifications, up to five. "Repeat every week", "every Monday and Wednesday" and "every other week" set the repeat, wherever in the sentence they are said. "From 4 to 8 January", "January 4 to 8" and "from Monday to Friday" become one appointment of whole days, last day included; with a time, or as something to do ("remind me …"), "Monday to Friday" repeats on weekdays. A short period with hours, such as "from Monday to Wednesday from 9 to 5", gets an appointment for each day. Typing understands the same. Something that is already in the calendar or list at the same moment is not added again. **Planning › ⋯ › Recently added** shows everything that was added together, where it went, and lets you change or remove it.

**The assistant** (the sparkles on Today, Planning and Training, where the jobs for training come first) works with the Claude or ChatGPT subscription you already have. Tap a job: the app copies it with what it needs from your planning, studying or training and opens the other app. Paste it there, copy the answer and paste it back. You see every change and approve it before anything happens. Working inside the app itself is possible with an API key (**Settings of the assistant › API key**), which the provider bills per use; it is not needed for anything.

**Reviewing:** only packs in the study plan ask for a review. Without a plan nothing is suggested, and any pack can still be studied from its own page. **Reset pack**, in the menu of a pack, makes all its cards and questions new again and takes it out of the study plan; other packs in the same goal get a new schedule. The study settings have a card order that follows the pack from the first card to the last. With a limit on the number of cards, the end of a session has a button for the next ones, without what is known by then. While notes or a PDF are open the screen stays on, until nobody has touched it for five minutes.

**PDFs:** a pack can hold PDFs, above its notes. The viewer searches in one PDF or in all of them at once, shows the contents, pages, bookmarks and marked text, cuts off white margins, can make the pages dark, remembers the page, and turns selected text into a flashcard of the pack. The library search looks inside PDFs too. Searching works with separate words everywhere: each word may stand anywhere, in any order. PDFs, marks and bookmarks are only on this device.

**Starting again:** a spoken note, a folder of them, a pack and the streak can each be reset. For cards and the streak the moment of the reset (`reset_at`) goes along when devices merge their progress, so old progress on another device does not come back.

**Getting stronger:** for each exercise the app works out a goal from all workouts. Reps go up first (8 to 12, adjustable), and when every set reaches the top the weight goes up. It only suggests weights you own. When the next weight is a big step it asks for more reps first, and when progress stops it looks at your real rest times and effort for the reason. A set with another weight than the rest is seen as a try, and the weights of a machine are learned from the log of that exercise, because every stack has steps of its own. After a warm-up set the rest is a minute, which *Logging and rest timer* can change. Who finishes a workout more than ten minutes after the last set is offered the time until that set. The goal, with the reason, stands above the sets while training and is filled in already. The page of an exercise has graphs of reps, weight, estimated strength, volume, reps in reserve and rest.

**Reps in reserve (RIR):** after each set the app estimates how many reps were left, from the set before it and the last workouts, and shows that with "≈". One tap in the app or on the lock screen gives the real number, which then counts for the sets that follow and for the next weight. The website gets it as RPE (10 minus RIR). Which numbers are answers is only known on the iPhone.

**Muscles:** *Progress* shows a body with primary muscles in red and secondary ones in yellow, for a week or longer, one workout or one exercise. `WorkoutMuscles` decides from the name and the muscle group of an exercise. Weeks count every workout on the day it was done, whether it came from the plan or from a routine; the statistics of the website only know the weeks of the plan.

**Training in the calendar:** *Manage training › Calendar* has one switch that keeps every planned workout and run in Apple Calendar, also those of later plans (`TrainingCalendar`). The address of an appointment says which workout or run it is, so it is found again after installing the app or on another device. What changes in the plan changes there, what is moved there moves in the plan, and what is deleted there stays away until it is put back. A time that was changed for one day stays. A workout of the plan that was done before the plan begins counts as an extra one, so the plan still asks for it.

**Running:** add a run from screenshots of Huawei Health or Strava. Claude or ChatGPT reads them, the app checks that the numbers are possible, and you approve before anything is saved. *Manage training › Training plan* shows the runs between the gym workouts of each week. The **running plan** is made on the iPhone from your race, your weekly distance, your own easy pace and the days with leg training. It shows the next run, can be changed run by run or with Claude or ChatGPT, goes to Apple Calendar when you want that, and marks a run when you log one on the same day. **Done as planned** logs a run with the distance and pace of the plan, without screenshots; screenshots that come later replace those numbers, and until then they do not count for a race estimate. The menu of the runs exports them all as a CSV file. **Change start date** moves a running plan or a gym plan. A race stays on its day, and a gym plan always starts on a Monday. Runs, a race and a plan can also be put on the phone from the Mac, see *Running data from the Mac*. Useful screenshots: *Segments* and *Details* in Huawei Health, and once *Heart Rate Zones* in Strava for your maximum heart rate. Runs are stored on the iPhone only, so they are lost when the app is deleted without a backup of the phone.

**ChatGPT Dots** can connect to Apple Reminders on the iPhone. The tasks of this app are kept there, so a Dot sees and changes the same list.

**Lock screen:** the focus timer and an open workout are shown as a Live Activity, with buttons to pause, complete a set, change its reps, change the rest or give the reps in reserve. The check button completes the set that it shows, once. The question about reps in reserve stays until the next set is done.

**Old workouts:** the website gives the last hundred workouts. The ones before that stay on the iPhone, so the history and the graphs go back as far as this phone does.

**The focus timer** (Pomodoro and stopwatch) takes the appointment of this moment from the calendar and counts down to its end; this can be turned off. It exists only in the app. Its history stays on the device and can be exported as CSV. Dates in voice notes are recognised too, and are added only after you confirm them.

**Voice notes in folders:** *More › Voice notes* has folders inside folders. Hold a note to move it. Folders are kept on the iPhone; the website has one list. **Spoken notes** are audio with text that came over the cable, see *Spoken notes and study packs from the Mac*: the text follows the voice, tapping a paragraph goes there, listening goes on where it stopped, and a folder can play straight through. The button of the folder and the circle in front of each note play and pause. On a headset two presses go to the next note of the folder and three to the one before. The search also looks in what is said, and plays from the sentence it found; the place where listening stopped stays until somebody has listened on from there for a minute. They need no connection and are never sent for transcription.

**Recording:** a call or an alarm pauses a recording, and it goes on by itself afterwards. When it cannot, a notification says so. Nothing else can play while the app records.

The physio workspace, the xPED course studio, Book Studio and the Video Overlay Builder stay on the website.

## On the Mac

The same screens, with a sidebar instead of tabs and the things a Mac app should have:

- **The library and Voice notes** keep their list in sight, with the open pack or note next to it. The arrow keys walk through the list, and a click with ⌘ or ⇧ chooses several packs.
- **Today** has the month, studying and training, the timer and tomorrow next to the list. Study, Gym, Running and the forms also use two columns.
- **Studying** takes the whole window.
- **Planning** opens with a week. Drag an appointment or task to another time or day, drag its lower edge to make it longer, and double-click an empty hour to add something. Of something that repeats only that one moves.
- **Menus and shortcuts:** ⌘N adds a task or appointment, ⇧⌘N does that by voice, ⌘1 to ⌘8 go to the places in the sidebar, ⌘[ goes back, ⌘R reloads, ⌘J opens the assistant, ⌘T shows the timer, ⌘K plays and pauses, and ⌘+ and ⌘− change the text size.
- **Studying with the keyboard:** Space shows the answer, 1 to 4 rate a card or choose an answer, ← and → go to another card, Return goes on and Escape closes.
- **The menu bar** shows the focus timer, and under it what is next today. It stays when the window is closed. *Settings › This Mac* can turn it off, and can open the app at login.
- **The focus timer** has a window of its own that can stay on top of everything.
- **Files** can be dragged from the Finder to every place that asks for one. A PDF has its contents and search results next to the page.
- **The right mouse button** has what is a swipe on the phone.

What is on your account (study packs, progress, the study plan, workouts) and in iCloud (Reminders, Calendar) is the same on both. What the iPhone keeps for itself is not: runs and the running plan, spoken notes, PDFs with their marks, Dutch texts for cards, and the history of the focus timer. Those can be copied once, see below. Only the iPhone writes training in the calendar; the Mac shows it.

There is no camera, no lock screen and no Live Activity on a Mac.

### Install

macOS 15 or later. The app needs no provisioning profile, so it does not stop after seven days as on the iPhone.

```sh
xcodebuild -project ios/LectureProcessor.xcodeproj -scheme LectureProcessor -configuration Release -destination 'platform=macOS,arch=arm64' -derivedDataPath /tmp/management-mac ONLY_ACTIVE_ARCH=YES build
ditto /tmp/management-mac/Build/Products/Release/Management.app /Applications/Management.app
```

Or choose **My Mac** at the top of the Xcode window and press **Run**.

### Bring over what is only on the iPhone

The app reads `~/Library/Application Support/Management Import/com.lectureprocessor.mac/` when it starts, and moves what is there to its own folder. Files have the same place as on the iPhone, so the `incoming` files of the next sections work too. What the app already has is never written over.

```sh
to="$HOME/Library/Application Support/Management Import/com.lectureprocessor.mac"
for part in Runs Translations Focus Moments PDF Listening; do
  xcrun devicectl device copy from --device <udid> --domain-type appDataContainer --domain-identifier com.lectureprocessor.ios --source "Library/Application Support/$part" --destination "$to/$part"
done
```

Do not copy `Study`: it holds the number under which the iPhone counts answers, and two devices with one number lose each other's counts.

## Install on your own iPhone with a free Apple ID

You need this Mac with Xcode, a cable, and an iPhone or iPad with iOS 18 or later. A paid developer account is not needed.

**On the Mac**

1. Open `ios/LectureProcessor.xcodeproj` in Xcode.
2. Go to **Xcode › Settings › Apple Accounts**, click **+** and sign in with your Apple ID.
3. Connect the iPhone with a cable, unlock it and tap **Trust**.
4. In the left sidebar select the blue **LectureProcessor** project, then the target **LectureProcessor**, then the tab **Signing & Capabilities**.
5. Turn on **Automatically manage signing** and choose your name with **(Personal Team)** under **Team**. Do the same for the target **ManagementWidgets**. To keep your team out of the project file, put `DEVELOPMENT_TEAM = <team id>` in `ios/Local.xcconfig` instead; git ignores that file and both targets read it.
6. If Xcode says the bundle identifier is not available, change `APP_BUNDLE_IDENTIFIER` in `Config.xcconfig` to something of your own, for example `com.yourname.lectures`.

**On the iPhone**

7. Go to **Settings › Privacy & Security › Developer Mode**, turn it on and restart. The option appears after the iPhone has been connected to Xcode.

**Install**

8. Choose your iPhone in the bar at the top of the Xcode window and press **Run** (⌘R). The first time, Xcode prepares the iPhone, which can take several minutes.
9. If the iPhone says the developer is not trusted, go to **Settings › General › VPN & Device Management**, tap your Apple ID and tap **Trust**. Open the app again.

### After seven days

Apple lets a free account sign an app for seven days. After that the app does not open until you sign it again: connect the iPhone, open the project and press **Run**. Your sign-in, recordings and drafts stay, as long as you do not delete the app and do not change the bundle identifier. You can do this earlier than on day seven, which starts a new week.

After the first time it also works without a cable when the Mac and the iPhone are on the same Wi-Fi network.

Limits of a free account: three apps of your own at the same time on one iPhone, ten app identifiers a week (this app uses two), and no push notifications. The app uses local notifications instead: it tells you that processing is finished when it is open or was used recently.

## Running data from the Mac

A file with runs, a race and a plan can go straight to the app over the cable, for example one made from Strava. It has the form of an answer of the assistant (`runs`, `race`, `running_plan`, `user_max_heart_rate`), gets the same checks, and replaces the runs of the plan that are still to come. It can also hold `races` on the way to the main one, `training_times` (`gym`, `gym_weekend`, `run`, `run_weekend` as HH:MM and `gym_lead` in minutes), `training_calendar` (true turns on the switch that puts training in the calendar), and `strength` with a gym plan, which waits on the Training tab until you accept it; workouts on `skip_dates` are skipped. Keep such a file out of the repository: it is health data.

```bash
xcrun devicectl device copy to --device <udid> --domain-type appDataContainer --domain-identifier com.lectureprocessor.ios --source import.json --destination "Library/Application Support/Runs/incoming.json"
```

Open the app afterwards. It reads the file once and says how many runs were added.

## Spoken notes and study packs from the Mac

Audio with text goes in `Library/Application Support/Listening/incoming/`: the files in `audio/`, and `manifest.json` with `folders` (`id`, `name`, `parent_id`) and `notes` (`id`, `title`, `about`, `folder_id`, `file`, `seconds`, `order`, and `paragraphs`: for each paragraph a list of `[start in seconds, sentence]`). The app takes them over when it opens and every file is there. The same `id` again replaces a note and keeps its folder and how far it was heard. The audio is left out of the backup of the iPhone, so keep the files.

PDFs go in `Library/Application Support/PDF/incoming/`: the files in `files/`, and `manifest.json` with `files` (`id`, `pack_id`, `title`, `file`). Copy the manifest last. The same `id` again replaces a PDF and keeps its marks.

Study packs go in `Library/Application Support/Listening/packs-incoming.json`: `title`, `folders`, and `packs` (`id`, `title`, `folder_id`, `flashcards`, `test_questions`, and `note_id` for the spoken note about the same subject). They wait on the Study tab until you add them, and then become normal packs on your account. After a lost connection it goes on where it was.

Dutch texts for cards and questions that are in English go in `Library/Application Support/Translations/incoming.json`. `texts` has the Dutch parts of each item, under a key made from the English on the account: the first sixteen hexadecimal digits of the SHA-256 of the parts, without spaces around them and with the character U+001F in between. The parts are front and back, or the question, its options and the explanation. Use the front as the website saved it: it adds a question mark to some (`normalize_flashcard_front`). `english` can hold better English under the same keys. Texts that are in the app already stay, unless the new file has the same key. The texts are only on this device. **NL | EN** at the top of a study session, and under the cards of a pack, chooses the language.

## Signing in

Use the email address and password of your account on the website.

If you use Google on the website, choose **Continue with Google**. "Forgot password?" does not help for an account that only uses Google: no email arrives.

The Google button works through an iOS app registered in the Firebase project, with the bundle identifier `com.lectureprocessor.ios`. If you change the bundle identifier, register the new one too:

1. Open the [Firebase console](https://console.firebase.google.com), choose the project, then **Project settings › General › Add app › iOS**.
2. Enter the bundle identifier and finish the steps. The SDK is not needed.
3. Download `GoogleService-Info.plist` and copy the value of `CLIENT_ID` to `GOOGLE_IOS_CLIENT_ID` in `Config.xcconfig`. The button is hidden when this value is empty.

## Development

| Path | Contents |
| --- | --- |
| `LectureProcessor/App` | App entry, tabs and routes |
| `LectureProcessor/Core` | API client, sign-in, design, audio, Markdown, files, job tracking |
| `LectureProcessor/Core/Platform` | What differs between iPhone and Mac, under one name |
| `LectureProcessor/Mac` | The Mac app: window, sidebar, menus, menu bar, text and PDF views |
| `LectureProcessor/Features` | One folder per part of the app |
| `Shared` | What the app and the lock screen both use |
| `ManagementWidgets` | The Live Activities on the lock screen and in the Dynamic Island |
| `LectureProcessorTests` | Unit tests |
| `Tools` | Offline preview server, checks and screenshots |

There are no third-party packages. New files in `LectureProcessor` become part of the app by themselves.

`Tools/preview_server.py` runs the real Flask routes with in-memory data, a fake sign-in and scripted AI output. It also stands in for the Claude and OpenAI APIs, and refuses requests the real ones would refuse. No request can reach a real account or cost money:

```sh
.venv/bin/python ios/Tools/preview_server.py --port 5199
```

Test builds use it with the launch argument `-LPBaseURL http://127.0.0.1:5199`. Sign in with `student@example.edu` and `preview-only`. Release builds always use the website.

`Tools/check.sh` type-checks the app, `Tools/test.sh` runs the unit tests and `Tools/shoot.sh` takes screenshots. For the Mac these are `check.sh mac`, `LP_DEVICE=mac test.sh` and `shoot_mac.py`. See [the feature guide](Tools/FEATURE_GUIDE.md) for conventions.
