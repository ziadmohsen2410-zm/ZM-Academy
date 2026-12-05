# ZM Academy Flutter client
Native Flutter foundation isolated from the existing website and Capacitor app.

## Current foundation
- Arabic RTL app shell and black/gold theme.
- Student, parent, teacher, and administration entry points.
- HTTPS health check against the existing Worker.
- No database migration or production API mutation.

## Local development
Install Flutter stable, then run:
```sh
cd flutter_app
flutter pub get
flutter analyze
flutter test
flutter run
```
For an isolated Preview API:
```sh
flutter run --dart-define=ZM_API_BASE_URL=https://YOUR-PREVIEW-WORKER.workers.dev
```

## Migration sequence
1. Verify each role's API authentication contract.
2. Implement secure login and session storage.
3. Port student and parent dashboards.
4. Port teacher workflows and a separate administration application.
5. Port exams, attendance, notifications, purchases, uploads, PDF viewing, and ads.
6. Complete regression/device testing before production cutover.

The website, Worker, D1 database, and existing APK remain the source of truth during migration.
