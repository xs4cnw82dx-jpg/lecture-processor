# Lecture Processor for iPhone and iPad

A native SwiftUI app for [Lecture Processor](https://lectureprocessor.com). It uses the same accounts and data as the website. The backend needs no changes for it.

The app covers the website except the physio workspace, the xPED course studio, Book Studio and the Video Overlay Builder. Those stay on the website.

One part exists only in the app: a focus timer with Pomodoro, stopwatch and time tracking. Its history stays on the device and can be exported as CSV.

Voice notes are read for dates and times, in Dutch and English. When you mention one, the app asks whether to add it to Apple Reminders or Calendar. Nothing is added without your confirmation.

## Install on your own iPhone with a free Apple ID

You need this Mac with Xcode, a cable, and an iPhone or iPad with iOS 18 or later. A paid developer account is not needed.

**On the Mac**

1. Open `ios/LectureProcessor.xcodeproj` in Xcode.
2. Go to **Xcode › Settings › Apple Accounts**, click **+** and sign in with your Apple ID.
3. Connect the iPhone with a cable, unlock it and tap **Trust**.
4. In the left sidebar select the blue **LectureProcessor** project, then the target **LectureProcessor**, then the tab **Signing & Capabilities**.
5. Turn on **Automatically manage signing** and choose your name with **(Personal Team)** under **Team**.
6. If Xcode says the bundle identifier is not available, change `APP_BUNDLE_IDENTIFIER` in `Config.xcconfig` to something of your own, for example `com.yourname.lectures`.

**On the iPhone**

7. Go to **Settings › Privacy & Security › Developer Mode**, turn it on and restart. The option appears after the iPhone has been connected to Xcode.

**Install**

8. Choose your iPhone in the bar at the top of the Xcode window and press **Run** (⌘R). The first time, Xcode prepares the iPhone, which can take several minutes.
9. If the iPhone says the developer is not trusted, go to **Settings › General › VPN & Device Management**, tap your Apple ID and tap **Trust**. Open the app again.

### After seven days

Apple lets a free account sign an app for seven days. After that the app does not open until you sign it again: connect the iPhone, open the project and press **Run**. Your sign-in, recordings and drafts stay, as long as you do not delete the app and do not change the bundle identifier. You can do this earlier than on day seven, which starts a new week.

After the first time it also works without a cable when the Mac and the iPhone are on the same Wi-Fi network.

Limits of a free account: three apps of your own at the same time on one iPhone, and no push notifications. The app uses local notifications instead: it tells you that processing is finished when it is open or was used recently.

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
| `LectureProcessor/Features` | One folder per part of the app |
| `LectureProcessorTests` | Unit tests |
| `Tools` | Offline preview server, checks and screenshots |

There are no third-party packages. New files in `LectureProcessor` become part of the app by themselves.

`Tools/preview_server.py` runs the real Flask routes with in-memory data, a fake sign-in and scripted AI output. No request can reach a real account:

```sh
.venv/bin/python ios/Tools/preview_server.py --port 5199
```

Test builds use it with the launch argument `-LPBaseURL http://127.0.0.1:5199`. Sign in with `student@example.edu` and `preview-only`. Release builds always use the website.

`Tools/check.sh` type-checks the app, `Tools/test.sh` runs the unit tests and `Tools/shoot.sh` takes screenshots. See [the feature guide](Tools/FEATURE_GUIDE.md) for conventions.
