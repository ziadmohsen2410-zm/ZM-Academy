// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'account_page.dart';
import 'api_client.dart';
import 'zm_theme.dart';

/// Settings: حسابي، إعدادات متقدمة، عن التطبيق.
class SettingsPage extends StatelessWidget {
  const SettingsPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('الإعدادات')),
      body: ListView(
        children: [
          ValueListenableBuilder<ZmMode>(
            valueListenable: zmMode,
            builder: (context, mode, _) => Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('المظهر', style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
                  const SizedBox(height: 8),
                  SegmentedButton<ZmMode>(
                    segments: const [
                      ButtonSegment(value: ZmMode.system, label: Text('النظام')),
                      ButtonSegment(value: ZmMode.light, label: Text('فاتح')),
                      ButtonSegment(value: ZmMode.dark, label: Text('غامق')),
                    ],
                    selected: {mode},
                    showSelectedIcon: false,
                    onSelectionChanged: (next) => setZmMode(next.first),
                  ),
                ],
              ),
            ),
          ),
          ListTile(
            leading: const Icon(Icons.person_outline),
            title: const Text('حسابي'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const AccountScreen()),
            ),
          ),
          ListTile(
            leading: const Icon(Icons.tune),
            title: const Text('إعدادات متقدمة'),
            subtitle: const Text('للمالك فقط'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const AccountPage()),
            ),
          ),
          const ListTile(
            leading: Icon(Icons.info_outline),
            title: Text('عن التطبيق'),
            subtitle: Text('ZM AI 0.1.1'),
          ),
        ],
      ),
    );
  }
}

/// Simple account view: name, email, sign out. Sign-in when there is no session.
class AccountScreen extends StatefulWidget {
  const AccountScreen({super.key});

  @override
  State<AccountScreen> createState() => _AccountScreenState();
}

class _AccountScreenState extends State<AccountScreen> {
  final ZmApiClient _api = ZmApiClient();
  final TextEditingController _email = TextEditingController();
  final TextEditingController _password = TextEditingController();
  bool _busy = false;
  bool _signedIn = false;
  bool _showEmailForm = false;
  String? _notice;
  Map<String, dynamic> _profile = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _api.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_api.isConfigured) return;
    final token = await _api.readToken();
    if (token == null || token.isEmpty) return;
    try {
      final profile = await _api.me();
      if (!mounted) return;
      setState(() {
        _signedIn = true;
        _profile = profile;
      });
    } catch (_) {
      // A stale token simply leaves the sign-in options on screen.
    }
  }

  Future<void> _google() async {
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final data = await _api.loginWithGoogle();
      final user = data['user'];
      if (!mounted) return;
      setState(() {
        _busy = false;
        _signedIn = true;
        _profile = user is Map<String, dynamic> ? user : {};
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _notice = 'تعذر الدخول بجوجل. جرّب تاني.';
      });
    }
  }

  Future<void> _emailLogin() async {
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final data = await _api.login(email: _email.text, password: _password.text);
      final user = data['user'];
      if (!mounted) return;
      setState(() {
        _busy = false;
        _signedIn = true;
        _profile = user is Map<String, dynamic> ? user : {};
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _notice = 'البريد أو كلمة المرور غير صح.';
      });
    }
  }

  Future<void> _signOut() async {
    await _api.logout();
    if (!mounted) return;
    setState(() {
      _signedIn = false;
      _profile = {};
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('حسابي')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          if (!_api.isConfigured)
            Text('محتاج نت الأول.', style: TextStyle(color: ZmColors.muted)),
          if (_signedIn) ...[
            Text((_profile['displayName'] ?? 'حسابي').toString(),
                style: TextStyle(color: ZmColors.text, fontSize: ZmType.title)),
            const SizedBox(height: 4),
            Text((_profile['email'] ?? '').toString(),
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
            const SizedBox(height: 20),
            OutlinedButton(onPressed: _signOut, child: const Text('خروج')),
          ] else ...[
            FilledButton(onPressed: _busy ? null : _google, child: const Text('كمّل بجوجل')),
            const SizedBox(height: 10),
            TextButton(
              onPressed: () => setState(() => _showEmailForm = !_showEmailForm),
              child: const Text('دخول بالبريد'),
            ),
            if (_showEmailForm) ...[
              TextField(
                controller: _email,
                keyboardType: TextInputType.emailAddress,
                decoration: const InputDecoration(labelText: 'البريد'),
              ),
              TextField(
                controller: _password,
                obscureText: true,
                decoration: const InputDecoration(labelText: 'كلمة المرور'),
              ),
              const SizedBox(height: 10),
              FilledButton.tonal(
                  onPressed: _busy ? null : _emailLogin, child: const Text('دخول')),
            ],
            if (_notice != null) ...[
              const SizedBox(height: 14),
              Text(_notice!, style: TextStyle(color: ZmColors.fail, fontSize: ZmType.meta)),
            ],
          ],
        ],
      ),
    );
  }
}
