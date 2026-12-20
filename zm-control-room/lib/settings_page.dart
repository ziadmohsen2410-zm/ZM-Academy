// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'account_page.dart';
import 'api_client.dart';
import 'auth_panel.dart';
import 'memory_page.dart';
import 'zm_theme.dart';

/// Settings: حسابي، وعن التطبيق. The owner tools appear only for the owner, so a
/// normal person never opens a screen full of service state and grants.
class SettingsPage extends StatefulWidget {
  const SettingsPage({super.key});

  @override
  State<SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<SettingsPage> {
  final ZmApiClient _api = ZmApiClient();
  bool _owner = false;

  @override
  void initState() {
    super.initState();
    _loadOwnerState();
  }

  @override
  void dispose() {
    _api.dispose();
    super.dispose();
  }

  Future<void> _loadOwnerState() async {
    if (!_api.isConfigured) return;
    try {
      final token = await _api.readToken();
      if (token == null || token.isEmpty) return;
      final user = await _api.me();
      if (!mounted) return;
      setState(() => _owner = user['accessMode'] == 'owner_full_access');
    } catch (_) {
      // No session, or the server is out of reach: the owner tools stay hidden.
    }
  }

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
            leading: const Icon(Icons.psychology_outlined),
            title: const Text('اللي ZM AI فاكره'),
            subtitle: const Text('المعرفة اللي علّمتهاله، وتقدر تمسح منها'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const MemoryPage()),
            ),
          ),
          ListTile(
            leading: const Icon(Icons.person_outline),
            title: const Text('حسابي'),
            trailing: const Icon(Icons.chevron_left),
            onTap: () async {
              await Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const AccountScreen()),
              );
              // Signing in there can change who is here, and with it what is shown.
              await _loadOwnerState();
            },
          ),
          if (_owner)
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
  bool _signedIn = false;
  String? _verifyNotice;
  Map<String, dynamic> _profile = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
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

  Future<void> _resendVerification() async {
    setState(() => _verifyNotice = null);
    try {
      await _api.resendVerificationEmail();
      if (!mounted) return;
      setState(() => _verifyNotice = 'بعتنالك رسالة تأكيد جديدة. بص على بريدك، ولو مش لاقيها شوف السبام.');
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _verifyNotice = error.message);
    } catch (_) {
      if (mounted) setState(() => _verifyNotice = 'تعذر إرسال الرسالة. جرّب تاني.');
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
            if (_profile['emailVerified'] == false) ...[
              const SizedBox(height: 16),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: ZmColors.surface,
                  border: Border.all(color: ZmColors.hairline),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('إيميلك لسه مش متأكد. افتح الرسالة اللي بعتناها على بريدك، ولو مش لاقيها ابعت واحدة تانية.',
                        style: TextStyle(color: ZmColors.text, fontSize: ZmType.meta)),
                    const SizedBox(height: 8),
                    OutlinedButton(
                      onPressed: _resendVerification,
                      child: const Text('ابعت رسالة التأكيد تاني'),
                    ),
                    if (_verifyNotice != null) ...[
                      const SizedBox(height: 6),
                      Text(_verifyNotice!,
                          style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
                    ],
                  ],
                ),
              ),
            ],
            const SizedBox(height: 20),
            OutlinedButton(onPressed: _signOut, child: const Text('خروج')),
          ] else ...[
            ZmAuthPanel(
              onSignedIn: (user) => setState(() {
                _signedIn = true;
                _profile = user;
              }),
            ),
          ],
        ],
      ),
    );
  }
}
