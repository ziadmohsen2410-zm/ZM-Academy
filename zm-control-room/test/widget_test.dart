// Flutter 3.50.2 currently deprecates the standard Material import during its SDK transition.
// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:zm_control_room/main.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets('opens on the ask tab with three plain actions', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();
    expect(find.text('ZM AI'), findsOneWidget);
    expect(find.text('اسألني أي حاجة.'), findsOneWidget);
    expect(find.text('اسأل'), findsOneWidget);
    expect(find.text('ابحث'), findsOneWidget);
    expect(find.text('صوّر'), findsOneWidget);
    expect(find.text('الرئيسية'), findsNothing);
    expect(find.text('مهمة جديدة'), findsNothing);
  });

  testWidgets('code mode is a visible choice on the ask tab', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();

    expect(find.text('عام'), findsOneWidget);
    expect(find.text('برمجة'), findsOneWidget);
    expect(find.text('اكتب سؤالك هنا…'), findsOneWidget);

    await tester.tap(find.text('برمجة'));
    await tester.pumpAndSettle();

    // The composer says which mode it is in, so a switched mode is never silent.
    expect(find.text('اكتب طلب البرمجة…'), findsOneWidget);
  });

  testWidgets('the attach button says what it does and opens a file sheet', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();

    // Pictures are hidden for now, so the button names the files it takes instead
    // of promising photos, and it is never a bare disabled plus.
    expect(find.text('إرفاق ملف'), findsOneWidget);
    await tester.tap(find.text('إرفاق ملف'));
    // The button shows a small spinner while the picker is open, so this screen
    // never settles; two frames are enough to see the sheet.
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 600));

    expect(find.text('PDF أو Word أو Excel'), findsOneWidget);
    expect(find.text('ملف PDF أو Word أو Excel'), findsOneWidget);
    expect(find.text('صورة من المعرض'), findsNothing);
    expect(find.text('صورة من الكاميرا'), findsNothing);
  });

  testWidgets('search tab asks one question in plain words', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();
    await tester.tap(find.text('ابحث'));
    await tester.pumpAndSettle();
    expect(find.text('دوّر عن إيه؟'), findsOneWidget);
    expect(find.text('أسعار الذهب النهاردة'), findsOneWidget);
  });

  testWidgets('image tab has one input and three plain size words', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();
    await tester.tap(find.text('صوّر'));
    await tester.pumpAndSettle();
    expect(find.text('اوصف الصورة اللي عايزها'), findsOneWidget);
    expect(find.text('صوّر أي حاجة'), findsOneWidget);
    expect(find.byTooltip('اعمل الصورة'), findsOneWidget);
    // No shape control: every picture comes back square, so the tab does not
    // offer a choice that would change nothing.
    expect(find.text('طولي'), findsNothing);
    expect(find.text('عريض'), findsNothing);
  });

  testWidgets('حسابي offers sign in and create account, with no owner strip', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.settings_outlined));
    await tester.pumpAndSettle();
    await tester.tap(find.text('حسابي'));
    await tester.pumpAndSettle();

    expect(find.text('دخول'), findsWidgets);
    expect(find.text('إنشاء حساب'), findsOneWidget);
    expect(find.text('البريد الإلكتروني'), findsOneWidget);
    // The owner-only status line belongs to the owner tools, not to a login screen.
    expect(find.textContaining('للمالك فقط'), findsNothing);
    expect(find.textContaining('إدارة المستخدمين والمنح'), findsNothing);
    // A new person has no display-name field until they choose to create an account.
    expect(find.text('الاسم اللي هيظهر'), findsNothing);
    // A forgotten password has a way back, on the sign-in side only.
    expect(find.text('نسيت كلمة المرور'), findsOneWidget);

    await tester.tap(find.text('إنشاء حساب'));
    await tester.pumpAndSettle();

    expect(find.text('الاسم اللي هيظهر'), findsOneWidget);
    expect(find.text('إنشاء الحساب'), findsOneWidget);
    expect(find.text('المتابعة باستخدام Google'), findsNothing);
    expect(find.text('نسيت كلمة المرور'), findsNothing);
  });

  testWidgets('settings shows account and about, and keeps owner tools away', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.settings_outlined));
    await tester.pumpAndSettle();

    expect(find.text('حسابي'), findsOneWidget);
    expect(find.text('عن التطبيق'), findsOneWidget);
    // Owner-only tools must not be reachable by a normal person or a tester.
    expect(find.text('إعدادات متقدمة'), findsNothing);
  });

  testWidgets('the services tab names the free services and never just spins', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();

    expect(find.text('الخدمات'), findsOneWidget);
    await tester.tap(find.text('الخدمات'));
    // The tab asks the server for its list, so two frames are enough to see the
    // answer; waiting for the spinner would wait forever.
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(find.text('خدمات مجانية شغالة من غير أي مفتاح'), findsOneWidget);
    // With no server address in this build the screen says so in plain words.
    expect(find.text('محتاج نت الأول.'), findsOneWidget);
    expect(find.text('جرّب تاني'), findsOneWidget);
  });

}
