// Flutter's latest stable channel currently flags the standard Material import as deprecated.
// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'package:firebase_core/firebase_core.dart';
import 'assistant_page.dart';
import 'image_page.dart';
import 'search_page.dart';
import 'services_page.dart';
import 'settings_page.dart';
import 'zm_theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Firebase.initializeApp();
  await loadZmMode();
  runApp(const ZmControlRoomApp());
}

/// The app root. Resolves the appearance choice against the phone's own
/// setting, paints the matching palette, and rebuilds when either changes.
class ZmControlRoomApp extends StatefulWidget {
  const ZmControlRoomApp({super.key});

  @override
  State<ZmControlRoomApp> createState() => _ZmControlRoomAppState();
}

class _ZmControlRoomAppState extends State<ZmControlRoomApp>
    with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangePlatformBrightness() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<ZmMode>(
      valueListenable: zmMode,
      builder: (context, mode, _) {
        final platform =
            WidgetsBinding.instance.platformDispatcher.platformBrightness;
        setZmPalette(zmPaletteFor(zmBrightnessFor(mode, platform)));
        return MaterialApp(
          title: 'ZM AI',
          debugShowCheckedModeBanner: false,
          theme: zmTheme(),
          builder: zmBackdrop,
          home: const HomeShell(),
        );
      },
    );
  }
}

/// Four actions and one settings entry. Nothing technical lives here.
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
        children: const [AssistantPage(), SearchPage(), ImagePage(), ServicesPage()],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _index,
        onDestinationSelected: (value) => setState(() => _index = value),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.chat_bubble_outline), label: 'اسأل'),
          NavigationDestination(icon: Icon(Icons.search), label: 'ابحث'),
          NavigationDestination(icon: Icon(Icons.image_outlined), label: 'صوّر'),
          NavigationDestination(icon: Icon(Icons.widgets_outlined), label: 'الخدمات'),
        ],
      ),
    );
  }
}
