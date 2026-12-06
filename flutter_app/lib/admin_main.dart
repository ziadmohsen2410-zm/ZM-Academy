import 'package:flutter/material.dart';
import 'src/academy_webview_page.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const ZMAdminApp());
}

class ZMAdminApp extends StatelessWidget {
  const ZMAdminApp({super.key});

  static const _gold = Color(0xFFD9A441);
  static const _adminUrl =
      'https://ziadmohsen2410-zm.github.io/ZM-Academy/admin.html';

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'ZM Academy Admin',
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
            url: _adminUrl,
            title: 'إدارة ZM Academy',
          ),
        ),
      );
}
