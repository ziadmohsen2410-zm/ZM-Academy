import 'package:flutter/material.dart';
import 'academy_webview_page.dart';

class HomePage extends StatelessWidget {
  const HomePage({super.key});

  static const _academyUrl = 'https://ziadmohsen2410-zm.github.io/ZM-Academy/';

  @override
  Widget build(BuildContext context) => const AcademyWebViewPage(
    url: _academyUrl,
    title: 'ZM Academy',
  );
}
