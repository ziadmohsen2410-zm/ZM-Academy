import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'api_client.dart';
import 'data_module_page.dart';
import 'student_exams_page.dart';
import 'parent_children_page.dart';
import 'teacher_content_page.dart';
import 'admin_review_page.dart';

class DashboardPage extends StatefulWidget {
  const DashboardPage({super.key, required this.role, required this.token});
  final String role, token;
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
    'teacher' => '/api/admin/platform/teacher-portal/me',
    _ => '/api/admin/platform/me',
  };

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final d = await _api.get(_profilePath, token: widget.token);
      if (mounted) setState(() { _data = d; _message = 'تم التحقق من الجلسة وتحميل بيانات الحساب'; });
    } catch (e) {
      if (mounted) setState(() => _message = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String get _roleName => switch (widget.role) {
    'student' => 'الطالب', 'parent' => 'ولي الأمر', 'teacher' => 'المدرس', _ => 'الإدارة',
  };

  String get _displayName {
    final u = _data['student'] ?? _data['parent'] ?? _data['teacher'] ?? _data['admin'] ?? _data['user'];
    if (u is Map) return (u['name'] ?? u['display_name'] ?? u['username'] ?? '').toString();
    return '';
  }

  @override
  void dispose() { _api.close(); super.dispose(); }

  Future<void> _logout() async {
    final path = widget.role == 'student' ? '/api/student/logout'
      : widget.role == 'parent' ? '/api/parent/logout' : '/api/admin/logout';
    try { await _api.post(path, {}, token: widget.token); } catch (_) {}
    await _storage.delete(key: 'zm_${widget.role}_token');
    await _storage.delete(key: 'zm_active_role');
    if (mounted) Navigator.of(context).popUntil((r) => r.isFirst);
  }

  Widget _item(IconData icon, String title, String subtitle, String path, String key) => Card(
    child: ListTile(
      leading: Icon(icon, color: const Color(0xFFD9A441)),
      title: Text(title), subtitle: Text(subtitle),
      trailing: const Icon(Icons.arrow_back_ios_new, size: 16),
      onTap: () => Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => DataModulePage(title: title, path: path, listKey: key, token: widget.token),
      )),
    ),
  );

  Widget _specialItem(IconData icon, String title, String subtitle, Widget page) => Card(
    child: ListTile(
      leading: Icon(icon, color: const Color(0xFFD9A441)),
      title: Text(title), subtitle: Text(subtitle),
      trailing: const Icon(Icons.arrow_back_ios_new, size: 16),
      onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => page)),
    ),
  );

  List<Widget> _studentModules() => [
    _item(Icons.notifications_none, 'الإشعارات', 'إشعارات الأكاديمية',
      '/api/student/platform/notifications', 'notifications'),
    _specialItem(Icons.quiz_outlined, 'الامتحانات', 'بدء الاختبارات وحفظ الإجابات وتسليمها',
      StudentExamsPage(token: widget.token)),
    _item(Icons.menu_book_outlined, 'المحتوى التعليمي', 'المذكرات والمواد المرتبطة بصفك',
      '/api/materials', 'materials'),
    _item(Icons.receipt_long_outlined, 'طلباتي ومشترياتي', 'طلبات المحتوى والمدفوعات',
      '/api/student/purchases', 'purchases'),
    _item(Icons.event_available_outlined, 'الحضور', 'سجل الحضور والغياب',
      '/api/student/attendance', 'attendance'),
  ];

  List<Widget> _parentModules() => [
    _specialItem(Icons.child_care, 'الأبناء', 'الحضور والاختبارات والمشتريات',
      ParentChildrenPage(token: widget.token)),
    _item(Icons.notifications_none, 'الإشعارات', 'إشعارات ولي الأمر',
      '/api/parent/notifications', 'notifications'),
  ];

  List<Widget> _teacherModules() => [
    _item(Icons.class_outlined, 'المواد والفصول', 'المواد والصفوف المسندة إليك',
      '/api/admin/platform/teacher-portal/subjects', 'subjects'),
    _specialItem(Icons.upload_file, 'المحتوى التعليمي', 'إرسال محتوى ومتابعة موافقة الإدارة',
      TeacherContentPage(token: widget.token)),
    _item(Icons.people_outline, 'طلاب فصولي', 'قائمة الطلاب ضمن إسناداتك',
      '/api/admin/platform/teacher-portal/roster', 'students'),
    _item(Icons.event_available_outlined, 'الحضور', 'متابعة سجلات الحضور',
      '/api/admin/platform/teacher-portal/attendance', 'sessions'),
  ];

  List<Widget> _adminModules() => [
    _item(Icons.dashboard_outlined, 'لوحة المؤشرات', 'ملخص مؤشرات الأكاديمية',
      '/api/admin/platform/dashboard', 'stats'),
    _item(Icons.people_outline, 'إدارة الطلاب', 'حسابات الطلاب وبياناتهم',
      '/api/admin/platform/students', 'students'),
    _item(Icons.cast_for_education, 'إدارة المدرسين', 'ملفات المدرسين والمواد',
      '/api/admin/platform/teachers', 'teachers'),
    _item(Icons.family_restroom, 'أولياء الأمور', 'حسابات أولياء الأمور',
      '/api/admin/platform/parents', 'parents'),
    _specialItem(Icons.fact_check_outlined, 'مراجعة الطلبات', 'طلبات المدرسين ومحتواهم',
      AdminReviewPage(token: widget.token)),
    _item(Icons.campaign_outlined, 'الإعلانات', 'الإعلانات ومواقع عرضها وحالتها',
      '/api/admin/platform/ads', 'ads'),
    _item(Icons.notifications_active_outlined, 'إدارة الإشعارات', 'عرض إشعارات الأكاديمية',
      '/api/admin/platform/notifications', 'notifications'),
    _item(Icons.quiz_outlined, 'إدارة الامتحانات', 'الاختبارات والأسئلة والمحاولات',
      '/api/admin/platform/exams', 'exams'),
    _item(Icons.folder_open_outlined, 'مكتبة الملفات', 'الملفات والوسائط المخزنة',
      '/api/admin/platform/media?prefix=media', 'items'),
    _item(Icons.security_outlined, 'مركز الأمن', 'حالة الجلسات والنشاط الأمني',
      '/api/admin/platform/security/overview', 'stats'),
    _item(Icons.history, 'سجل العمليات', 'مراجعة الإجراءات المسجلة',
      '/api/admin/platform/audit?limit=100', 'logs'),
    _item(Icons.admin_panel_settings_outlined, 'الأدوار والصلاحيات', 'حسابات الإدارة والصلاحيات',
      '/api/admin/platform/roles', 'admins'),
    _item(Icons.backup_outlined, 'تصدير البيانات', 'تصدير بيانات قاعدة الأكاديمية',
      '/api/admin/platform/backup/export', 'backup'),
  ];

  @override
  Widget build(BuildContext context) {
    const gold = Color(0xFFD9A441);
    final modules = switch (widget.role) {
      'student' => _studentModules(),
      'parent' => _parentModules(),
      'teacher' => _teacherModules(),
      _ => _adminModules(),
    };
    return Scaffold(
      appBar: AppBar(title: Text('بوابة ${_roleName}'), actions: [
        IconButton(onPressed: _loading ? null : _load, icon: const Icon(Icons.refresh)),
        IconButton(onPressed: _logout, icon: const Icon(Icons.logout)),
      ]),
      body: ListView(padding: const EdgeInsets.all(20), children: [
        Card(child: Padding(padding: const EdgeInsets.all(18), child: Column(
          crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Icon(Icons.verified_user_outlined, color: gold, size: 32),
            const SizedBox(height: 10),
            Text(_displayName.isEmpty ? 'تم تسجيل الدخول' : 'مرحبًا، ' + _displayName,
              style: const TextStyle(fontSize: 21, fontWeight: FontWeight.bold)),
            Text(_message),
            if (_loading) const LinearProgressIndicator(),
          ],
        ))),
        const SizedBox(height: 8),
        Text(widget.role == 'admin' ? 'إدارة الأكاديمية' : 'الخدمات المتاحة',
          style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: gold)),
        const SizedBox(height: 8),
        ...modules,
        const SizedBox(height: 18),
        const Text('البيانات والعمليات متصلة بخادم الأكاديمية الحالي، وتظل الصلاحيات والتحققات الحساسة مفروضة من الخادم.',
          textAlign: TextAlign.center, style: TextStyle(color: Colors.white60)),
      ]),
    );
  }
}
