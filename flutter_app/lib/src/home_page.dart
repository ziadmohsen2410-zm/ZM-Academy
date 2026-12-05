import 'package:flutter/material.dart';
import 'auth_page.dart';

class HomePage extends StatelessWidget {
  const HomePage({super.key});

  static const academyUrl = 'https://ziadmohsen2410-zm.github.io/ZM-Academy/';
  static const _gold = Color(0xFFD9A441);
  static const _ink = Color(0xFF101010);

  void _openLogin(BuildContext context, String role) {
    Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => AuthPage(role: role),
    ));
  }

  Widget _roleCard(BuildContext context, {
    required IconData icon,
    required String title,
    required String description,
    required String role,
  }) => Card(
    color: const Color(0xFF1B1B1B),
    elevation: 0,
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(20),
      side: BorderSide(color: _gold.withValues(alpha: .28)),
    ),
    child: InkWell(
      borderRadius: BorderRadius.circular(20),
      onTap: () => _openLogin(context, role),
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Row(children: [
          Container(
            width: 54, height: 54,
            decoration: BoxDecoration(
              color: _gold.withValues(alpha: .13),
              borderRadius: BorderRadius.circular(16),
            ),
            child: Icon(icon, color: _gold, size: 28),
          ),
          const SizedBox(width: 15),
          Expanded(child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.bold, color: Colors.white)),
              const SizedBox(height: 4),
              Text(description, style: const TextStyle(color: Colors.white60, fontSize: 12)),
            ],
          )),
          const Icon(Icons.arrow_back_ios_new, size: 16, color: _gold),
        ]),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Container(
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter, end: Alignment.bottomCenter,
          colors: [_ink, Color(0xFF19150D), _ink],
        ),
      ),
      child: SafeArea(child: Center(child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(22, 30, 22, 24),
          children: [
            Center(child: Container(
              width: 88, height: 88,
              decoration: BoxDecoration(
                color: _gold.withValues(alpha: .12),
                borderRadius: BorderRadius.circular(26),
                border: Border.all(color: _gold.withValues(alpha: .6)),
              ),
              child: const Icon(Icons.school_rounded, color: _gold, size: 48),
            )),
            const SizedBox(height: 18),
            const Text('ZM ACADEMY', textAlign: TextAlign.center,
              style: TextStyle(color: _gold, fontSize: 27, letterSpacing: 2.4, fontWeight: FontWeight.w800)),
            const SizedBox(height: 7),
            const Text('منصتك التعليمية المتكاملة', textAlign: TextAlign.center,
              style: TextStyle(color: Colors.white, fontSize: 19, fontWeight: FontWeight.w600)),
            const SizedBox(height: 8),
            const Text('تعلم، تابع تقدمك، وتواصل مع أكاديميتك من مكان واحد.',
              textAlign: TextAlign.center, style: TextStyle(color: Colors.white60, height: 1.6)),
            const SizedBox(height: 30),
            const Text('اختر بوابتك', textAlign: TextAlign.right,
              style: TextStyle(color: _gold, fontSize: 16, fontWeight: FontWeight.bold)),
            const SizedBox(height: 12),
            _roleCard(context, icon: Icons.school_outlined, title: 'بوابة الطالب',
              description: 'المواد والامتحانات والحضور والمشتريات', role: 'student'),
            const SizedBox(height: 10),
            _roleCard(context, icon: Icons.family_restroom, title: 'بوابة ولي الأمر',
              description: 'متابعة الأبناء والحضور والنتائج', role: 'parent'),
            const SizedBox(height: 10),
            _roleCard(context, icon: Icons.cast_for_education, title: 'بوابة المدرس',
              description: 'المواد المسندة والمحتوى التعليمي', role: 'teacher'),
            const SizedBox(height: 22),
            Container(
              padding: const EdgeInsets.all(15),
              decoration: BoxDecoration(
                color: _gold.withValues(alpha: .08),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: _gold.withValues(alpha: .2)),
              ),
              child: const Text('ZM Academy • تعليم ومتابعة في تجربة واحدة',
                textAlign: TextAlign.center, style: TextStyle(color: Colors.white70)),
            ),
          ],
        ),
      ))),
    ),
  );
}
