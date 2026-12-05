import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'api_client.dart';
import 'auth_page.dart';
import 'dashboard_page.dart';

class AdminHomePage extends StatefulWidget {
  const AdminHomePage({super.key});
  @override
  State<AdminHomePage> createState() => _AdminHomePageState();
}

class _AdminHomePageState extends State<AdminHomePage> {
  final _api = ApiClient();
  final _storage = const FlutterSecureStorage();
  String _status = 'جارٍ فحص اتصال الخادم...';

  @override
  void initState() {
    super.initState();
    _check();
    _restoreAdminSession();
  }


  Future<void> _restoreAdminSession() async {
    final token = await _storage.read(key: 'zm_admin_token');
    if (token == null || token.isEmpty) return;
    try {
      await _api.get('/api/admin/me', token: token);
      if (!mounted) return;
      Navigator.of(context).pushReplacement(MaterialPageRoute(
        builder: (_) => DashboardPage(role: 'admin', token: token),
      ));
    } catch (_) {
      await _storage.delete(key: 'zm_admin_token');
    }
  }

  Future<void> _check() async {
    try {
      final data = await _api.health();
      if (!mounted) return;
      setState(() => _status = data['success'] == true
          ? 'اتصال الخادم متاح'
          : 'الخادم متاح ويحتاج فحص قاعدة البيانات');
    } catch (_) {
      if (!mounted) return;
      setState(() => _status = 'تعذر الاتصال بالخادم حاليًا');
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
    return Scaffold(
      appBar: AppBar(title: const Text('ZM Academy | الإدارة')),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Image.asset('assets/zm-academy-icon.png', width: 116, height: 116),
              const SizedBox(height: 20),
              const Text('تطبيق إدارة ZM Academy',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 24, fontWeight: FontWeight.bold)),
              const SizedBox(height: 12),
              const Text('تطبيق مستقل مخصص للإدارة فقط',
                  style: TextStyle(color: gold, fontSize: 16)),
              const SizedBox(height: 20),
              Card(child: Padding(
                padding: const EdgeInsets.all(16),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.cloud_outlined, color: gold),
                    const SizedBox(width: 10),
                    Flexible(child: Text(_status, textAlign: TextAlign.center)),
                  ],
                ),
              )),
              const SizedBox(height: 14),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: () => Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => const AuthPage(role: 'admin', adminOnly: true),
                  )),
                  style: FilledButton.styleFrom(backgroundColor: gold, foregroundColor: Colors.black, padding: const EdgeInsets.symmetric(vertical: 15)),
                  child: const Text('دخول الإدارة'),
                ),
              ),
              const SizedBox(height: 14),
              const Text(
                'شاشات تسجيل دخول الإدارة وأدوات التحكم ستُربط هنا بالـ API الحالي بعد التحقق من مسارات الإدارة وصلاحياتها.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Colors.white60, height: 1.6),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
