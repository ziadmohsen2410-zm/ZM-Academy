// Flutter 3.50.2 currently deprecates the standard Material import during its SDK transition.
// The app uses the same API and suppresses this SDK-only deprecation in lib/main.dart.
// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:zm_control_room/main.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets('shows the control room dashboard and navigation', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();
    expect(find.text('ZM AI'), findsOneWidget);
    expect(find.text('أهلًا بك في غرفة التحكم'), findsOneWidget);
    expect(find.text('الرئيسية'), findsOneWidget);
    expect(find.text('مهمة جديدة'), findsOneWidget);
  });

  testWidgets('shows account screen as not configured until HTTPS backend is supplied', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.tap(find.text('الحساب').last);
    await tester.pumpAndSettle();
    expect(find.text('الخادم غير مُعدّ'), findsOneWidget);
    expect(find.text('تسجيل الدخول'), findsOneWidget);
    final loginButton = tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'دخول'));
    expect(loginButton.onPressed, isNull);
  });

  testWidgets('first-owner setup is available but disabled until the HTTPS backend is configured', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.tap(find.text('الحساب').last);
    await tester.pumpAndSettle();
    // The owner setup card is below the fold on the default test viewport.
    final ownerSetup = find.text('تهيئة أول مالك للنظام');
    await tester.ensureVisible(ownerSetup);
    await tester.pumpAndSettle();
    await tester.tap(ownerSetup);
    await tester.pumpAndSettle();
    expect(find.text('اسم المالك'), findsOneWidget);
    expect(find.text('مفتاح التهيئة السري'), findsOneWidget);
    final setupButton = tester.widget<OutlinedButton>(
      find.widgetWithText(OutlinedButton, 'إنشاء حساب المالك الأول'),
    );
    expect(setupButton.onPressed, isNull);
    expect(find.textContaining('لا يُحفظ على الجهاز'), findsOneWidget);
  });

  testWidgets('assistant stores local drafts without pretending to call an AI provider', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.tap(find.text('مساعد AI').last);
    await tester.pumpAndSettle();
    expect(find.text('لا يتم إنشاء ردود وهمية. تُحفظ المحادثة محليًا، ويُرسل الطلب فقط عند تهيئة الخادم وتسجيل الدخول.'), findsOneWidget);
    expect(find.text('عنوان خادم ZM AI غير مضبوط في هذا الإصدار.'), findsOneWidget);
    final composer = find.byType(TextField);
    await tester.ensureVisible(composer);
    await tester.tap(composer);
    await tester.enterText(composer, 'اختبار رسالة محلية');
    await tester.pump();
    expect(tester.widget<TextField>(composer).controller!.text, 'اختبار رسالة محلية');
    // The composer is in the fixed bottom panel; dismiss the keyboard before tapping its save action.
    tester.binding.focusManager.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    final saveDraftButton = find.byTooltip('حفظ كمسودة محلية');
    expect(saveDraftButton, findsOneWidget);
    await tester.tap(saveDraftButton);
    await tester.pumpAndSettle();
    // The saved message is appended below the heading and provider card in a lazy ListView.
    // Scroll it into the built viewport before asserting its rendered text.
    await tester.scrollUntilVisible(
      find.text('اختبار رسالة محلية'),
      250,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('اختبار رسالة محلية'), findsOneWidget);
    expect(find.text('رسالتك'), findsOneWidget);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString('zm_ai.assistant_conversation'), contains('اختبار رسالة محلية'));
  });

  testWidgets('research mode is clearly limited and returns to normal chat', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.tap(find.text('مساعد AI').last);
    await tester.pumpAndSettle();

    final searchToggle = find.byTooltip('بحث المصادر العامة المحدود');
    expect(searchToggle, findsOneWidget);
    await tester.tap(searchToggle);
    await tester.pumpAndSettle();

    expect(find.text('بحث محدود: ويكيبيديا + أبحاث Crossref وOpenAlex + أخبار GDELT — لا يغطي كامل الإنترنت.'), findsOneWidget);
    expect(find.text('ابحث في المصادر العامة'), findsOneWidget);
    expect(find.text('ابحث في المقالات المرجعية والأبحاث الأكاديمية...'), findsOneWidget);

    await tester.tap(find.byTooltip('العودة إلى المحادثة'));
    await tester.pumpAndSettle();
    expect(find.text('إرسال إلى ZM AI'), findsOneWidget);
    expect(find.text('اكتب رسالتك هنا...'), findsOneWidget);
  });

  testWidgets('shows honest provider status and role boundaries', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.tap(find.text('الاتصالات').last);
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('FreeLLMAPI — مرشح تجريبي فقط'),
      300,
      scrollable: find.byType(Scrollable).last,
    );
    expect(find.text('FreeLLMAPI — مرشح تجريبي فقط'), findsOneWidget);
    expect(find.text('الحالة: غير متصلين بالتطبيق. الأدوار أعلاه خطة توزيع وليست اتصالات فعلية.'), findsOneWidget);
    expect(find.text('Claude / المراجع'), findsOneWidget);
  });

  testWidgets('tracks task stages locally and labels progress as manual', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.tap(find.text('مهمة جديدة').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'اختبار مسار مهمة');
    await tester.tap(find.text('حفظ بالسجل'));
    await tester.pumpAndSettle();
    expect(find.text('اختبار مسار مهمة'), findsOneWidget);
    expect(find.text('مسودة'), findsOneWidget);
    await tester.tap(find.text('تحديث الحالة يدويًا'));
    await tester.pumpAndSettle();
    expect(find.text('تخطيط'), findsOneWidget);
  });

  testWidgets('persists task history when the app is recreated', (tester) async {
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();

    await tester.tap(find.text('مهمة جديدة').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'مهمة يجب أن تبقى بعد إعادة الفتح');
    await tester.tap(find.text('حفظ بالسجل'));
    await tester.pumpAndSettle();

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();
    await tester.tap(find.text('السجل').last);
    await tester.pumpAndSettle();

    expect(find.text('مهمة يجب أن تبقى بعد إعادة الفتح'), findsOneWidget);
  });

  testWidgets('Video Studio saves local drafts and never claims generation is live', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    await tester.pumpAndSettle();
    await tester.tap(find.text('استوديو الفيديو').last);
    await tester.pumpAndSettle();

    expect(find.textContaining('محرك توليد الفيديو غير متصل حاليًا'), findsOneWidget);
    expect(find.text('توليد الفيديو غير متاح بعد'), findsOneWidget);
    final fields = find.byType(TextField);
    expect(fields, findsNWidgets(2));
    await tester.enterText(fields.at(0), 'فيديو تعليمي');
    await tester.enterText(fields.at(1), 'شرح مبسط عن التفكير المنطقي');
    final saveButton = find.text('حفظ المشروع كمسودة');
    await tester.ensureVisible(saveButton);
    await tester.pumpAndSettle();
    await tester.tap(saveButton);
    await tester.pumpAndSettle();

    // The saved project is below the form in a lazy ListView; bring it into view first.
    await tester.scrollUntilVisible(
      find.text('فيديو تعليمي'),
      250,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('فيديو تعليمي'), findsOneWidget);
    expect(find.text('مسودة محلية • لم يتم توليد فيديو'), findsOneWidget);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString('zm_ai.video_studio.projects'), contains('شرح مبسط عن التفكير المنطقي'));
  });
}
