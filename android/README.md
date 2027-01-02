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

Android installs an update only if it is signed with the same key as the installed app. The key is never committed.
A release is signed when `ANDROID_KEYSTORE` (the file's path), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and
`ANDROID_KEY_PASSWORD` are set. No release is published yet.

The app asks `https://configmycharger.app/app/version.json` for a newer version (see `Updates.java`).
