# The Android app

The site (<https://configmycharger.app>) in a web view, with what a web view lacks: Bluetooth to the ESP32 bridge,
alerts with the screen off, and saving files to Downloads. Pages and features come from the site, so they update with
it, and after one visit they open offline. No dependencies besides the Android SDK.

The page talks to the app through `web/app.ts`. Only pages of the site itself are shown in the app.

Not in this version: USB from the phone.

## Build

`gradle -p android assembleDebug` (JDK 17 or newer, Android SDK 36, Gradle 8.14). GitHub builds it on every change
here (Actions > Android app), with the APK as the run's artifact. A debug APK is signed with a throwaway key, so a
later one does not install over it: remove the app first.

## Releases and the signing key

Android installs an update only if it is signed with the same key as the installed app. Whoever has the key can make
an update that phones accept, and without it no update is possible (people would have to remove the app first). It is
never committed and never sent to anyone.

### Once: make the key and give it to GitHub

1. On your own computer (`keytool` comes with any JDK, and with Android Studio):

       keytool -genkeypair -keystore configmycharger.jks -alias app -keyalg RSA -keysize 4096 -validity 10000

   Choose a long password. The alias has to be `app`.
2. Copy the file as text. Windows PowerShell:
   `[Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\configmycharger.jks")) | Set-Clipboard`.
   Linux: `base64 -w0 configmycharger.jks`. macOS: `base64 -i configmycharger.jks | pbcopy`.
3. In the repository: **Settings > Environments > New environment**, named `android-release`. Under **Deployment
   branches and tags**, allow only `main`. Add two **environment secrets**: `ANDROID_KEYSTORE_BASE64` (the text from
   step 2) and `ANDROID_KEYSTORE_PASSWORD`.
4. Keep `configmycharger.jks` and the password somewhere safe of your own, offline.

### Release

**Actions > Android release > Run workflow** on `main`, with a version such as `0.1.0`, higher than the last. It builds
and signs the app, publishes the GitHub release `android-v0.1.0` and publishes the site again, which then offers the
download at `https://configmycharger.app/bridge.html?app` (no page links there) and tells installed apps about it
(`app/version.json`, see `Updates.java`). That is unlisted, not private: anyone who has the address, or looks at the
repository's releases, can download it.
