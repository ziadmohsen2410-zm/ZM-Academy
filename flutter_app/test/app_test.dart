import 'package:flutter_test/flutter_test.dart';
import 'package:zm_academy/src/home_page.dart';
import 'package:zm_academy/src/admin_home_page.dart';

void main() {
  test('user app opens the complete existing academy website', () {
    expect(HomePage.academyUrl, 'https://ziadmohsen2410-zm.github.io/ZM-Academy/');
  });

  test('admin app opens the actual administration portal with a separate app entry', () {
    expect(AdminHomePage.adminUrl, 'https://ziadmohsen2410-zm.github.io/ZM-Academy/admin.html');
  });
}
