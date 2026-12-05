import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zm_academy/src/app.dart';
import 'package:zm_academy/src/admin_home_page.dart';

void main() {
  testWidgets('user app contains only student, parent and teacher entry points', (tester) async {
    await tester.pumpWidget(const ZMAcademyApp());

    expect(find.text('ZM Academy'), findsOneWidget);
    expect(find.text('الطالب'), findsOneWidget);
    expect(find.text('ولي الأمر'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('المدرس'), 250);
    expect(find.text('المدرس'), findsOneWidget);
    expect(find.text('الإدارة'), findsNothing);
  });

  testWidgets('admin app has its own dedicated home screen', (tester) async {
    await tester.pumpWidget(const Directionality(
      textDirection: TextDirection.rtl,
      child: MaterialApp(home: AdminHomePage()),
    ));
    expect(find.text('تطبيق إدارة ZM Academy'), findsOneWidget);
    expect(find.text('تطبيق مستقل مخصص للإدارة فقط'), findsOneWidget);
  });
}
