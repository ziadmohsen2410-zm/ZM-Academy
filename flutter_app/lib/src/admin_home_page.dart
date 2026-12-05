import 'package:flutter/material.dart';
import 'auth_page.dart';

class AdminHomePage extends StatelessWidget {
  const AdminHomePage({super.key});

  static const adminUrl = 'https://ziadmohsen2410-zm.github.io/ZM-Academy/admin.html';

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Container(
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter, end: Alignment.bottomCenter,
          colors: [Color(0xFF101010), Color(0xFF211A0D), Color(0xFF101010)],
        ),
      ),
      child: SafeArea(child: Center(child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 480),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Icon(Icons.admin_panel_settings_outlined, color: Color(0xFFD9A441), size: 76),
              const SizedBox(height: 22),
              const Text('ZM ACADEMY', textAlign: TextAlign.center,
                style: TextStyle(color: Color(0xFFD9A441), fontSize: 27, letterSpacing: 2.2, fontWeight: FontWeight.w800)),
              const SizedBox(height: 8),
              const Text('تطبيق إدارة الأكاديمية', textAlign: TextAlign.center,
                style: TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.bold)),
              const SizedBox(height: 12),
              const Text('إدارة المنصة ومتابعة العمليات من تطبيق مستقل.',
                textAlign: TextAlign.center, style: TextStyle(color: Colors.white60)),
              const SizedBox(height: 30),
              FilledButton.icon(
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFFD9A441),
                  foregroundColor: Colors.black,
                  padding: const EdgeInsets.symmetric(vertical: 16),
                ),
                onPressed: () => Navigator.of(context).push(MaterialPageRoute(
                  builder: (_) => const AuthPage(role: 'admin', adminOnly: true),
                )),
                icon: const Icon(Icons.lock_open),
                label: const Text('دخول الإدارة', style: TextStyle(fontWeight: FontWeight.bold)),
              ),
            ],
          ),
        ),
      ))),
    ),
  );
}
