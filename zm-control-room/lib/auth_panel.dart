// ignore_for_file: deprecated_member_use

// The one place a person signs in or creates an account.
//
// حسابي shows this when nobody is signed in, and the owner screen shows it too,
// so there is a single sign-in surface and a single create-account path. The
// owner bootstrap and the owner password recovery are not here: they belong to
// the owner tools and are reached separately.

import 'package:flutter/material.dart';

import 'api_client.dart';
import 'zm_theme.dart';

class ZmAuthPanel extends StatefulWidget {
  const ZmAuthPanel({super.key, required this.onSignedIn});

  /// Called with the signed-in user, exactly as the server describes it.
  final ValueChanged<Map<String, dynamic>> onSignedIn;

  @override
  State<ZmAuthPanel> createState() => _ZmAuthPanelState();
}

class _ZmAuthPanelState extends State<ZmAuthPanel> {
  final ZmApiClient _api = ZmApiClient();
  final TextEditingController _email = TextEditingController();
  final TextEditingController _password = TextEditingController();
  final TextEditingController _displayName = TextEditingController();
  bool _creating = false;
  bool _busy = false;
  String? _notice;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _displayName.dispose();
    _api.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_creating) {
      await _register();
    } else {
      await _login();
    }
  }

  Future<void> _login() async {
    if (_email.text.trim().isEmpty || _password.text.isEmpty) {
      setState(() => _notice = 'اكتب البريد الإلكتروني وكلمة المرور.');
      return;
    }
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      Map<String, dynamic> data;
      try {
        data = await _api.login(email: _email.text, password: _password.text);
      } on ZmApiException catch (apiError) {
        if (apiError.statusCode != 401) rethrow;
        // Accounts made on this screen sign in through the identity service, so
        // a 401 from the password endpoint is not the end of the road.
        try {
          data = await _api.loginWithFirebaseEmail(
            email: _email.text,
            password: _password.text,
          );
        } on ZmApiException {
          throw apiError;
        }
      }
      final user = data['user'];
      if (!mounted) return;
      _password.clear();
      widget.onSignedIn(user is Map<String, dynamic> ? user : <String, dynamic>{});
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _notice = error.message);
    } catch (_) {
      if (mounted) setState(() => _notice = 'تعذر إكمال تسجيل الدخول. جرّب تاني.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _register() async {
    if (_email.text.trim().isEmpty ||
        _displayName.text.trim().length < 2 ||
        _password.text.length < 8) {
      setState(() => _notice = 'اكتب الاسم والبريد، وكلمة مرور من ٨ حروف على الأقل.');
      return;
    }
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final user = await _api.registerWithEmail(
        email: _email.text,
        password: _password.text,
        displayName: _displayName.text,
      );
      if (!mounted) return;
      _password.clear();
      if (user != null) {
        widget.onSignedIn(user);
        return;
      }
      setState(() {
        _creating = false;
        _notice = 'أنشأنا حسابك وبعتنا رسالة تأكيد على بريدك. افتحها وأكد الإيميل، وبعدها سجّل الدخول.';
      });
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _notice = error.message);
    } catch (_) {
      if (mounted) setState(() => _notice = 'تعذر إنشاء الحساب. جرّب تاني.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _forgotPassword() async {
    if (_email.text.trim().isEmpty) {
      setState(() => _notice = 'اكتب بريدك الأول، وبعدها اطلب تغيير كلمة المرور.');
      return;
    }
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      await _api.sendPasswordResetEmail(email: _email.text);
      if (!mounted) return;
      setState(() => _notice =
          'بعتنا رسالة على بريدك فيها لينك تغيير كلمة المرور. لو مش لاقيها، بص في السبام.');
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _notice = error.message);
    } catch (_) {
      if (mounted) setState(() => _notice = 'تعذر إرسال الرسالة. جرّب تاني.');
    } finally {
      if (mounted) setState(() => _busy = false);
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
      widget.onSignedIn(user is Map<String, dynamic> ? user : <String, dynamic>{});
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _notice = error.message);
    } catch (_) {
      if (mounted) setState(() => _notice = 'تعذر إكمال تسجيل الدخول عبر Google. جرّب تاني.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final configured = _api.isConfigured;
    return Card(
      color: ZmColors.surface,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SegmentedButton<bool>(
              segments: const [
                ButtonSegment<bool>(value: false, label: Text('دخول')),
                ButtonSegment<bool>(value: true, label: Text('إنشاء حساب')),
              ],
              selected: {_creating},
              onSelectionChanged: _busy
                  ? null
                  : (selection) => setState(() {
                        _creating = selection.first;
                        _notice = null;
                      }),
            ),
            const SizedBox(height: 14),
            if (_creating) ...[
              TextField(
                controller: _displayName,
                textInputAction: TextInputAction.next,
                decoration: const InputDecoration(
                  labelText: 'الاسم اللي هيظهر',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 10),
            ],
            TextField(
              controller: _email,
              keyboardType: TextInputType.emailAddress,
              autocorrect: false,
              decoration: const InputDecoration(
                labelText: 'البريد الإلكتروني',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _password,
              obscureText: true,
              decoration: InputDecoration(
                labelText: 'كلمة المرور',
                helperText: _creating ? '٨ حروف على الأقل' : null,
                border: const OutlineInputBorder(),
              ),
              onSubmitted: (_) {
                if (!_busy) _submit();
              },
            ),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: _busy || !configured ? null : _submit,
                child: _busy
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(_creating ? 'إنشاء الحساب' : 'دخول'),
              ),
            ),
            if (_creating) ...[
              const SizedBox(height: 8),
              Text(
                'هنبعتلك رسالة على بريدك تأكد منها الحساب، وبعدها تسجّل الدخول.',
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta),
              ),
            ] else ...[
              const SizedBox(height: 10),
              Divider(color: ZmColors.hairline),
              const SizedBox(height: 4),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  onPressed: _busy || !configured ? null : _google,
                  icon: const Icon(Icons.g_mobiledata_rounded),
                  label: const Text('المتابعة باستخدام Google'),
                ),
              ),
              const SizedBox(height: 4),
              SizedBox(
                width: double.infinity,
                child: TextButton(
                  onPressed: _busy || !configured ? null : _forgotPassword,
                  child: const Text('نسيت كلمة المرور'),
                ),
              ),
            ],
            if (_notice != null) ...[
              const SizedBox(height: 12),
              Text(
                _notice!,
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
