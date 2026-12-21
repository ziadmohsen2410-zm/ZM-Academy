// Staging API is deployed separately; the build injects its HTTPS origin at compile time.
// Google OAuth Android hand-off uses the corrected launcher task configuration.
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'package:google_sign_in/google_sign_in.dart';
import 'package:http/http.dart' as http;

const String zmAiApiBaseUrl = String.fromEnvironment('ZM_AI_API_BASE_URL');

class ZmApiException implements Exception {
  const ZmApiException(this.message, {this.statusCode, this.code});

  final String message;
  final int? statusCode;

  /// The server's own error code, kept so a screen can react to one case.
  final String? code;

  @override
  String toString() => message;
}

class ZmApiClient {
  ZmApiClient({http.Client? client, FlutterSecureStorage? storage})
      : _client = client ?? http.Client(),
        _storage = storage ?? const FlutterSecureStorage();

  static const _tokenKey = 'zm_ai_access_token';
  final http.Client _client;
  final FlutterSecureStorage _storage;

  String get _baseUrl =>
      zmAiApiBaseUrl.trim().replaceFirst(RegExp(r'/+$'), '');
  bool get isConfigured => _baseUrl.startsWith('https://');

  Future<String?> readToken() => _storage.read(key: _tokenKey);

  Future<Map<String, dynamic>> bootstrapOwner({
    required String email,
    required String displayName,
    required String password,
    required String bootstrapSecret,
  }) async {
    final data = await _send(
      'POST',
      '/bootstrap/owner',
      body: {
        'email': email.trim(),
        'displayName': displayName.trim(),
        'password': password,
      },
      extraHeaders: {'X-ZM-Bootstrap-Secret': bootstrapSecret},
    );
    final token = data['accessToken'];
    if (token is! String || token.isEmpty) {
      throw const ZmApiException('لم يرجع الخادم رمز جلسة صالحًا بعد تهيئة المالك.');
    }
    await _storage.write(key: _tokenKey, value: token);
    return data;
  }

  Future<void> recoverOwnerPassword({
    required String email,
    required String newPassword,
    required String recoverySecret,
  }) async {
    await _send(
      'POST',
      '/owner/recover-password',
      body: {'email': email.trim(), 'password': newPassword},
      extraHeaders: {'X-ZM-Bootstrap-Secret': recoverySecret},
    );
    await _storage.delete(key: _tokenKey);
  }

  Future<Map<String, dynamic>> login({
    required String email,
    required String password,
  }) async {
    _requireConfiguration();
    final data = await _send(
      'POST',
      '/auth/login',
      body: {'email': email.trim(), 'password': password},
    );
    final token = data['accessToken'];
    if (token is! String || token.isEmpty) {
      throw const ZmApiException('لم يرجع الخادم رمز جلسة صالحًا.');
    }
    await _storage.write(key: _tokenKey, value: token);
    return data;
  }


  /// Creates the account, asks for the confirmation mail, and opens a session.
  /// Returns the signed-in user, or null when the account was made but the
  /// session could not be opened yet.
  Future<Map<String, dynamic>?> registerWithEmail({
    required String email,
    required String password,
    required String displayName,
  }) async {
    _requireConfiguration();
    late final UserCredential credential;
    try {
      credential = await FirebaseAuth.instance.createUserWithEmailAndPassword(
        email: email.trim(),
        password: password,
      );
      await credential.user?.updateDisplayName(displayName.trim());
      await credential.user?.sendEmailVerification();
    } on FirebaseAuthException catch (error) {
      throw ZmApiException(_firebaseMessage(error.code));
    }
    try {
      final data = await _exchangeFirebaseUser(credential.user);
      final user = data['user'];
      return user is Map<String, dynamic> ? user : null;
    } catch (_) {
      // The account exists and the mail is on its way; signing in can wait.
      return null;
    }
  }

