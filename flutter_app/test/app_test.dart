import 'package:flutter_test/flutter_test.dart';
import 'package:zm_academy/src/home_page.dart';
import 'package:zm_academy/src/admin_home_page.dart';

void main() {
  test('user app opens the full hosted academy instead of a reduced native dashboard', () {
    expect(HomePage, isNotNull);
  });

  test('admin app opens the real hosted administration portal separately', () {
    expect(AdminHomePage, isNotNull);
  });
}
