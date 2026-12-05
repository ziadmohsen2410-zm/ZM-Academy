import 'package:flutter_test/flutter_test.dart';
import 'package:zm_academy/src/app.dart';

void main() {
  testWidgets('renders ZM Academy role entry points', (tester) async {
    await tester.pumpWidget(const ZMAcademyApp());

    expect(find.text('ZM Academy'), findsOneWidget);
    expect(find.text('الطالب'), findsOneWidget);
    expect(find.text('ولي الأمر'), findsOneWidget);
    expect(find.text('المدرس'), findsOneWidget);

    // The administration entry is lower in the scrollable home page.
    await tester.scrollUntilVisible(find.text('الإدارة'), 250);
    expect(find.text('الإدارة'), findsOneWidget);
  });
}
