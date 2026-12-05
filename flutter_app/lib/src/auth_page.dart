import 'dart:math';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'api_client.dart';
import 'dashboard_page.dart';

class AuthPage extends StatefulWidget {
  const AuthPage({super.key, required this.role, this.adminOnly = false});
  final String role;
  final bool adminOnly;

  @override
  State<AuthPage> createState() => _AuthPageState();
}

class _AuthPageState extends State<AuthPage> {
  final _formKey = GlobalKey<FormState>();
  final _username = TextEditingController();
  final _password = TextEditingController();
  final _storage = const FlutterSecureStorage();
  final _api = ApiClient();
  bool _busy = false;
  bool _hidePassword = true;
  String? _error;

  String get _roleKey => widget.adminOnly ? 'admin' : widget.role;
  String get _endpoint {
    switch (_roleKey) {
      case 'student': return '/api/students/login';
      case 'parent': return '/api/parent/login';
      case 'teacher':
      case 'admin': return '/api/admin/login';
      default: return '';
    }
  }

  Future<String> _deviceToken() async {
    const key = 'zm_native_device_identity';
    final old = await _storage.read(key: key);
    if (old != null && old.length >= 32) return old;
    final random = Random.secure();
    final value = List.generate(64, (_) => random.nextInt(16).toRadixString(16)).join();
    await _storage.write(key: key, value: value);
    return value;
  }

  Future<void> _signIn() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() { _busy = true; _error = null; });
    try {
      final payload = <String, dynamic>{
        'username': _username.text.trim(),
        'password': _password.text,
      };
      if (_roleKey != 'admin') {
        payload['deviceToken'] = await _deviceToken();
        payload['deviceName'] = 'ZM Academy Android';
      }
      final result = await _api.post(_endpoint, payload);
      final token = result['token'];
      if (token is! String || token.isEmpty) {
        throw Exception('الخادم لم يُرجع رمز جلسة صالحًا.');
      }
      await _storage.write(key: 'zm_${_roleKey}_token', value: token);
      await _storage.write(key: 'zm_active_role', value: _roleKey);
      if (!mounted) return;
      Navigator.of(context).pushReplacement(MaterialPageRoute(
        builder: (_) => DashboardPage(role: _roleKey, token: token),
      ));
    } catch (error) {
      if (mounted) setState(() => _error = error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void dispose() {
    _username.dispose();
    _password.dispose();
    _api.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const gold = Color(0xFFD9A441);
    final title = switch (_roleKey) {
      'student' => 'دخول الطالب',
      'parent' => 'دخول ولي الأمر',
      'teacher' => 'دخول المدرس',
      _ => 'دخول الإدارة',
    };
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 460),
              child: Form(
                key: _formKey,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Icon(Icons.school_outlined, color: gold, size: 62),
                    const SizedBox(height: 18),
                    Text(title, textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 25, fontWeight: FontWeight.bold)),
                    const SizedBox(height: 24),
                    TextFormField(
                      controller: _username,
                      textInputAction: TextInputAction.next,
                      decoration: const InputDecoration(labelText: 'اسم المستخدم', border: OutlineInputBorder()),
                      validator: (v) => (v == null || v.trim().isEmpty) ? 'اكتب اسم المستخدم' : null,
                    ),
                    const SizedBox(height: 14),
                    TextFormField(
                      controller: _password,
                      obscureText: _hidePassword,
                      onFieldSubmitted: (_) => _signIn(),
                      decoration: InputDecoration(
                        labelText: 'كلمة المرور',
                        border: const OutlineInputBorder(),
                        suffixIcon: IconButton(
                          onPressed: () => setState(() => _hidePassword = !_hidePassword),
                          icon: Icon(_hidePassword ? Icons.visibility : Icons.visibility_off),
                        ),
                      ),
                      validator: (v) => (v == null || v.isEmpty) ? 'اكتب كلمة المرور' : null),
                    ),
                    if (_error != null) ...[
                      const SizedBox(height: 14),
                      Text(_error!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.redAccent)),
                    ],
                    const SizedBox(height: 22),
                    FilledButton(
                      onPressed: _busy ? null : _signIn,
                      style: FilledButton.styleFrom(backgroundColor: gold, foregroundColor: Colors.black, padding: const EdgeInsets.symmetric(vertical: 15)),
                      child: _busy
                        ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Text('تسجيل الدخول', style: TextStyle(fontWeight: FontWeight.bold)),
                    ),
                    const SizedBox(height: 14),
                    const Text('يتم التحقق من الحساب والجهاز من خادم الأكاديمية مباشرة.',
                      textAlign: TextAlign.center, style: TextStyle(color: Colors.white60)),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
