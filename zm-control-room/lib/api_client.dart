// Staging API is deployed separately; the build injects its HTTPS origin at compile time.
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

const String zmAiApiBaseUrl = String.fromEnvironment('ZM_AI_API_BASE_URL');

class ZmApiException implements Exception {
  const ZmApiException(this.message, {this.statusCode});

  final String message;
  final int? statusCode;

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
      final message =
          error is Map<String, dynamic> && error['message'] is String
              ? error['message'] as String
              : 'تعذر إتمام الطلب (${response.statusCode}).';
      throw ZmApiException(message, statusCode: response.statusCode);
    }
    return decoded;
  }

  Future<List<Map<String, dynamic>>> providerCatalog() async {
    final data = await _send('GET', '/catalog/providers', authenticated: true);
    final providers = data['providers'];
    if (providers is! List) return <Map<String, dynamic>>[];
    return providers.whereType<Map<String, dynamic>>().toList();
  }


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

  Future<Map<String, dynamic>> sendChat(List<Map<String, String>> messages) async {
    final data = await _send(
      'POST',
      '/ai/responses',
      body: {'messages': messages},
      authenticated: true,
      timeout: const Duration(seconds: 60),
    );
    final output = data['output'];
    if (output is! String || output.trim().isEmpty) {
      throw const ZmApiException('لم يرجع نموذج الذكاء الاصطناعي ردًا صالحًا.');
    }
    return data;
  }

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
        'عنوان الخادم غير مضبوط بعد. لن يعمل تسجيل الدخول قبل نشر الـBackend وتحديد ZM_AI_API_BASE_URL.',
      );
    }
  }

  void dispose() => _client.close();
}
