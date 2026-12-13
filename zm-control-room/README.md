# ZM Control Room — Flutter Android app

Standalone companion app; it does not modify the production ZM Academy app, website, Worker, or database.

## Included in this first Flutter slice
- Arabic RTL Material 3 mobile dashboard with black/gold theme.
- Dashboard, task composer, connection status, and locally persisted task history.
- Task history is stored on-device using a versioned JSON schema and restored when the app reopens.
- Existing data is not intentionally cleared when the app updates; schema changes must include a migration and a regression test.
- Copy task to clipboard and open GitHub PR / Actions links.
- Honest connection indicators: GitHub access is currently available only through the ChatGPT GitHub connector; OpenCode, Claude, and Codex are not connected to this standalone app.
- No API keys, secrets, student data, or payment information are stored in the app.

## Build locally
```sh
flutter pub get
flutter analyze
flutter test
flutter build apk --debug
```

## CI
The GitHub Actions workflow in `.github/workflows/zm-control-room-flutter.yml` analyzes, tests, and builds a debug APK artifact. GitHub-hosted runners have usage quotas; this is not unlimited compute.

## Important next step
A real app-to-GitHub integration requires a secure backend or GitHub App with narrow permissions. Never embed a personal access token in Flutter assets, Dart code, or APK. No agent inference provider is configured, and no paid fallback is allowed.


## Launcher artwork
The Android staging build uses the approved original ZM AI Control Room artwork from `tooling/zm_launcher_icon.jpg`.
