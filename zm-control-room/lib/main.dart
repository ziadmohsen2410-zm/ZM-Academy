// Flutter's latest stable channel currently flags the standard Material import as deprecated.
// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'package:firebase_core/firebase_core.dart';
import 'assistant_page.dart';
import 'image_page.dart';
import 'search_page.dart';
import 'settings_page.dart';
import 'zm_theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Firebase.initializeApp();
  runApp(const ZmControlRoomApp());
}

class ZmControlRoomApp extends StatelessWidget {
  const ZmControlRoomApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'ZM AI',
      debugShowCheckedModeBanner: false,
      theme: zmTheme(),
      builder: zmBackdrop,
      home: const HomeShell(),
    );
  }
}

/// Three actions and one settings entry. Nothing technical lives here.
class HomeShell extends StatefulWidget {
  const HomeShell({super.key});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _index = 0;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('ZM AI'),
        actions: [
          IconButton(
            tooltip: 'الإعدادات',
            icon: const Icon(Icons.settings_outlined),
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const SettingsPage()),
            ),
          ),
        ],
      ),
      body: IndexedStack(
        index: _index,
        children: const [AssistantPage(), SearchPage(), ImagePage()],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _index,
        onDestinationSelected: (value) => setState(() => _index = value),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.chat_bubble_outline), label: 'اسأل'),
          NavigationDestination(icon: Icon(Icons.search), label: 'ابحث'),
          NavigationDestination(icon: Icon(Icons.image_outlined), label: 'صوّر'),
        ],
      ),
    );
  }
}
