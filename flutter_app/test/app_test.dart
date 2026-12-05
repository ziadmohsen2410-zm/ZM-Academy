import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zm_academy/src/home_page.dart';
import 'package:zm_academy/src/admin_home_page.dart';

void main() {
  testWidgets('user app shows native role entry points', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: HomePage()));
    expect(find.text('بوابة الطالب'), findsOneWidget);
    expect(find.text('بوابة ولي الأمر'), findsOneWidget);
    expect(find.text('بوابة المدرس'), findsOneWidget);
  });

  testWidgets('admin app starts at its native administration sign-in entry', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: AdminHomePage()));
    expect(find.text('تطبيق إدارة الأكاديمية'), findsOneWidget);
    expect(find.text('دخول الإدارة'), findsOneWidget);
  });
}
