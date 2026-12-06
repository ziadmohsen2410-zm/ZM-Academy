// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'api_client.dart';

const _gold = Color(0xFFD6AD58);
const _panel = Color(0xFF1B1B1B);

class AccountPage extends StatefulWidget {
  const AccountPage({super.key});
  @override
  State<AccountPage> createState() => _AccountPageState();
}

class _AccountPageState extends State<AccountPage> {
  final _api = ZmApiClient();
  final _email = TextEditingController();
  final _password = TextEditingController();
  Map<String, dynamic>? _user;
  Map<String, dynamic>? _entitlements;
  bool _loading = false;
  bool _checking = true;
  String? _message;

  @override
  void initState() {
    super.initState();
    _restoreSession();
  }

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _api.dispose();
    super.dispose();
  }

  Future<void> _restoreSession() async {
    try {
      if (_api.isConfigured && await _api.readToken() != null) await _refreshProfile();
    } on ZmApiException catch (error) {
      _message = error.message;
    } finally {
      if (mounted) setState(() => _checking = false);
    }
  }

  Future<void> _refreshProfile() async {
    final user = await _api.me();
    final entitlements = await _api.entitlements();
    if (!mounted) return;
    setState(() { _user = user; _entitlements = entitlements; _message = null; });
  }

  Future<void> _login() async {
    if (_email.text.trim().isEmpty || _password.text.isEmpty) {
      setState(() => _message = 'اكتب البريد الإلكتروني وكلمة المرور.');
      return;
    }
    setState(() { _loading = true; _message = null; });
    try {
      await _api.login(email: _email.text, password: _password.text);
      await _refreshProfile();
      _password.clear();
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _message = error.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _logout() async {
    setState(() => _loading = true);
    try {
      await _api.logout();
      if (mounted) setState(() { _user = null; _entitlements = null; _message = 'تم إنهاء الجلسة على الخادم.'; });
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _message = error.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_checking) return const Center(child: CircularProgressIndicator(color: _gold));
    final configured = _api.isConfigured;
    return ListView(padding: const EdgeInsets.all(16), children: [
      const Text('الحساب والصلاحيات', style: TextStyle(fontSize: 24, fontWeight: FontWeight.w800)),
      const SizedBox(height: 6),
      const Text('تسجيل الدخول الآمن وحالة الاستحقاقات الفعلية من الخادم.', style: TextStyle(color: Colors.white60, fontSize: 12)),
      const SizedBox(height: 16),
      if (!configured) const _InfoCard(
        icon: Icons.cloud_off_outlined, title: 'الخادم غير مُعدّ',
        body: 'لم يتم نشر Backend الخاص بـ ZM AI بعد. شاشة الدخول جاهزة برمجيًا، لكنها لن تتصل قبل ضبط عنوان HTTPS للخادم.',
      ),
      if (_user == null) ...[
        _Panel(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('تسجيل الدخول', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 17)),
          const SizedBox(height: 12),
          TextField(controller: _email, keyboardType: TextInputType.emailAddress, autocorrect: false,
            decoration: const InputDecoration(labelText: 'البريد الإلكتروني', border: OutlineInputBorder())),
          const SizedBox(height: 10),
          TextField(controller: _password, obscureText: true,
            decoration: const InputDecoration(labelText: 'كلمة المرور', border: OutlineInputBorder()),
            onSubmitted: (_) { if (!_loading) _login(); }),
          const SizedBox(height: 14),
          SizedBox(width: double.infinity, child: FilledButton(
            onPressed: _loading || !configured ? null : _login,
            child: _loading ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('دخول'),
          )),
        ])),
      ] else ...[
        _Panel(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('الحساب المتصل', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 17)),
          const SizedBox(height: 10),
          Text((_user!['displayName'] ?? 'مستخدم ZM AI').toString(), style: const TextStyle(fontSize: 18, color: _gold)),
          Text((_user!['email'] ?? '').toString(), style: const TextStyle(color: Colors.white60)),
          const SizedBox(height: 8),
          Text('وضع الوصول: ${_user!['accessMode'] ?? 'standard'}'),
          if (_user!['accessMode'] == 'owner_full_access') const _InfoCard(
            icon: Icons.workspace_premium_outlined, title: 'Super Owner',
            body: 'كل ميزات ZM AI الخاضعة لسيطرة المنصة متاحة لهذا الحساب. حدود وتكاليف وشروط مزودي الخدمات الخارجيين تظل سارية.',
          ),
          if (_entitlements != null) Text(
            'الميزات المتاحة: ${(_entitlements!['features'] is Map ? (_entitlements!['features'] as Map).length : 0)}',
            style: const TextStyle(color: Colors.white60, fontSize: 12)),
          const SizedBox(height: 14),
          OutlinedButton.icon(onPressed: _loading ? null : _logout, icon: const Icon(Icons.logout), label: const Text('تسجيل الخروج')),
        ])),
      ],
      if (_message != null) ...[
        const SizedBox(height: 12),
        _InfoCard(icon: Icons.info_outline, title: 'ملاحظة', body: _message!),
      ],
      const SizedBox(height: 12),
      const _InfoCard(
        icon: Icons.lock_outline, title: 'حماية الجلسة',
        body: 'رمز الدخول يُحفظ في Android Keystore عبر التخزين الآمن، ولا يُحفظ في SharedPreferences أو داخل ملفات التطبيق. مفاتيح مزودي الذكاء الاصطناعي لا توضع في التطبيق.',
      ),
    ]);
  }
}

class _Panel extends StatelessWidget {
  const _Panel({required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) => Card(color: _panel, child: Padding(padding: const EdgeInsets.all(16), child: child));
}

class _InfoCard extends StatelessWidget {
  const _InfoCard({required this.icon, required this.title, required this.body});
  final IconData icon;
  final String title;
  final String body;
  @override
  Widget build(BuildContext context) => Card(
    color: _panel,
    child: Padding(padding: const EdgeInsets.all(14), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(icon, color: _gold),
      const SizedBox(width: 10),
      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title, style: const TextStyle(fontWeight: FontWeight.bold)),
        const SizedBox(height: 5),
        Text(body, style: const TextStyle(color: Colors.white60, fontSize: 12)),
      ])),
    ])),
  );
}
