// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'api_client.dart';
import 'zm_theme.dart';

class AccountPage extends StatefulWidget {
  const AccountPage({super.key});
  @override
  State<AccountPage> createState() => _AccountPageState();
}

class _AccountPageState extends State<AccountPage> {
  final _api = ZmApiClient();
  final _email = TextEditingController();
  final _signupDisplayName = TextEditingController();
  final _password = TextEditingController();
  final _ownerBootstrapPassword = TextEditingController();
  final _ownerDisplayName = TextEditingController();
  final _bootstrapSecret = TextEditingController();
  final _ownerRecoveryPassword = TextEditingController();
  final _ownerRecoverySecret = TextEditingController();
  final _recipientId = TextEditingController();
  final _userQuery = TextEditingController();
  final _grantExpiry = TextEditingController();
  List<Map<String, dynamic>> _userMatches = [];
  final _featureId = TextEditingController();
  final _grantReason = TextEditingController();
  Map<String, dynamic>? _user;
  Map<String, dynamic>? _entitlements;
  Map<String, dynamic>? _ownerAccess;
  List<Map<String, dynamic>> _grants = [];
  List<Map<String, dynamic>> _sessions = [];
  bool _grantAllFeatures = true;
  String _grantKind = 'features';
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
    _signupDisplayName.dispose();
    _password.dispose();
    _ownerBootstrapPassword.dispose();
    _ownerDisplayName.dispose();
    _bootstrapSecret.dispose();
    _ownerRecoveryPassword.dispose();
    _ownerRecoverySecret.dispose();
    _recipientId.dispose();
    _userQuery.dispose();
    _grantExpiry.dispose();
    _featureId.dispose();
    _grantReason.dispose();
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
    final sessions = await _api.sessions();
    Map<String, dynamic>? ownerAccess;
    if (user['accessMode'] == 'owner_full_access') ownerAccess = await _api.ownerAccess();
    if (!mounted) return;
    setState(() { _user = user; _entitlements = entitlements; _ownerAccess = ownerAccess; _sessions = sessions; _message = null; });
  }

  Future<void> _bootstrapOwner() async {
    if (_email.text.trim().isEmpty ||
        _ownerDisplayName.text.trim().length < 2 ||
        _ownerBootstrapPassword.text.length < 12 ||
        _bootstrapSecret.text.length < 32) {
      setState(() => _message =
          'أدخل البريد والاسم، وكلمة مرور 12 حرفًا على الأقل، ومفتاح تهيئة لا يقل عن 32 حرفًا.');
      return;
    }
    setState(() { _loading = true; _message = null; });
    try {
      await _api.bootstrapOwner(
        email: _email.text,
        displayName: _ownerDisplayName.text,
        password: _ownerBootstrapPassword.text,
        bootstrapSecret: _bootstrapSecret.text,
      );
      _ownerBootstrapPassword.clear();
      _bootstrapSecret.clear();
      await _refreshProfile();
      if (mounted) {
        setState(() => _message =
            'تم إنشاء حساب المالك الأول وتسجيل الدخول. احتفظ ببيانات الحساب بأمان.');
      }
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      _bootstrapSecret.clear();
      if (mounted) {
        setState(() => _loading = false);
      }
    }
  }

  Future<void> _recoverOwnerPassword() async {
    if (_email.text.trim().isEmpty ||
        _ownerRecoveryPassword.text.length < 12 ||
        _ownerRecoverySecret.text.length < 32) {
      setState(() => _message =
          'أدخل بريد المالك، وكلمة مرور جديدة من 12 حرفًا على الأقل، ومفتاح الاستعادة السري.');
      return;
    }
    setState(() { _loading = true; _message = null; });
    try {
      await _api.recoverOwnerPassword(
        email: _email.text,
        newPassword: _ownerRecoveryPassword.text,
        recoverySecret: _ownerRecoverySecret.text,
      );
      _ownerRecoveryPassword.clear();
      _ownerRecoverySecret.clear();
      _password.clear();
      if (mounted) {
        setState(() => _message =
            'تم تحديث كلمة مرور المالك وإلغاء الجلسات القديمة. سجّل الدخول بكلمة المرور الجديدة.');
      }
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      _ownerRecoverySecret.clear();
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _login() async {
    if (_email.text.trim().isEmpty || _password.text.isEmpty) {
      setState(() => _message = 'اكتب البريد الإلكتروني وكلمة المرور.');
      return;
    }
    setState(() { _loading = true; _message = null; });
    try {
      try {
        await _api.login(email: _email.text, password: _password.text);
      } on ZmApiException catch (apiError) {
        if (apiError.statusCode != 401) rethrow;
        // Firebase fallback is for Firebase-created accounts only. [build-staging-apk] If Firebase
        // rejects the operation (for example operation-not-allowed), preserve
        // the original ZM AI API response instead of masking it with a
        // misleading Firebase provider error for owner credentials.
        try {
          await _api.loginWithFirebaseEmail(
            email: _email.text,
            password: _password.text,
          );
        } on ZmApiException {
          throw apiError;
        }
      }
      await _refreshProfile();
      _password.clear();
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } catch (error) {
      if (mounted) {
        setState(() => _message =
            'تعذر إكمال تسجيل الدخول بالبريد الإلكتروني. نوع الخطأ: ${error.runtimeType}.');
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }



  Future<void> _registerWithEmail() async {
    if (_email.text.trim().isEmpty ||
        _signupDisplayName.text.trim().length < 2 ||
        _password.text.length < 8) {
      setState(() => _message = 'أدخل البريد والاسم وكلمة مرور من 8 أحرف على الأقل.');
      return;
    }
    setState(() { _loading = true; _message = null; });
    try {
      await _api.registerWithEmail(
        email: _email.text,
        password: _password.text,
        displayName: _signupDisplayName.text,
      );
      _password.clear();
      if (mounted) {
        setState(() => _message = 'تم إنشاء الحساب. افتح رسالة Firebase وأكد بريدك الإلكتروني، ثم ارجع وسجّل الدخول.');
      }
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _message = error.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _loginWithGoogle() async {
    setState(() { _loading = true; _message = null; });
    try {
      await _api.loginWithGoogle();
      await _refreshProfile();
      if (mounted) setState(() => _message = 'تم تسجيل الدخول عبر Google.');
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _message = error.message);
    } catch (error) {
      if (mounted) {
        setState(() => _message =
            'تعذر إكمال تسجيل الدخول عبر Google. نوع الخطأ: ${error.runtimeType}. راجع إعدادات Google في Firebase أو ربط الحساب.');
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _linkGoogleAccount() async {
    setState(() { _loading = true; _message = null; });
    try {
      await _api.linkGoogleAccount();
      if (mounted) {
        setState(() => _message =
            'تم ربط Google بالحساب الحالي. يمكنك استخدام Google في تسجيل الدخول بعد ذلك.');
      }
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _message = error.message);
    } catch (error) {
      if (mounted) {
        setState(() => _message =
            'تعذر ربط Google. نوع الخطأ: ${error.runtimeType}.');
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _searchUsers() async {
    final query = _userQuery.text.trim();
    if (query.length < 2) {
      setState(() => _message = 'اكتب حرفين على الأقل للبحث.');
      return;
    }
    setState(() { _loading = true; _message = null; });
    try {
      final users = await _api.searchUsers(query);
      if (mounted) setState(() => _userMatches = users);
      if (mounted && users.isEmpty) setState(() => _message = 'لم يتم العثور على مستخدم نشط مطابق.');
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _loadGrants() async {
    setState(() { _loading = true; _message = null; });
    try {
      final grants = await _api.listUserGrants(_recipientId.text.trim());
      if (mounted) setState(() => _grants = grants);
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _pickGrantExpiry() async {
    final now = DateTime.now();
    final initial = DateTime.tryParse(_grantExpiry.text.trim())?.toLocal() ??
        now.add(const Duration(days: 30));
    final date = await showDatePicker(
      context: context,
      initialDate: initial.isBefore(now) ? now : initial,
      firstDate: DateTime(now.year, now.month, now.day),
      lastDate: DateTime(now.year + 10),
      helpText: 'اختر تاريخ انتهاء المنحة',
      cancelText: 'إلغاء',
      confirmText: 'التالي',
    );
    if (!mounted || date == null) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(initial),
      helpText: 'اختر وقت الانتهاء',
      cancelText: 'إلغاء',
      confirmText: 'تم',
    );
    if (!mounted || time == null) return;
    final localExpiry = DateTime(
      date.year, date.month, date.day, time.hour, time.minute,
    );
    setState(() {
      _grantExpiry.text = localExpiry.toUtc().toIso8601String();
    });
  }

  Future<void> _createGrant() async {
    final reason = _grantReason.text.trim();
    if (reason.length < 3) {
      setState(() => _message = 'اكتب سببًا واضحًا للمنحة (3 أحرف على الأقل).');
      return;
    }
    final scopeIds = _featureId.text
        .split(RegExp(r'[,\n\r]+'))
        .map((value) => value.trim())
        .where((value) => value.isNotEmpty)
        .toSet()
        .toList();
    if (!_grantAllFeatures && scopeIds.isEmpty) {
      setState(() => _message = 'اكتب معرّفًا واحدًا على الأقل من الكتالوج.');
      return;
    }
    DateTime? expiry;
    if (_grantExpiry.text.trim().isNotEmpty) {
      expiry = DateTime.tryParse(_grantExpiry.text.trim());
      if (expiry == null || !expiry.isAfter(DateTime.now())) {
        setState(() => _message = 'تاريخ الانتهاء غير صحيح أو يجب أن يكون في المستقبل. استخدم صيغة ISO مثل 2027-01-31T23:59:00Z.');
        return;
      }
    }
    setState(() { _loading = true; _message = null; });
    try {
      final scope = _grantAllFeatures
          ? <String, dynamic>{'allFeatures': true}
          : <String, dynamic>{_grantKind: scopeIds};
      await _api.createGrant(
        userId: _recipientId.text.trim(),
        scope: scope,
        reason: reason,
        expiresAt: expiry?.toUtc().toIso8601String(),
      );
      _grantReason.clear();
      _grantExpiry.clear();
      await _loadGrants();
      if (mounted) setState(() => _message = 'تم إنشاء المنحة المجانية.');
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _revokeGrant(String grantId) async {
    setState(() { _loading = true; _message = null; });
    try {
      await _api.revokeGrant(grantId);
      await _loadGrants();
      if (mounted) setState(() => _message = 'تم إلغاء المنحة.');
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }


  String _sessionDate(dynamic value) {
    final parsed = DateTime.tryParse(value?.toString() ?? '');
    if (parsed == null) return 'تاريخ غير متاح';
    final local = parsed.toLocal();
    return '${local.year}-${local.month.toString().padLeft(2, '0')}-${local.day.toString().padLeft(2, '0')} · ${local.hour.toString().padLeft(2, '0')}:${local.minute.toString().padLeft(2, '0')}';
  }

  Future<void> _loadSessions() async {
    setState(() { _loading = true; _message = null; });
    try {
      final sessions = await _api.sessions();
      if (mounted) setState(() => _sessions = sessions);
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _revokeSession(String sessionId) async {
    setState(() { _loading = true; _message = null; });
    try {
      await _api.revokeSession(sessionId);
      await _loadSessions();
      if (mounted) setState(() => _message = 'تم إنهاء الجلسة المحددة.');
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _revokeOtherSessions() async {
    setState(() { _loading = true; _message = null; });
    try {
      final count = await _api.revokeOtherSessions();
      await _loadSessions();
      if (mounted) setState(() => _message = 'تم إنهاء $count جلسة أخرى.');
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _logout() async {
    setState(() => _loading = true);
    try {
      await _api.logout();
      if (mounted) setState(() { _user = null; _entitlements = null; _sessions = []; _message = 'تم إنهاء الجلسة على الخادم.'; });
    } on ZmApiException catch (error) {
      if (mounted) {
        setState(() => _message = error.message);
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_checking) return const Center(child: CircularProgressIndicator(color: ZmColors.brand));
    final configured = _api.isConfigured;
    return ListView(padding: const EdgeInsets.all(16), children: [
      const Text('إعدادات متقدمة', style: TextStyle(fontSize: ZmType.display, fontWeight: FontWeight.w800)),
      const SizedBox(height: 6),
      const Text('حالة الخدمة، المزامنة، الجلسات، وإدارة المستخدمين والمنح. للمالك فقط.', style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
      const SizedBox(height: 16),
      if (!configured) const _InfoCard(
        icon: Icons.cloud_off_outlined, title: 'الخادم غير مُعدّ',
        body: 'لم يتم نشر Backend الخاص بـ ZM AI بعد. شاشة الدخول جاهزة برمجيًا، لكنها لن تتصل قبل ضبط عنوان HTTPS للخادم.',
      ),
      if (_user == null) ...[
        _Panel(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('تسجيل الدخول', style: TextStyle(fontWeight: FontWeight.bold, fontSize: ZmType.title)),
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
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: _loading || !configured ? null : _loginWithGoogle,
            icon: const Icon(Icons.g_mobiledata_rounded),
            label: const Text('المتابعة باستخدام Google'),
          ),
          const SizedBox(height: 10),
          const Divider(color: ZmColors.hairline),
          const Text('إنشاء حساب جديد بالبريد الإلكتروني', style: TextStyle(fontWeight: FontWeight.bold)),
          const SizedBox(height: 8),
          TextField(controller: _signupDisplayName,
            textInputAction: TextInputAction.next,
            decoration: const InputDecoration(labelText: 'الاسم الظاهر', border: OutlineInputBorder())),
          const SizedBox(height: 8),
          SizedBox(width: double.infinity, child: OutlinedButton(
            onPressed: _loading || !configured ? null : _registerWithEmail,
            child: const Text('إنشاء حساب وإرسال رسالة تأكيد'),
          )),
          const SizedBox(height: 8),
          ExpansionTile(
            tilePadding: EdgeInsets.zero,
            title: const Text('تهيئة أول مالك للنظام'),
            subtitle: const Text('تُستخدم مرة واحدة فقط بمفتاح سري من إعدادات Cloudflare.'),
            children: [
              TextField(controller: _ownerDisplayName,
                decoration: const InputDecoration(labelText: 'اسم المالك', border: OutlineInputBorder())),
              const SizedBox(height: 8),
              TextField(controller: _ownerBootstrapPassword, obscureText: true,
                decoration: const InputDecoration(labelText: 'كلمة مرور المالك (12 حرفًا على الأقل)', border: OutlineInputBorder())),
              const SizedBox(height: 8),
              TextField(controller: _bootstrapSecret, obscureText: true, autocorrect: false,
                decoration: const InputDecoration(labelText: 'مفتاح التهيئة السري', border: OutlineInputBorder())),
              const SizedBox(height: 6),
              const Text(
                'المفتاح لا يُحفظ على الجهاز؛ يُرسل إلى الخادم في طلب التهيئة فقط. لا تشاركه مع أي شخص.',
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta),
              ),
              const SizedBox(height: 10),
              SizedBox(width: double.infinity, child: OutlinedButton(
                onPressed: _loading || !configured ? null : _bootstrapOwner,
                child: const Text('إنشاء حساب المالك الأول'),
              )),
            ],
          ),
          ExpansionTile(
            tilePadding: EdgeInsets.zero,
            title: const Text('استعادة كلمة مرور المالك'),
            subtitle: const Text('تُستخدم فقط إذا تعذّر تسجيل الدخول إلى حساب المالك.'),
            children: [
              TextField(controller: _ownerRecoveryPassword, obscureText: true,
                decoration: const InputDecoration(labelText: 'كلمة المرور الجديدة (12 حرفًا على الأقل)', border: OutlineInputBorder())),
              const SizedBox(height: 8),
              TextField(controller: _ownerRecoverySecret, obscureText: true, autocorrect: false,
                decoration: const InputDecoration(labelText: 'مفتاح الاستعادة السري', border: OutlineInputBorder())),
              const SizedBox(height: 6),
              const Text('يُرسل المفتاح للخادم في طلب الاستعادة فقط ولا يُحفظ على الجهاز. ستُلغى الجلسات القديمة.',
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
              const SizedBox(height: 10),
              SizedBox(width: double.infinity, child: OutlinedButton(
                onPressed: _loading || !configured ? null : _recoverOwnerPassword,
                child: const Text('تحديث كلمة مرور المالك'),
              )),
            ],
          ),
        ])),
      ] else ...[
        _Panel(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('الحساب المتصل', style: TextStyle(fontWeight: FontWeight.bold, fontSize: ZmType.title)),
          const SizedBox(height: 10),
          Text((_user!['displayName'] ?? 'مستخدم ZM AI').toString(), style: const TextStyle(fontSize: ZmType.title, fontWeight: FontWeight.w700, color: ZmColors.brand)),
          Text((_user!['email'] ?? '').toString(), style: const TextStyle(color: ZmColors.muted)),
          const SizedBox(height: 10),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              onPressed: _loading ? null : _linkGoogleAccount,
              icon: const Icon(Icons.g_mobiledata_rounded),
              label: const Text('ربط حساب Google بهذا الحساب'),
            ),
          ),
          const SizedBox(height: 8),
          Text('وضع الوصول: ${_user!['accessMode'] ?? 'standard'}'),
          const SizedBox(height: 12),
          const Divider(color: ZmColors.hairline),
          Row(
            children: [
              const Expanded(child: Text('الجلسات النشطة', style: TextStyle(fontWeight: FontWeight.bold))),
              TextButton.icon(
                onPressed: _loading ? null : _loadSessions,
                icon: const Icon(Icons.refresh, size: 16),
                label: const Text('تحديث'),
              ),
            ],
          ),
          const Text(
            'يمكنك إنهاء جلسة أخرى عن بُعد. أسماء الأجهزة غير متاحة حاليًا، لذلك نعرض وقت إنشاء الجلسة فقط.',
            style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta),
          ),
          if (_sessions.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 8),
              child: Text('لا توجد جلسات نشطة معروضة.', style: TextStyle(color: ZmColors.muted)),
            )
          else
            for (final session in _sessions)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(
                  session['isCurrent'] == true ? Icons.phone_android : Icons.devices_other,
                  color: ZmColors.brand,
                ),
                title: Text(session['isCurrent'] == true ? 'الجلسة الحالية' : 'جلسة أخرى'),
                subtitle: Text('بدأت: ${_sessionDate(session['createdAt'])}'),
                trailing: session['isCurrent'] == true
                    ? const Text('هذا الجهاز', style: TextStyle(color: ZmColors.brand, fontSize: ZmType.meta))
                    : TextButton(
                        onPressed: _loading ? null : () => _revokeSession(session['id'].toString()),
                        child: const Text('إنهاء'),
                      ),
              ),
          if (_sessions.any((session) => session['isCurrent'] != true))
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                onPressed: _loading ? null : _revokeOtherSessions,
                icon: const Icon(Icons.logout, size: 16),
                label: const Text('إنهاء كل الجلسات الأخرى'),
              ),
            ),

          if (_user!['accessMode'] == 'owner_full_access') ...[
            const _InfoCard(
              icon: Icons.workspace_premium_outlined, title: 'Super Owner',
              body: 'كل ميزات ZM AI الخاضعة لسيطرة المنصة متاحة لهذا الحساب. حدود وتكاليف وشروط مزودي الخدمات الخارجيين تظل سارية.',
            ),
            _Panel(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('إدارة المنح المجانية', style: TextStyle(fontWeight: FontWeight.bold, fontSize: ZmType.title)),
              Text('وضع المالك: ${_ownerAccess?['accessMode'] ?? 'غير متاح'}', style: const TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
              const Text('ابحث بالبريد الإلكتروني أو اسم المستخدم، ثم اختر الحساب لإدارة منحته.', style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
              const SizedBox(height: 10),
              Row(children: [
                Expanded(child: TextField(
                  controller: _userQuery,
                  decoration: const InputDecoration(labelText: 'البريد أو الاسم', border: OutlineInputBorder()),
                  onSubmitted: (_) { if (!_loading) _searchUsers(); },
                )),
                const SizedBox(width: 8),
                IconButton(onPressed: _loading ? null : _searchUsers, icon: const Icon(Icons.search, color: ZmColors.brand), tooltip: 'بحث'),
              ]),
              if (_userMatches.isNotEmpty) ...[
                const SizedBox(height: 6),
                for (final match in _userMatches)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text((match['displayName'] ?? '').toString()),
                    subtitle: Text((match['email'] ?? '').toString()),
                    trailing: IconButton(
                      tooltip: 'اختيار المستخدم',
                      icon: const Icon(Icons.person_add_alt_1, color: ZmColors.brand),
                      onPressed: () {
                        setState(() {
                          _recipientId.text = (match['id'] ?? '').toString();
                          _userMatches = [];
                          _grants = [];
                        });
                      },
                    ),
                  ),
              ],
              if (_recipientId.text.isNotEmpty) ...[
                Text('المستخدم المختار: ${_recipientId.text}', style: const TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
                OutlinedButton(onPressed: _loading ? null : _loadGrants, child: const Text('عرض منح المستخدم')),
              ],
              const Divider(height: 24),
              const Text('إنشاء منحة', style: TextStyle(fontWeight: FontWeight.bold)),
              SwitchListTile(
                contentPadding: EdgeInsets.zero, value: _grantAllFeatures,
                onChanged: _loading ? null : (value) => setState(() => _grantAllFeatures = value),
                title: const Text('فتح كل المميزات مجانًا'),
              ),
              if (!_grantAllFeatures) ...[
                DropdownButtonFormField<String>(
                  value: _grantKind,
                  decoration: const InputDecoration(labelText: 'نوع الصلاحية', border: OutlineInputBorder()),
                  items: const [
                    DropdownMenuItem(value: 'features', child: Text('ميزات التطبيق')),
                    DropdownMenuItem(value: 'providers', child: Text('مزودو الذكاء الاصطناعي')),
                    DropdownMenuItem(value: 'connectors', child: Text('التطبيقات والموصلات')),
                    DropdownMenuItem(value: 'agents', child: Text('الوكلاء')),
                  ],
                  onChanged: _loading ? null : (value) {
                    if (value != null) setState(() => _grantKind = value);
                  },
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: _featureId,
                  maxLines: 2,
                  decoration: const InputDecoration(
                    labelText: 'معرّفات من الكتالوج',
                    hintText: 'assistant.chat, provider.example',
                    helperText: 'اكتب معرّفًا واحدًا أو أكثر وافصل بينها بفاصلة أو سطر جديد',
                    border: OutlineInputBorder(),
                  ),
                ),
              ],
              const SizedBox(height: 8),
              TextField(controller: _grantReason, maxLines: 2, decoration: const InputDecoration(labelText: 'سبب المنحة (مطلوب)', border: OutlineInputBorder())),
              const SizedBox(height: 8),
              TextField(
                controller: _grantExpiry,
                readOnly: true,
                decoration: InputDecoration(
                  labelText: 'تاريخ الانتهاء (اختياري)',
                  hintText: 'لم يتم تحديد تاريخ',
                  helperText: 'اتركه فارغًا لمنحة دائمة حتى الإلغاء',
                  border: const OutlineInputBorder(),
                  suffixIcon: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      IconButton(
                        tooltip: 'اختيار التاريخ والوقت',
                        onPressed: _loading ? null : _pickGrantExpiry,
                        icon: const Icon(Icons.calendar_month, color: ZmColors.brand),
                      ),
                      if (_grantExpiry.text.isNotEmpty)
                        IconButton(
                          tooltip: 'مسح تاريخ الانتهاء',
                          onPressed: _loading
                              ? null
                              : () => setState(_grantExpiry.clear),
                          icon: const Icon(Icons.clear),
                        ),
                    ],
                  ),
                ),
              ),
              if (_grantExpiry.text.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(
                    'سيُحفظ بتوقيت UTC: ${_grantExpiry.text}',
                    style: const TextStyle(color: ZmColors.muted, fontSize: ZmType.meta),
                  ),
                ),
              const SizedBox(height: 10),
              SizedBox(width: double.infinity, child: FilledButton(onPressed: _loading ? null : _createGrant, child: const Text('منح المميزات مجانًا'))),
              if (_grants.isNotEmpty) ...[
                const Divider(height: 24),
                const Text('المنح الحالية', style: TextStyle(fontWeight: FontWeight.bold)),
                for (final grant in _grants)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text('منحة ${grant['id'] ?? ''}', style: const TextStyle(fontSize: ZmType.meta)),
                    subtitle: Text('الحالة: ${grant['status'] ?? 'غير محدد'}'),
                    trailing: grant['revokedAt'] == null
                        ? TextButton(onPressed: _loading ? null : () => _revokeGrant(grant['id'].toString()), child: const Text('إلغاء'))
                        : const Text('ملغاة'),
                  ),
              ],
            ])),
          ],
          if (_entitlements != null) Text(
            'الميزات المتاحة: ${(_entitlements!['features'] is Map ? (_entitlements!['features'] as Map).length : 0)}',
            style: const TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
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
  Widget build(BuildContext context) => Card(color: ZmColors.surface, child: Padding(padding: const EdgeInsets.all(16), child: child));
}

class _InfoCard extends StatelessWidget {
  const _InfoCard({required this.icon, required this.title, required this.body});
  final IconData icon;
  final String title;
  final String body;
  @override
  Widget build(BuildContext context) => Card(
    color: ZmColors.surface,
    child: Padding(padding: const EdgeInsets.all(14), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(icon, color: ZmColors.brand),
      const SizedBox(width: 10),
      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title, style: const TextStyle(fontWeight: FontWeight.bold)),
        const SizedBox(height: 5),
        Text(body, style: const TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
      ])),
    ])),
  );
}
