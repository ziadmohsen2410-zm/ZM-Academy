import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'api_client.dart';
import 'data_module_page.dart';

class DashboardPage extends StatefulWidget {
  const DashboardPage({super.key, required this.role, required this.token});
  final String role;
  final String token;

  @override
  State<DashboardPage> createState() => _DashboardPageState();
}

class _DashboardPageState extends State<DashboardPage> {
  final _api = ApiClient();
  final _storage = const FlutterSecureStorage();
  bool _loading = true;
  String _message = 'جارٍ تحميل بيانات الحساب...';
  Map<String, dynamic> _data = {};

  String get _profilePath => switch (widget.role) {
    'student' => '/api/student/me',
    'parent' => '/api/parent/me',
    _ => '/api/admin/me',
  };

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _message = 'جارٍ تحميل بيانات الحساب...'; });
    try {
      final result = await _api.get(_profilePath, token: widget.token);
      if (!mounted) return;
      setState(() { _data = result; _message = 'تم الاتصال بالحساب بنجاح'; });
    } catch (e) {
      if (!mounted) return;
      setState(() => _message = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String get _roleName => switch (widget.role) {
    'student' => 'الطالب',
    'parent' => 'ولي الأمر',
    'teacher' => 'المدرس',
    _ => 'الإدارة',
  };

  @override
  void dispose() {
    _api.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const gold = Color(0xFFD9A441);
    final user = _data['student'] ?? _data['parent'] ?? _data['admin'] ?? _data['user'];
    final displayName = user is Map ? (user['name'] ?? user['username'] ?? '') : '';
    return Scaffold(
      appBar: AppBar(
        title: Text('بوابة $_roleName'),
        actions: [
          IconButton(onPressed: _loading ? null : _load, icon: const Icon(Icons.refresh)),
          IconButton(onPressed: _logout, tooltip: 'تسجيل الخروج', icon: const Icon(Icons.logout)),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Icon(Icons.verified_user_outlined, color: gold, size: 34),
                  const SizedBox(height: 12),
                  Text(displayName.toString().isEmpty ? 'تم تسجيل الدخول' : 'مرحبًا، $displayName',
                    style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
                  const SizedBox(height: 8),
                  Text(_message),
                  if (_loading) const Padding(
                    padding: EdgeInsets.only(top: 12),
                    child: LinearProgressIndicator(),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),
          if (widget.role == 'student') ...[
            _item(Icons.notifications_none, 'الإشعارات', 'عرض إشعارات الأكاديمية', path: '/api/student/platform/notifications', listKey: 'notifications'),
            _item(Icons.quiz_outlined, 'الامتحانات', 'عرض الامتحانات المتاحة', path: '/api/student/platform/exams', listKey: 'exams'),
            _item(Icons.menu_book_outlined, 'المحتوى التعليمي', 'المواد والمذكرات'),
          ] else if (widget.role == 'parent') ...[
            _item(Icons.child_care, 'الأبناء', 'متابعة الأبناء المرتبطين بالحساب', path: '/api/parent/children', listKey: 'children'),
            _item(Icons.notifications_none, 'الإشعارات', 'إشعارات ولي الأمر', path: '/api/parent/notifications', listKey: 'notifications'),
          ] else if (widget.role == 'teacher') ...[
            _item(Icons.class_outlined, 'المواد والفصول', 'مساحة المدرس'),
            _item(Icons.upload_file, 'المحتوى التعليمي', 'إدارة المحتوى المرسل للمراجعة'),
          ] else ...[
            _item(Icons.dashboard_outlined, 'لوحة التحكم', 'إدارة الأكاديمية'),
            _item(Icons.people_outline, 'الحسابات', 'الطلاب والمدرسون وأولياء الأمور'),
            _item(Icons.notifications_none, 'الإشعارات', 'إدارة الإشعارات'),
          ],
          const SizedBox(height: 20),
          const Text(
            'تم ربط تسجيل الدخول والتحقق من الجلسة. يجري استكمال وحدات كل بوابة وربطها تدريجيًا بمسارات الخادم الحالية.',
            textAlign: TextAlign.center,
            style: TextStyle(color: Colors.white60, height: 1.6),
          ),
        ],
      ),
    );
  }

  Future<void> _logout() async {
    final endpoint = widget.role == 'student' ? '/api/student/logout' :
        widget.role == 'parent' ? '/api/parent/logout' : '/api/admin/logout';
    try { await _api.post(endpoint, const {}); } catch (_) {}
    await _storage.delete(key: 'zm_${widget.role}_token');
    await _storage.delete(key: 'zm_active_role');
    if (!mounted) return;
    Navigator.of(context).popUntil((route) => route.isFirst);
  }

  Widget _item(IconData icon, String title, String subtitle,
      {String? path, String? listKey}) => Card(
    child: ListTile(
      leading: Icon(icon, color: const Color(0xFFD9A441)),
      title: Text(title),
      subtitle: Text(subtitle),
      trailing: const Icon(Icons.arrow_back_ios_new, size: 16),
      onTap: path == null ? null : () => Navigator.of(context).push(
        MaterialPageRoute(builder: (_) => DataModulePage(
          title: title, path: path, listKey: listKey!, token: widget.token,
        )),
      ),
    ),
  );
}
