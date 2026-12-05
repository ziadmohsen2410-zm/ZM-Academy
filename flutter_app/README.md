# ZM Academy Flutter clients

Two Android Flutter shells load the existing ZM Academy web platform and its existing Worker/D1 backend rather than rebuilding reduced, disconnected role dashboards.

- User APK: opens the full academy homepage. Students, parents, and teachers continue through the existing role-aware web flows.
- Admin APK: opens the real `admin.html` administration portal and is built with a separate Android application ID.
- The hosted site remains the source of truth for ads, in-platform notifications, role permissions, exams, attendance, purchases, content, and the existing PDF.js viewer.

## Important verification boundary

This WebView migration is a compatibility bridge, not proof that every native Android integration is complete. Before release, test on physical Android devices:
- sign-in, session persistence, logout, and all four roles;
- HTML file chooser uploads and downloads;
- PDF.js viewing and media playback;
- external links and WhatsApp handoff;
- in-app notification updates and native push notifications;
- Android back navigation, app lifecycle, and offline/retry behavior.

Native push delivery is not implemented by simply loading the website in a WebView; it requires a verified FCM/native notification integration. Do not describe external push as complete until that integration is tested.

## Local development

Install Flutter stable, then run:
```sh
cd flutter_app
flutter pub get
flutter analyze
flutter test
flutter run
```

The existing website, Worker, D1 database, and production configuration are not changed by this Flutter wrapper.
