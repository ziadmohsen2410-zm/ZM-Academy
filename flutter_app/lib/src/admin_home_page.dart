import 'package:flutter/material.dart';
import 'academy_webview_page.dart';

class AdminHomePage extends StatelessWidget {
  const AdminHomePage({super.key});

  static const _adminUrl = 'https://ziadmohsen2410-zm.github.io/ZM-Academy/admin.html';

  @override
  Widget build(BuildContext context) => const AcademyWebViewPage(
    url: _adminUrl,
    title: 'ZM Academy | الإدارة',
  );
}
