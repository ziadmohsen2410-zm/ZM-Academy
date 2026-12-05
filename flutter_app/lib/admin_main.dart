import 'package:flutter/material.dart';
import 'src/admin_home_page.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const ZMAdminApp());
}

class ZMAdminApp extends StatelessWidget {
  const ZMAdminApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'ZM Academy Admin',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          useMaterial3: true,
          brightness: Brightness.dark,
          scaffoldBackgroundColor: const Color(0xFF101010),
          colorScheme: ColorScheme.fromSeed(
            seedColor: const Color(0xFFD9A441),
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
          child: AdminHomePage(),
        ),
      );
}
