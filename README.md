<p align="center">
  <img src="assets/icon.png" width="112" alt="NoteGlade app icon">
</p>

<h1 align="center">NoteGlade</h1>

<p align="center">A read-only reader for notes synced with <a href="https://github.com/naveedharri/baalda">Baalda</a>.</p>

NoteGlade opens the notes, dashboards, images and PDFs in a Baalda vault on your phone. It fetches one document at a time, so you do not have to sync the whole vault to read a single note. It never changes anything on the server.

> [!NOTE]
> NoteGlade is an independent project. It is not affiliated with or endorsed by the Baalda project.

<p align="center">
  <a href="assets/demo.mp4">
    <img src="assets/demo.gif" width="320" alt="NoteGlade preview with sample notes and an illustrative dashboard">
  </a>
</p>
<p align="center">
  <sub>Illustrative preview with sample data, including the dashboard totals. <a href="assets/demo.mp4">Open the MP4</a></sub>
</p>

## Status

This is an early version (MVP). There is no App Store release, so you build it from source.

If you already generated `ios/` or `android/`, use a fresh checkout or back up any local native edits before regenerating the projects with `npx expo prebuild --clean`.

| | |
| --- | --- |
| iOS 26 and later | Supported. Earlier versions are not |
| Android 14 (API 34) and later | Native preview with offline reading, PDF and dashboard support |
| Self-hosted Baalda | Tested with [0.1.133](https://github.com/naveedharri/baalda/releases/tag/v0.1.133). Needs 0.1.76 or later, and 0.1.83 or later for the vault's home page |
| Baalda Cloud | Available on the sign-in screen, but not tested with a real account |

## Android preview

Kotlin and Jetpack Compose render Android screens in `modules/reader/android`. The isolated WebView for interactive pages is in `modules/dashboard-view/android`. Both platforms use `App.tsx` for navigation, authentication, downloads, reading positions and dashboard permissions. Android stores saved copies in private no-backup storage, renders PDFs with PdfRenderer and loads HTML through an isolated WebView. Interactive pages require a WebView with document-start scripts and origin-scoped messaging. If isolation checks fail, the reader offers source view.

## Reader features

- **Browse and Gallery** show folders and documents without downloading their contents.
- **Search** covers the whole vault, one folder, or the copies saved on your phone.
- **Markdown** includes tables, code, images, footnotes, callouts, `==highlights==` and `[[note links]]`. You can also view the source.
- **Web links** show their address and ask before they open outside the app.
- **Mermaid diagrams** are drawn on the phone, with formulas and the hand-drawn look, also without a connection. The enlarged view also shows their code.
- **HTML in a note** becomes ordinary text, tables, images and links. Its scripts and styles are left out. A ```` ```html ```` block can also show its code, to read or copy.
- **Code** shows its language, colors and a copy button.
- **Interactive HTML** pages run in an isolated view. A page must ask before it reads other notes.
- **Offline copies** are saved only when you choose a document, and they can be searched without a connection.
- **Home** shows the vault's home page or a note or dashboard that you choose.
- **Last place** brings you back to the page and position you were reading. Choose for how long in Settings.

## Build and run on iOS

You need macOS, Node.js 24, CocoaPods, and an Xcode version that includes the iOS 26 SDK or later.

```sh
git clone https://github.com/kyojinkim/noteglade.git
cd noteglade
npm ci
npm run ios -- --configuration Release
```

This builds the app and opens it in the iOS Simulator. Use `npm run ios` for a development build. Expo Go does not work because the app has its own native modules.

### Install on an iPhone

1. Change `ios.bundleIdentifier` in `app.json` to an identifier you own.
2. Run `npx expo prebuild --platform ios`.
3. Open `ios/NoteGlade.xcworkspace` in Xcode and choose your team under **Signing & Capabilities**.
4. Connect the iPhone and run `npm run ios -- --device --configuration Release`.

The `ios` folder is generated. Make lasting changes in `app.json` or `modules`, not in that folder.

## Build and run on Android

You need Node.js 24 and Android Studio with the Android SDK. Set the `ANDROID_HOME` environment variable to the SDK folder, for example `~/Library/Android/sdk` on macOS. The phone or emulator must run Android 14 (API 34) or later.

```sh
git clone https://github.com/kyojinkim/noteglade.git
cd noteglade
npm ci
npm run android -- --variant release
```

This builds the app and opens it in a running Android emulator. Start the emulator from Android Studio first. Use `npm run android` for a development build. Expo Go does not work on Android either.

### Install on an Android phone

1. On the phone, turn on **Developer options** and then **USB debugging**.
2. Connect the phone and allow debugging when the phone asks.
3. Run `npm run android -- --device --variant release`.

You do not need a developer account. The build is signed with the debug key that Expo generates. That is enough to install the app on your own phone, but not to publish it.

The `android` folder is generated. Make lasting changes in `app.json` or `modules`, not in that folder.

## Connect to a server

Choose **Self-hosted** and enter the full HTTPS address, including any port and path. Then sign in with your Baalda email and password. The server must support selective downloads (the `bootstrap-only` feature). Vaults that need a key stored on another device cannot be opened.

## How it works

TypeScript handles sign-in, sync, storage and access checks. SwiftUI and Jetpack Compose draw the interface and report user actions. Native views receive only the data they display, never session tokens.

| Path | Contents |
| --- | --- |
| `App.tsx` | App start, sign-in and vault selection |
| `src/server` | Server client, sessions and document listings |
| `src/reader` | Decoding of notes and attachments |
| `src/search` | Vault, folder and offline search |
| `src/storage` | Saved copies, the Keychain and access state |
| `src/dashboard` | Isolation, consent and note access for HTML pages |
| `src/screens`, `src/viewers` | Screens and document viewers |
| `modules/reader` | Native storage, file transfer, SwiftUI and Compose screens |
| `modules/dashboard-view` | Swift and Kotlin web views for interactive HTML |
| `scripts` | The scripts that collect library licenses and build the plugins of Mermaid |
| `tests` | Tests with synthetic data |

## Privacy and security

- The app connects only to the server you choose and the file storage that server points to. It has no analytics.
- Only HTTPS is accepted, and redirects are refused. Session tokens go only to your server and stay in the device's Keychain.
- Attachments are checked for size and SHA-256 before they are shown.
- Access is checked again when you open a document and when the phone reaches the server again. Without an answer from the server, the phone cannot know that access was removed. Saved copies stay readable until the server refuses them. If the phone cannot store a refusal, for example because its storage is full, and the app then closes, the copy can be read offline until the phone reaches the server again. A copy that stands in for a slow or failed document is marked **Saved copy**. A page also says when only some of its files are saved copies.
- Saved copies use iOS file protection or Android private storage and are excluded from backups. Signing out deletes them.

### Interactive HTML

HTML pages run in a sandboxed frame without direct network access. Their styles, scripts, fonts and images must be files in the vault, so pages that depend on a CDN or an external API may not work.

A page that uses the Baalda dashboard SDK must ask before it reads other notes. The approval applies to that document on that phone. If its HTML or scripts change, the page must ask again. You can revoke an approval in **Settings → Dashboard access**. Saved pages cannot read other notes while the phone is offline.

### Report a vulnerability

Please do not open a public issue. Use **Security → Report a vulnerability** on GitHub if it is available. Otherwise, open an issue that asks for a private contact and leave out the details. [SECURITY.md](SECURITY.md) lists what to include and what is in scope.

## Limits

- NoteGlade cannot create, edit or delete notes.
- Online search uses the server's top 100 results, plus matching titles and paths. In a folder, the app can also check up to 400 more notes at a time.
- A dashboard can query up to 100 Markdown notes, in its own folder or a subfolder.
- Attachments can be up to 128 MiB. Files used by an HTML page can be up to 8 MiB each and 32 MiB in total.

## Development

```sh
npm run typecheck
npm run lint
npm test
```

The iOS storage, web view and diagram code also has native tests that run on macOS:

```sh
swiftc modules/reader/ios/Offline*.swift tests/storage-native.swift -o /tmp/storage-tests && /tmp/storage-tests
swiftc modules/dashboard-view/ios/{DashboardPolicy,DashboardPosition,DashboardChannel,DashboardSchemeHandler}.swift tests/surface-native.swift -o /tmp/surface-tests && /tmp/surface-tests
node scripts/plugins.mjs
swiftc modules/reader/ios/DiagramRenderer.swift tests/diagram-native.swift -o /tmp/diagram-tests && /tmp/diagram-tests
```

The Android storage code has tests that run on the JVM. The Android web view test needs a running emulator or a connected phone, because it uses a real WebView. Both need `ANDROID_HOME` and the generated `android` folder:

```sh
npx expo prebuild --platform android
cd android
./gradlew :reader:testDebugUnitTest
./gradlew :dashboard-view:connectedDebugAndroidTest
```

After you change a dependency, run `npx expo prebuild` and then `npm run licenses`. This updates the list in **Settings → Open-source licenses**. The script reads the iOS pods and asks Gradle for the libraries in the Android release app, so it needs `ANDROID_HOME`. It downloads a few license texts from GitHub and SourceForge.

### Manual dashboard check on iOS and Android

[tests/dashboard.html](tests/dashboard.html) is a manual test page. The automated tests use their own fixtures.

1. In a test vault, put the HTML file and a note named `Example.md` at the vault root. Give the note recognizable sample text.
2. Open the HTML page in NoteGlade while online. Check that it shows `Ready ios` or `Ready android`.
3. Tap **Read** and approve access if prompted. Verify the sample text appears.
4. Tap **Tag totals** and verify that the page reports `Unsupported: Vault-wide tag counts aren’t available on mobile yet.`
5. Tap **Open note** and verify that `Example.md` opens.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks to run and the rules for the code.

## License

NoteGlade is available under the [Apache License 2.0](LICENSE). It includes code adapted from Baalda under the same license. See [NOTICE](NOTICE) for details. The licenses of the libraries in the app are in [`licenses.json`](modules/reader/resources/licenses.json) and in **Settings → Open-source licenses**.

"Baalda" is a trademark of the Baalda project and is used here only to describe compatibility.
