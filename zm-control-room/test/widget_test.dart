import 'package:flutter_test/flutter_test.dart';
import 'package:zm_control_room/main.dart';

void main() {
  testWidgets('shows the control room dashboard and navigation', (tester) async {
    await tester.pumpWidget(const ZmControlRoomApp());
    expect(find.text('ZM ACADEMY'), findsOneWidget);
    expect(find.text('أهلًا بك في غرفة التحكم'), findsOneWidget);
    expect(find.text('الرئيسية'), findsOneWidget);
    expect(find.text('مهمة جديدة'), findsOneWidget);
  });
}