  Future<Map<String, dynamic>> loginWithFirebaseEmail({
    required String email,
    required String password,
  }) async {
    try {
      final credential = await FirebaseAuth.instance.signInWithEmailAndPassword(
        email: email.trim(),
        password: password,
      );
      return await _exchangeFirebaseUser(credential.user);
    } on FirebaseAuthException catch (error) {
      throw ZmApiException(_firebaseMessage(error.code), statusCode: 401);
    }
  }

  /// Sends a reset mail through the identity service, so an account can always be
  /// recovered even when the password is forgotten or was never set here.
  Future<void> sendPasswordResetEmail({required String email}) async {
    try {
      await FirebaseAuth.instance.sendPasswordResetEmail(email: email.trim());
    } on FirebaseAuthException catch (error) {
      throw ZmApiException(_firebaseMessage(error.code));
    }
  }

  /// Asks the identity service to send the confirmation mail again.
  Future<void> resendVerificationEmail() async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      throw const ZmApiException('سجّل الدخول الأول، وبعدها ابعت رسالة التأكيد.');
    }
    try {
      await user.sendEmailVerification();
    } on FirebaseAuthException catch (error) {
      throw ZmApiException(_firebaseMessage(error.code));
    }
  }

  Future<Map<String, dynamic>> loginWithGoogle() async {
    try {
      // Mirror linkGoogleAccount: google_sign_in plus signInWithCredential.
      // FirebaseAuth.signInWithProvider answers an opaque
      // "An internal error occurred" on Android, while this path returns real
      // error codes and is proven on this device by the account-linking flow.
      //
      // Sign out of the cached Google account first: google_sign_in otherwise
      // answers with the account used last time without ever showing the
      // chooser, so a second Google account could never be picked.
      final google = GoogleSignIn();
      try {
        await google.signOut();
      } catch (_) {
        // A failed silent sign-out must not block an explicit sign-in.
      }
      final googleUser = await google.signIn();
      if (googleUser == null) {
        throw const ZmApiException('تم إلغاء تسجيل الدخول بحساب Google.');
      }
      final googleAuth = await googleUser.authentication;
      final credential = GoogleAuthProvider.credential(
        accessToken: googleAuth.accessToken,
        idToken: googleAuth.idToken,
      );
      final result = await FirebaseAuth.instance.signInWithCredential(credential);
      return await _exchangeFirebaseUser(result.user);
    } on PlatformException catch (error) {
      final detail = error.message?.trim();
      final suffix = detail == null || detail.isEmpty ? '' : ' — $detail';
      throw ZmApiException(
        'تعذر تشغيل Google Sign-In على Android. رمز الخطأ: ${error.code}$suffix',
      );
    } on FirebaseAuthException catch (error) {
      final detail = error.message?.trim();
      final suffix = detail == null || detail.isEmpty ? '' : ' — $detail';
      final message = _firebaseMessage(error.code);
      final codeSuffix = message.contains(error.code) ? '' : ' رمز الخطأ: ${error.code}.';
      throw ZmApiException('$message$codeSuffix$suffix', statusCode: 401);
    }
  }

  Future<void> linkGoogleAccount() async {
    try {
      final googleUser = await GoogleSignIn().signIn();
      if (googleUser == null) {
        throw const ZmApiException('تم إلغاء ربط حساب Google.');
      }
      final googleAuth = await googleUser.authentication;
      final credential = GoogleAuthProvider.credential(
        accessToken: googleAuth.accessToken,
        idToken: googleAuth.idToken,
      );
      final result = await FirebaseAuth.instance.signInWithCredential(credential);
      final user = result.user;
      if (user == null) {
        throw const ZmApiException('لم يتم العثور على حساب Google صالح.');
      }
      await user.reload();
      final current = FirebaseAuth.instance.currentUser;
      if (current == null || !current.emailVerified) {
        throw const ZmApiException('يجب أن يكون بريد Google مؤكدًا قبل الربط.');
      }
      final idToken = await current.getIdToken(true);
      if (idToken == null || idToken.isEmpty) {
        throw const ZmApiException('تعذر الحصول على رمز تحقق صالح من Google.');
      }
      await _send(
        'POST',
        '/auth/firebase/link',
        body: {'idToken': idToken},
        authenticated: true,
      );
    } on PlatformException catch (error) {
      final detail = error.message?.trim();
      final suffix = detail == null || detail.isEmpty ? '' : ' — $detail';
      throw ZmApiException(
        'تعذر تشغيل Google Sign-In على Android. رمز الخطأ: ${error.code}$suffix',
      );
    } on FirebaseAuthException catch (error) {
      throw ZmApiException(_firebaseMessage(error.code), statusCode: 401);
    }
  }

  Future<Map<String, dynamic>> _exchangeFirebaseUser(User? user) async {
    if (user == null) {
      throw const ZmApiException('مفيش حساب مسجّل. جرّب تدخل تاني.');
    }
    await user.reload();
    final current = FirebaseAuth.instance.currentUser;
    if (current == null) {
      throw const ZmApiException('مفيش حساب مسجّل. جرّب تدخل تاني.');
    }
    // An address that is not confirmed yet still gets a session: being inside the
    // app is how a person can ask for the mail again instead of being shut out.
    final idToken = await current.getIdToken(true);
    if (idToken == null || idToken.isEmpty) {
      throw const ZmApiException('تعذر التحقق من حسابك. جرّب تاني.');
    }
    late final Map<String, dynamic> data;
    try {
      data = await _send('POST', '/auth/firebase', body: {'idToken': idToken});
    } on ZmApiException catch (error) {
      if (error.statusCode == 409) {
        throw const ZmApiException(
          'البريد ده مرتبط بحساب تاني. سجّل الدخول بالبريد وكلمة المرور، وبعدها اربط جوجل من داخل حسابك.',
          statusCode: 409,
        );
      }
      rethrow;
    }
    final token = data['accessToken'];
    if (token is! String || token.isEmpty) {
      throw const ZmApiException('لم يرجع الخادم رمز جلسة صالحًا.');
    }
    await _storage.write(key: _tokenKey, value: token);
    return data;
  }

  String _arabicForServerCode(String? code, int status) {
    switch (code) {
      case 'EMAIL_NOT_VERIFIED':
        return 'الحساب موجود بس محتاج تأكيد الإيميل. افتح الرسالة اللي بعتناها على بريدك.';
      case 'UNAUTHENTICATED':
        return status == 401
            ? 'البريد أو كلمة المرور مش صح.'
            : 'انتهت الجلسة؛ سجّل الدخول من جديد.';
      case 'CONFLICT':
        return 'البريد ده مسجل بالفعل. جرّب تسجيل الدخول.';
      case 'FORBIDDEN':
        return 'الحساب ده مش مسموح له بالخطوة دي.';
      case 'VALIDATION_ERROR':
        return 'البيانات ناقصة أو مش مظبوطة. راجعها وجرّب تاني.';
      case 'RESOURCE_NOT_FOUND':
        return 'مفيش حاجة بالاسم ده.';
      case 'VIDEO_DAILY_LIMIT':
        return 'خلصت حصتك من الفيديو النهاردة (مقطع واحد في اليوم). جرّب بكرة.';
      case 'VIDEO_APP_QUOTA_EXHAUSTED':
        return 'حصة الفيديو النهاردة على مستوى التطبيق خلصت، بتتجدد بكرة.';
      case 'VIDEO_QUOTA_EXHAUSTED':
        return 'حصة توليد الفيديو النهاردة خلصت. جرّب بكرة.';
      case 'VIDEO_TIMEOUT':
        return 'الفيديو خد وقت أطول من المعتاد. جرّب تاني.';
      case 'VIDEO_NOT_READY':
        return 'الفيديو لسه بيتجهز.';
      case 'RATE_LIMITED':
        return 'محاولات كتير. استنى دقيقة وجرّب تاني.';
      case 'VIDEO_SUBSCRIBERS_ONLY':
        return 'توليد الفيديو من صورة للمشتركين بس. حسابك الحالي مش مفعّل للميزة دي.';
      case 'SUBSCRIPTION_REQUIRED':
        return 'رفع الفيديو للمشتركين بس. لو عايز ZM AI يتعلم من الفيديوهات، لازم تشترك الأول.';
      case 'KNOWLEDGE_LIMIT':
        return 'الذاكرة مليت. امسح حاجة قديمة قبل ما تضيف جديد.';
      case 'KNOWLEDGE_EMPTY':
        return 'مفيش كلام كفاية في ده عشان يتعلم منه.';
      case 'KNOWLEDGE_UNREADABLE':
        return 'مقدرتش أقرأ ده. جرّب حاجة تانية.';
      case 'VIDEO_TOO_LARGE':
        return 'المقطع كبير. جرّب مقطع أقصر.';
      case 'VIDEO_INGEST_NOT_READY':
        return 'تعلّم الفيديو لسه بيتظبط. جرّب تاني بعد شوية.';
      case 'PROVIDER_UNAVAILABLE':
        return 'الخدمة مش متاحة دلوقتي. جرّب بعد شوية.';
      case 'UPSTREAM_ERROR':
        return 'الخدمة دي مش بترد دلوقتي. جرّب تاني.';
      case 'INTERNAL_ERROR':
        return 'حصل خطأ عندنا. جرّب تاني.';
      default:
        return status == 401
            ? 'البريد أو كلمة المرور مش صح.'
            : 'تعذر إتمام الطلب. جرّب تاني.';
    }
  }

  String _firebaseMessage(String code) {
    switch (code) {
      case 'email-already-in-use':
        return 'البريد ده مسجل بالفعل. سجّل الدخول، أو لو نسيته استخدم «نسيت كلمة المرور»، أو كمّل بحساب جوجل لو سجّلت بيه قبل كده.';
      case 'invalid-email': return 'صيغة البريد الإلكتروني غير صحيحة.';
      case 'weak-password': return 'كلمة المرور ضعيفة؛ استخدم كلمة مرور أقوى.';
      case 'user-not-found':
      case 'wrong-password':
      case 'invalid-credential':
        return 'البريد أو كلمة المرور مش صح. لو الحساب جديد، افتح رسالة التأكيد. أو استخدم «نسيت كلمة المرور»، أو كمّل بحساب جوجل لو سجّلت بيه.';
      case 'user-disabled': return 'الحساب ده موقوف. كلّم الدعم.';
      case 'operation-not-allowed': return 'تسجيل الدخول بالبريد مش متاح دلوقتي.';
      case 'requires-recent-login': return 'لازم تسجّل الدخول من جديد قبل الخطوة دي.';
      case 'credential-already-in-use': return 'الحساب ده مربوط بطريقة دخول تانية.';
      case 'too-many-requests': return 'محاولات كثيرة؛ انتظر قليلًا ثم حاول مجددًا.';
      case 'network-request-failed': return 'تعذر الاتصال بخدمة تسجيل الدخول؛ تحقق من الإنترنت.';
      case 'account-exists-with-different-credential': return 'هذا البريد مرتبط بطريقة دخول أخرى؛ استخدم الطريقة الأصلية.';
      default: return 'تعذر تسجيل الدخول. جرّب تاني.';
    }
  }

  Future<Map<String, dynamic>> me() async {
    final data = await _send('GET', '/me', authenticated: true);
    return data['user'] is Map<String, dynamic>
        ? data['user'] as Map<String, dynamic>
        : <String, dynamic>{};
  }

  Future<Map<String, dynamic>> entitlements() =>
      _send('GET', '/me/entitlements', authenticated: true);
  Future<List<Map<String, dynamic>>> sessions() async {
    final data = await _send('GET', '/me/sessions', authenticated: true);
    final values = data['sessions'];
    if (values is! List) return <Map<String, dynamic>>[];
    return values.whereType<Map<String, dynamic>>().toList();
  }

  Future<void> revokeSession(String sessionId) async {
    await _send('POST', '/me/sessions/$sessionId/revoke',
        body: <String, dynamic>{}, authenticated: true);
  }

  Future<int> revokeOtherSessions() async {
    final data = await _send('POST', '/me/sessions/revoke-others',
        body: <String, dynamic>{}, authenticated: true);
    return data['revokedCount'] is int ? data['revokedCount'] as int : 0;
  }


  Future<void> logout() async {
    try {
      if (await readToken() != null && isConfigured) {
        await _send('POST', '/auth/logout', authenticated: true);
      }
    } finally {
      await _storage.delete(key: _tokenKey);
      // Leave no identity behind: Firebase keeps its own signed-in user and
      // google_sign_in caches the last account, and either one makes the next
      // Google sign-in reuse that account instead of asking which one to use.
      try {
        await FirebaseAuth.instance.signOut();
      } catch (_) {
        // The local session is already cleared, so this cannot block logout.
      }
      try {
        await GoogleSignIn().signOut();
      } catch (_) {
        // Nothing cached to clear.
      }
    }
  }

  Future<Map<String, dynamic>> _send(
    String method,
    String path, {
    Map<String, dynamic>? body,
    bool authenticated = false,
    Map<String, String>? extraHeaders,
    Duration timeout = const Duration(seconds: 20),
  }) async {
    _requireConfiguration();
    final headers = <String, String>{'Accept': 'application/json'};
    if (body != null) {
      headers['Content-Type'] = 'application/json';
    }
    if (extraHeaders != null) headers.addAll(extraHeaders);
    if (authenticated) {
      final token = await readToken();
      if (token == null || token.isEmpty) {
        throw const ZmApiException(
          'انتهت الجلسة؛ سجّل الدخول من جديد.',
          statusCode: 401,
        );
      }
      headers['Authorization'] = 'Bearer $token';
    }

    http.Response response;
    try {
      final request = http.Request(
        method,
        Uri.parse('$_baseUrl/api/v1$path'),
      )..headers.addAll(headers);
      if (body != null) {
        request.body = jsonEncode(body);
      }
      final streamed =
          await _client.send(request).timeout(timeout);
      response = await http.Response.fromStream(streamed).timeout(timeout);
    } on Exception {
      throw const ZmApiException(
        'تعذر الاتصال بالخادم. تحقق من الاتصال وحاول لاحقًا.',
      );
    }

    Map<String, dynamic> decoded = {};
    try {
      final value = jsonDecode(response.body);
      if (value is Map<String, dynamic>) {
        decoded = value;
      }
    } catch (_) {}

    if (response.statusCode < 200 || response.statusCode >= 300) {
      if (response.statusCode == 401 && authenticated) {
        await _storage.delete(key: _tokenKey);
      }
      final error = decoded['error'];
      final serverCode = error is Map<String, dynamic> && error['code'] is String
          ? error['code'] as String
          : null;
      // The server speaks English on the wire; every sentence a person reads is
      // Arabic and comes from here.
      throw ZmApiException(
        _arabicForServerCode(serverCode, response.statusCode),
        statusCode: response.statusCode,
        code: serverCode,
      );
    }
    return decoded;
  }

  Future<List<Map<String, dynamic>>> providerCatalog() async {
    final data = await _send('GET', '/catalog/providers', authenticated: true);
    final providers = data['providers'];
    if (providers is! List) return <Map<String, dynamic>>[];
    return providers.whereType<Map<String, dynamic>>().toList();
  }

  /// The free services the server can call without a key.
  Future<List<Map<String, dynamic>>> servicesCatalog() async {
    final data = await _send('GET', '/services', authenticated: true);
    final services = data['services'];
    if (services is! List) return <Map<String, dynamic>>[];
    return services.whereType<Map<String, dynamic>>().toList();
  }

  /// Ask one service one question. The server calls the upstream; the phone
  /// never sees a key or an upstream address.
  Future<Map<String, dynamic>> serviceQuery({
    required String id,
    required String query,
  }) =>
      _send(
        'POST',
        '/services/${Uri.encodeComponent(id)}',
        body: {'query': query.trim(), 'language': 'ar'},
        authenticated: true,
        timeout: const Duration(seconds: 25),
      );


  Future<List<Map<String, dynamic>>> conversations() async {
    final data = await _send('GET', '/me/conversations', authenticated: true);
    final values = data['conversations'];
    if (values is! List) return <Map<String, dynamic>>[];
    return values.whereType<Map<String, dynamic>>().toList();
  }

  Future<Map<String, dynamic>> conversation(String id) async {
    final data = await _send('GET', '/me/conversations/$id', authenticated: true);
    final value = data['conversation'];
    if (value is! Map<String, dynamic>) {
      throw const ZmApiException('لم يرجع الخادم بيانات المحادثة المطلوبة.');
    }
    return value;
  }

  Future<Map<String, dynamic>> saveConversation({
    required String id,
    required List<Map<String, dynamic>> messages,
    String? title,
  }) =>
      _send('PUT', '/me/conversations/$id',
          body: {
            if (title != null) 'title': title,
            'messages': messages,
          },
          authenticated: true,
          timeout: const Duration(seconds: 30));

  Future<void> deleteConversation(String id) async {
    await _send('DELETE', '/me/conversations/$id', authenticated: true);
  }

  Future<Map<String, dynamic>> researchSearch({
    required String query,
    required String language,
  }) =>
      _send(
        'POST',
        '/research/search',
        body: {'query': query.trim(), 'language': language == 'ar' ? 'ar' : 'en'},
        authenticated: true,
        timeout: const Duration(seconds: 20),
      );

  Future<Map<String, dynamic>> sendChat(
    List<Map<String, String>> messages, {
    List<Map<String, dynamic>> sources = const [],
    String mode = 'general',
  }) async {
    final data = await _send(
      'POST',
      '/ai/responses',
      body: {
        'messages': messages,
        if (sources.isNotEmpty) 'sources': sources,
        if (mode == 'code') 'mode': 'code',
      },
      authenticated: true,
      timeout: const Duration(seconds: 60),
    );
    final output = data['output'];
    if (output is! String || output.trim().isEmpty) {
      throw const ZmApiException('لم يرجع نموذج الذكاء الاصطناعي ردًا صالحًا.');
    }
    return data;
  }

  /// Stream an answer: the server sends each piece of text as it is written.
  Stream<String> streamChat(
    List<Map<String, String>> messages, {
    String mode = 'general',
    void Function(List<Map<String, dynamic>> memory)? onMemory,
  }) async* {
    _requireConfiguration();
    final token = await readToken();
    if (token == null || token.isEmpty) {
      throw const ZmApiException(
        'انتهت الجلسة؛ سجّل الدخول من جديد.',
        statusCode: 401,
      );
    }
    final request = http.Request('POST', Uri.parse('$_baseUrl/api/v1/ai/responses'))
      ..headers.addAll({
        'Accept': 'text/event-stream',
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $token',
      })
      ..body = jsonEncode({'messages': messages, 'stream': true, if (mode == 'code') 'mode': 'code'});
    http.StreamedResponse response;
    try {
      response = await _client.send(request).timeout(const Duration(seconds: 30));
    } on Exception {
      throw const ZmApiException(
        'تعذر الاتصال بالخادم. تحقق من الاتصال وحاول لاحقًا.',
      );
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final body = await response.stream.bytesToString();
      var message = 'تعذر إتمام الطلب (${response.statusCode}).';
      try {
        final decoded = jsonDecode(body);
        if (decoded is Map<String, dynamic>) {
          final error = decoded['error'];
          if (error is Map<String, dynamic> && error['message'] is String) {
            message = error['message'] as String;
          }
        }
      } catch (_) {}
      throw ZmApiException(message, statusCode: response.statusCode);
    }
    await for (final line in response.stream
        .transform(utf8.decoder)
        .transform(const LineSplitter())) {
      if (!line.startsWith('data:')) continue;
      final payload = line.substring(5).trim();
      if (payload.isEmpty) continue;
      if (payload == '[DONE]') return;
      Map<String, dynamic> event;
      try {
        final decoded = jsonDecode(payload);
        if (decoded is! Map<String, dynamic>) continue;
        event = decoded;
      } catch (_) {
        continue;
      }
      // The answer names what it drew on before the first word arrives.
      final memory = event['memory'];
      if (memory is List && onMemory != null) {
        onMemory(memory.whereType<Map<String, dynamic>>().toList());
      }
      final failure = event['error'];
      if (failure is String && failure.trim().isNotEmpty) {
        throw ZmApiException(failure.trim());
      }
      final piece = event['text'] ?? event['response'];
      if (piece is String && piece.isNotEmpty) yield piece;
    }
  }

  Future<Map<String, dynamic>> generateImage({
    required String prompt,
    String shape = 'portrait',
  }) =>
      _send(
        'POST',
        '/ai/images',
        body: {'prompt': prompt.trim(), 'shape': shape},
        authenticated: true,
        timeout: const Duration(seconds: 90),
      );

  /// Start a video: one still plus the movement the user wrote.
  Future<Map<String, dynamic>> startVideo({
    required String image,
    required String prompt,
    String mimeType = 'image/jpeg',
  }) =>
      _send(
        'POST',
        '/ai/videos',
        body: {'image': image, 'prompt': prompt.trim(), 'mimeType': mimeType},
        authenticated: true,
        // The server holds this call while the clip renders, so it waits longer
        // than an ordinary request.
        timeout: const Duration(seconds: 110),
      );

  /// Ask how a video job is going. The server may hold the call for up to a
  /// minute while the render finishes, so this waits longer than it does.
  Future<Map<String, dynamic>> videoStatus(String jobId) => _send(
        'GET',
        '/ai/videos/$jobId',
        authenticated: true,
        timeout: const Duration(seconds: 75),
      );

  /// Download the finished clip.
  Future<Uint8List> downloadVideo(String jobId) async {
    _requireConfiguration();
    final token = await readToken();
    if (token == null || token.isEmpty) {
      throw const ZmApiException(
        'انتهت الجلسة؛ سجّل الدخول من جديد.',
        statusCode: 401,
      );
    }
    http.Response response;
    try {
      response = await _client.get(
        Uri.parse('$_baseUrl/api/v1/ai/videos/$jobId/file'),
        headers: {'Authorization': 'Bearer $token'},
      ).timeout(const Duration(seconds: 90));
    } on Exception {
      throw const ZmApiException('تعذر تنزيل الفيديو. جرّب تاني.');
    }
    if (response.statusCode != 200) {
      throw ZmApiException('تعذر تنزيل الفيديو. جرّب تاني.',
          statusCode: response.statusCode);
    }
    return response.bodyBytes;
  }

  /// Send a photo the user attached and get the answer back in Arabic.
  Future<Map<String, dynamic>> askAboutPhoto({
    required String image,
    String question = '',
  }) =>
      _send(
        'POST',
        '/ai/vision',
        body: {
          'image': image,
          if (question.trim().isNotEmpty) 'question': question.trim(),
        },
        authenticated: true,
        timeout: const Duration(seconds: 90),
      );

  /// Send the text read from an attached document on the phone and get the
  /// answer back with page or sheet citations.
  Future<Map<String, dynamic>> askAboutDocument({
    required String text,
    required String name,
    String question = '',
  }) =>
      _send(
        'POST',
        '/ai/documents',
        body: {
          'text': text,
          'name': name,
          if (question.trim().isNotEmpty) 'question': question.trim(),
        },
        authenticated: true,
        timeout: const Duration(seconds: 90),
      );

  /// Send a PDF the user attached. The server reads the file itself.
  Future<Map<String, dynamic>> askAboutPdf({
    required String pdf,
    required String name,
    String question = '',
  }) =>
      _send(
        'POST',
        '/ai/documents',
        body: {
          'pdf': pdf,
          'name': name,
          if (question.trim().isNotEmpty) 'question': question.trim(),
        },
        authenticated: true,
        timeout: const Duration(seconds: 90),
      );

  // ---- Memory: what this account has taught ZM AI. ------------------------
  //
  // Everything here belongs to the signed-in account. The server scopes it by
  // the session token, so one account never reads another's material.

  Future<Map<String, dynamic>> knowledgeList() =>
      _send('GET', '/knowledge', authenticated: true);

  Future<Map<String, dynamic>> knowledgeItem(String id) =>
      _send('GET', '/knowledge/${Uri.encodeComponent(id)}', authenticated: true);

  Future<Map<String, dynamic>> addKnowledgeText({
    required String text,
    String? title,
  }) =>
      _send(
        'POST',
        '/knowledge',
        body: {
          'text': text,
          if (title != null && title.trim().isNotEmpty) 'title': title.trim(),
        },
        authenticated: true,
        timeout: const Duration(seconds: 45),
      );

  Future<Map<String, dynamic>> addKnowledgeLink({
    required String url,
    String? title,
  }) =>
      _send(
        'POST',
        '/knowledge',
        body: {
          'url': url.trim(),
          if (title != null && title.trim().isNotEmpty) 'title': title.trim(),
        },
        authenticated: true,
        timeout: const Duration(seconds: 60),
      );

  Future<Map<String, dynamic>> addKnowledgePdf({
    required String pdf,
    required String name,
  }) =>
      _send(
        'POST',
        '/knowledge',
        body: {'pdf': pdf, 'name': name},
        authenticated: true,
        timeout: const Duration(seconds: 90),
      );

  /// A picture is described and read on the server, and that text is what is
  /// remembered. The picture itself is not kept.
  Future<Map<String, dynamic>> addKnowledgeImage({
    required String image,
    required String name,
  }) =>
      _send(
        'POST',
        '/knowledge',
        body: {'image': image, 'name': name},
        authenticated: true,
        timeout: const Duration(seconds: 90),
      );

  /// Subscriber only. The screen asks the server before it offers this, so a
  /// normal account is refused in words, not by a failed upload.
  Future<Map<String, dynamic>> addKnowledgeVideo({
    required String video,
    required String name,
    String mimeType = 'video/mp4',
  }) =>
      _send(
        'POST',
        '/knowledge',
        body: {'video': video, 'name': name, 'mime': mimeType},
        authenticated: true,
        timeout: const Duration(seconds: 150),
      );

  Future<void> deleteKnowledge(String id) =>
      _send('DELETE', '/knowledge/${Uri.encodeComponent(id)}', authenticated: true);

  Future<Map<String, dynamic>> ownerAccess() =>
      _send('GET', '/admin/me/owner-access', authenticated: true);

  Future<List<Map<String, dynamic>>> searchUsers(String query) async {
    final encoded = Uri.encodeQueryComponent(query.trim());
    final data = await _send('GET', '/admin/users?q=$encoded', authenticated: true);
    final users = data['users'];
    if (users is! List) return <Map<String, dynamic>>[];
    return users.whereType<Map<String, dynamic>>().toList();
  }

  Future<List<Map<String, dynamic>>> listUserGrants(String userId) async {
    final data = await _send('GET', '/admin/users/$userId/grants', authenticated: true);
    final grants = data['grants'];
    if (grants is! List) return <Map<String, dynamic>>[];
    return grants.whereType<Map<String, dynamic>>().toList();
  }

  Future<Map<String, dynamic>> createGrant({
    required String userId,
    required Map<String, dynamic> scope,
    required String reason,
    String? startsAt,
    String? expiresAt,
  }) =>
      _send('POST', '/admin/users/$userId/grants',
          body: {
            'scope': scope,
            'reason': reason,
            if (startsAt != null) 'startsAt': startsAt,
            if (expiresAt != null) 'expiresAt': expiresAt,
          }, authenticated: true);

  Future<void> revokeGrant(String grantId) async {
    await _send('POST', '/admin/grants/$grantId/revoke', authenticated: true);
  }

  void _requireConfiguration() {
    if (!isConfigured) {
      throw const ZmApiException(
        'الخدمة مش جاهزة على الجهاز ده. جرّب تاني بعد شوية.',
      );
    }
  }

  void dispose() => _client.close();
}
