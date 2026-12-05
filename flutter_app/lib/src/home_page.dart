import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'api_client.dart';
import 'auth_page.dart';
import 'dashboard_page.dart';

class HomePage extends StatefulWidget {
  const HomePage({super.key});
  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  final _api = ApiClient();
  final _storage = const FlutterSecureStorage();
  String _status = 'جارٍ فحص اتصال الأكاديمية...';
  bool _checking = true;

  @override
  void initState() {
    super.initState();
    _check();
    _restoreSession();
  }

  String _sessionPath(String role) => switch (role) {
    'student' => '/api/student/me',
    'parent' => '/api/parent/me',
    'teacher' => '/api/admin/platform/teacher-portal/me',
    _ => '/api/admin/platform/me',
  };

  Future<void> _restoreSession() async {
    final role = await _storage.read(key: 'zm_active_role');
    if (role == null || !['student', 'parent', 'teacher'].contains(role)) return;
    final token = await _storage.read(key: 'zm_${role}_token');
    if (token == null || token.isEmpty) return;
    try {
      await _api.get(_sessionPath(role), token: token);
      if (!mounted) return;
      Navigator.of(context).pushReplacement(MaterialPageRoute(
        builder: (_) => DashboardPage(role: role, token: token),
      ));
    } catch (_) {
      // Keep credentials on transient network errors; only clear a rejected session.
      await _storage.delete(key: 'zm_${role}_token');
      await _storage.delete(key: 'zm_active_role');
    }
  }

  Future<void> _check() async {
    setState(() => _checking = true);
    try {
      final d = await _api.health();
      if (!mounted) return;
      setState(() => _status = d['success'] == true && d['database'] == 'connected'
          ? 'الخادم وقاعدة البيانات متصلان'
          : 'الخادم متاح، وحالة قاعدة البيانات تحتاج مراجعة');
    } catch (_) {
      if (!mounted) return;
      setState(() => _status = 'تعذر الاتصال حاليًا. تحقق من الإنترنت وحاول مجددًا.');
    } finally {
      if (mounted) setState(() => _checking = false);
    }
  }

  @override
  void dispose() {
    _api.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const gold = Color(0xFFD9A441);
    final roles = <({IconData icon, String title, String subtitle})>[
      (icon: Icons.school_outlined, title: 'الطالب', subtitle: 'بوابة الطالب'),
      (icon: Icons.people_alt_outlined, title: 'ولي الأمر', subtitle: 'متابعة الأبناء'),
      (icon: Icons.menu_book_outlined, title: 'المدرس', subtitle: 'بوابة المدرس'),
    ];
    return Scaffold(
      appBar: AppBar(title: const Text('ZM Academy', style: TextStyle(fontWeight: FontWeight.w800))),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Center(child: Image.asset('assets/zm-academy-icon.png', width: 104, height: 104)),
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(22),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(22),
                border: Border.all(color: gold.withValues(alpha: .45)),
                gradient: const LinearGradient(
                  begin: Alignment.topRight,
                  end: Alignment.bottomLeft,
                  colors: [Color(0xFF302515), Color(0xFF171717)],
                ),
              ),
              child: const Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('التعلّم يبدأ بخطوة', style: TextStyle(color: gold)),
                  SizedBox(height: 10),
                  Text('مرحبًا بك في ZM Academy', style: TextStyle(fontSize: 25, fontWeight: FontWeight.bold)),
                  SizedBox(height: 8),
                  Text('منصة تعليمية للطلاب والمدرسين وأولياء الأمور.'),
                ],
              ),
            ),
            const SizedBox(height: 18),
            Card(
              child: ListTile(
                leading: _checking
                    ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.cloud_done_outlined, color: gold),
                title: Text(_status),
                subtitle: const Text('فحص اتصال بالخادم الحالي'),
                trailing: IconButton(onPressed: _checking ? null : _check, icon: const Icon(Icons.refresh)),
              ),
            ),
            const SizedBox(height: 18),
            const Text('بوابات المستخدمين', style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold)),
            const SizedBox(height: 10),
            for (final role in roles)
              Card(
                child: ListTile(
                  leading: Icon(role.icon, color: gold, size: 28),
                  title: Text(role.title, style: const TextStyle(fontWeight: FontWeight.bold)),
                  subtitle: Text(role.subtitle),
                  trailing: const Icon(Icons.arrow_back_ios_new, size: 16),
                  onTap: () => Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => AuthPage(role: role.title == 'الطالب' ? 'student' : role.title == 'ولي الأمر' ? 'parent' : 'teacher'),
                  )),
                ),
              ),
            const SizedBox(height: 20),
            const Text(
              'بوابات الطالب وولي الأمر والمدرس متصلة بخادم الأكاديمية نفسه.',
              textAlign: TextAlign.center,
              style: TextStyle(color: Colors.white60, height: 1.6),
            ),
          ],
        ),
      ),
    );
  }
}
