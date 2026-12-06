import 'package:flutter/material.dart';
import 'academy_webview_page.dart';

class ZMAcademyApp extends StatelessWidget {
  const ZMAcademyApp({super.key});

  static const _gold = Color(0xFFD9A441);
  static const _platformUrl = 'https://ziadmohsen2410-zm.github.io/ZM-Academy/';

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'ZM Academy',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          useMaterial3: true,
          brightness: Brightness.dark,
          scaffoldBackgroundColor: const Color(0xFF101010),
          colorScheme: ColorScheme.fromSeed(
            seedColor: _gold,
            brightness: Brightness.dark,
          ),
          appBarTheme: const AppBarTheme(
            backgroundColor: Color(0xFF101010),
            foregroundColor: Colors.white,
            centerTitle: true,
          ),
        ),
        home: const Directionality(
          textDirection: TextDirection.rtl,
          child: AcademyWebViewPage(
            url: _platformUrl,
            title: 'ZM Academy',
          ),
        ),
      );
}
