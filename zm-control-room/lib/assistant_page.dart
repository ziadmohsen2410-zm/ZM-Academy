// ignore_for_file: deprecated_member_use

import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';
import 'api_client.dart';

const gold = Color(0xFFD6AD58);
const ink = Color(0xFF101010);

class AssistantPage extends StatefulWidget {
  const AssistantPage({super.key});

  @override
  State<AssistantPage> createState() => _AssistantPageState();
}

class _AssistantPageState extends State<AssistantPage> {
  static const _storageKey = 'zm_ai.assistant_conversation';
  static const _schemaVersion = 2;
  static const _cloudSyncKey = 'zm_ai.cloud_sync_enabled';
  static const _conversationIdKey = 'zm_ai.conversation_id';
  final _composer = TextEditingController();
  final List<_LocalMessage> _messages = [];
  final ZmApiClient _api = ZmApiClient();
  bool _sending = false;
  bool _loading = true;
  bool _cloudSyncEnabled = false;
  bool _cloudSyncBusy = false;
  String? _conversationId;
  String? _storageNotice;
  Map<String, dynamic>? _providerStatus;
  bool _providerStatusLoading = true;
  String? _providerStatusMessage;
  bool _researchMode = false;
  bool _researchLoading = false;
  List<Map<String, dynamic>> _researchResults = [];
  List<Map<String, dynamic>> _academicResults = [];
  List<Map<String, dynamic>> _newsResults = [];
  List<Map<String, dynamic>> _webResults = [];

  @override
  void initState() {
    super.initState();
    _loadConversation();
    _loadProviderStatus();
  }

  @override
  void dispose() {
    _composer.dispose();
    _api.dispose();
    super.dispose();
  }

  Future<void> _loadConversation() async {
    var cloudEnabled = false;
    String? conversationId;
    try {
      final prefs = await SharedPreferences.getInstance();
      cloudEnabled = prefs.getBool(_cloudSyncKey) ?? false;
      conversationId = prefs.getString(_conversationIdKey);
      final raw = prefs.getString(_storageKey);
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map<String, dynamic> &&
            (decoded['schemaVersion'] == 1 || decoded['schemaVersion'] == _schemaVersion) &&
            decoded['messages'] is List) {
          _messages
            ..clear()
            ..addAll((decoded['messages'] as List)
                .whereType<Map<String, dynamic>>()
                .map(_LocalMessage.fromJson));
        } else {
          _storageNotice = 'صيغة محادثة غير معروفة؛ لم نحذف البيانات المحفوظة.';
        }
      }
    } catch (_) {
      _storageNotice = 'تعذرت قراءة المحادثة المحفوظة؛ لم نستبدل الملف.';
    }
    if (mounted) {
      setState(() {
        _cloudSyncEnabled = cloudEnabled;
        _conversationId = conversationId;
        _loading = false;
      });
    }
    if (cloudEnabled) await _restoreOrSyncCloudConversation();
  }

  String _newConversationId() {
    final random = math.Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    final hex = bytes.map((value) => value.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  Future<void> _setCloudSyncEnabled(bool enabled) async {
    if (enabled) {
      if (!_api.isConfigured) {
        setState(() => _storageNotice = 'لا يمكن تفعيل المزامنة قبل إعداد خادم ZM AI.');
        return;
      }
      final token = await _api.readToken();
      if (!mounted) return;
      if (token == null || token.isEmpty) {
        setState(() => _storageNotice = 'سجّل الدخول أولًا لتفعيل حفظ المحادثة على حسابك.');
        return;
      }
    }
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_cloudSyncKey, enabled);
    if (!mounted) return;
    setState(() {
      _cloudSyncEnabled = enabled;
      _storageNotice = enabled
          ? 'تم تفعيل المزامنة باختيارك. سيُرفع محتوى هذه المحادثة إلى حسابك.'
          : 'تم إيقاف المزامنة. النسخة السحابية السابقة لن تُحذف تلقائيًا.';
    });
    if (enabled) await _restoreOrSyncCloudConversation();
  }

  Future<void> _restoreOrSyncCloudConversation() async {
    if (!_cloudSyncEnabled || _cloudSyncBusy) return;
    final token = await _api.readToken();
    if (token == null || token.isEmpty) {
      if (mounted) setState(() => _storageNotice = 'سجّل الدخول لمزامنة المحادثة مع حسابك.');
      return;
    }
    setState(() => _cloudSyncBusy = true);
    try {
      Map<String, dynamic>? remote;
      if (_conversationId != null) {
        try {
          remote = await _api.conversation(_conversationId!);
        } on ZmApiException catch (error) {
          if (error.statusCode != 404) rethrow;
        }
      }
      if (remote == null && _messages.isEmpty) {
        final conversations = await _api.conversations();
        if (conversations.isNotEmpty && conversations.first['id'] is String) {
          remote = await _api.conversation(conversations.first['id'] as String);
        }
      }
      if (remote != null && _messages.isEmpty) {
        final remoteMessages = remote['messages'];
        if (remoteMessages is List) {
          _messages
            ..clear()
            ..addAll(remoteMessages
                .whereType<Map<String, dynamic>>()
                .map(_LocalMessage.fromCloudJson));
        }
        _conversationId = remote['id']?.toString();
        final prefs = await SharedPreferences.getInstance();
        if (_conversationId != null) await prefs.setString(_conversationIdKey, _conversationId!);
        if (mounted) setState(() {});
        await _persistConversation();
      } else if (_messages.isNotEmpty) {
        _conversationId ??= _newConversationId();
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString(_conversationIdKey, _conversationId!);
        await _uploadConversation();
      }
      if (mounted) {
        setState(() => _storageNotice = 'مزامنة المحادثة السحابية مفعّلة.');
      }
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _storageNotice = 'تعذرت المزامنة؛ المحادثة المحلية محفوظة: ${error.message}');
    } catch (_) {
      if (mounted) setState(() => _storageNotice = 'تعذرت المزامنة حاليًا؛ المحادثة المحلية لم تُحذف.');
    } finally {
      if (mounted) setState(() => _cloudSyncBusy = false);
    }
  }

  Future<void> _syncConversation() async {
    if (!_cloudSyncEnabled || _cloudSyncBusy || _messages.isEmpty) return;
    setState(() => _cloudSyncBusy = true);
    try {
      _conversationId ??= _newConversationId();
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_conversationIdKey, _conversationId!);
      await _uploadConversation();
      if (mounted) setState(() => _storageNotice = 'تمت مزامنة المحادثة مع حسابك.');
    } on ZmApiException catch (error) {
      if (mounted) setState(() => _storageNotice = 'فشلت المزامنة؛ النسخة المحلية ما زالت محفوظة: ${error.message}');
    } catch (_) {
      if (mounted) setState(() => _storageNotice = 'تعذرت المزامنة؛ النسخة المحلية ما زالت محفوظة.');
    } finally {
      if (mounted) setState(() => _cloudSyncBusy = false);
    }
  }

  Future<void> _uploadConversation() async {
    if (_conversationId == null || _messages.isEmpty) return;
    final selected = <_LocalMessage>[];
    var totalCharacters = 0;
    for (final message in _messages.reversed) {
      if (selected.length >= 40 || totalCharacters + message.text.length > 24000) break;
      selected.add(message);
      totalCharacters += message.text.length;
    }
    final messages = selected.reversed.map((message) => message.toCloudJson()).toList();
    if (messages.isEmpty) return;
    await _api.saveConversation(id: _conversationId!, messages: messages);
  }

  Future<void> _loadProviderStatus() async {
    if (!_api.isConfigured) {
      if (mounted) {
        setState(() {
          _providerStatusLoading = false;
          _providerStatusMessage = 'عنوان خادم ZM AI غير مضبوط في هذا الإصدار.';
        });
      }
      return;
    }
    try {
      final token = await _api.readToken();
      if (!mounted) return;
      if (token == null || token.isEmpty) {
        setState(() {
          _providerStatusLoading = false;
          _providerStatusMessage = 'سجّل الدخول لعرض حالة مزودي الذكاء الاصطناعي.';
        });
        return;
      }
      final providers = await _api.providerCatalog();
      if (!mounted) return;
      Map<String, dynamic>? provider;
      for (final item in providers) {
        if (item['id'] == 'cloudflare-workers-ai') {
          provider = item;
          break;
        }
      }
      setState(() {
        _providerStatus = provider;
        _providerStatusLoading = false;
        _providerStatusMessage = provider == null
            ? 'لم يُضف مزود AI إلى كتالوج الخادم.'
            : null;
      });
    } on ZmApiException catch (error) {
      if (!mounted) return;
      setState(() {
        _providerStatusLoading = false;
        _providerStatusMessage = error.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _providerStatusLoading = false;
        _providerStatusMessage = 'تعذر قراءة حالة مزود AI من الخادم.';
      });
    }
  }

  Future<void> _sendMessage() async {
    final value = _composer.text.trim();
    if (value.isEmpty || _sending) return;
    if (value.length > 5000) {
      setState(() => _storageNotice = 'الحد الأقصى للرسالة 5000 حرف.');
      return;
    }
    if (!_api.isConfigured) {
      setState(() => _storageNotice =
          'خادم ZM AI غير مضبوط بعد. لم يتم إرسال رسالتك؛ يمكنك حفظها كمسودة.');
      return;
    }
    final token = await _api.readToken();
    if (!mounted) return;
    if (token == null || token.isEmpty) {
      setState(() => _storageNotice =
          'سجّل الدخول أولًا من تبويب الحساب حتى تتمكن من إرسال الرسائل.');
      return;
    }
    setState(() {
      _messages.add(_LocalMessage(
        text: value,
        createdAt: DateTime.now(),
      ));
      _composer.clear();
      _sending = true;
      _storageNotice = null;
    });
    await _persistConversation();
    if (_cloudSyncEnabled) await _syncConversation();
    if (!mounted) return;

    final selected = <_LocalMessage>[];
    var totalCharacters = 0;
    for (final message in _messages.reversed) {
      if (selected.length >= 20) break;
      final content = message.text.trim();
      if (content.isEmpty || content.length > 6000 ||
          totalCharacters + content.length > 12000) {
        continue;
      }
      selected.add(message);
      totalCharacters += content.length;
    }
    final requestMessages = selected.reversed.map((message) => {
      'role': message.isAssistant ? 'assistant' : 'user',
      'content': message.text,
    }).toList();

    try {
      final result = await _api.sendChat(requestMessages);
      final answer = result['output'] as String;
      final provider = result['provider']?.toString() ?? 'ZM AI';
      final model = result['model']?.toString() ?? '';
      final attribution = model.isEmpty ? provider : '$provider · $model';
      if (!mounted) return;
      setState(() {
        _messages.add(_LocalMessage(
          text: answer,
          createdAt: DateTime.now(),
          isAssistant: true,
          attribution: attribution,
        ));
        _sending = false;
      });
      await _persistConversation();
      if (_cloudSyncEnabled) await _syncConversation();
    } on ZmApiException catch (error) {
      if (!mounted) return;
      setState(() {
        _sending = false;
        _storageNotice = 'لم يصل رد من ZM AI: ${error.message} رسالتك ما زالت محفوظة على الجهاز.';
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _sending = false;
        _storageNotice = 'تعذر إكمال الطلب. رسالتك ما زالت محفوظة على الجهاز.';
      });
    }
  }

  Future<void> _searchResearch() async {
    final query = _composer.text.trim();
    if (query.length < 2 || _researchLoading || _sending) return;
    if (query.length > 300) {
      setState(() => _storageNotice = 'البحث المحدود بالمصادر العامة يقبل 300 حرف كحد أقصى.');
      return;
    }
    if (!_api.isConfigured) {
      setState(() => _storageNotice = 'خادم ZM AI غير مضبوط؛ لم يتم إرسال البحث.');
      return;
    }
    final token = await _api.readToken();
    if (!mounted) return;
    if (token == null || token.isEmpty) {
      setState(() => _storageNotice = 'سجّل الدخول أولًا لاستخدام البحث.');
      return;
    }
    final language = query.runes.any((rune) => rune >= 0x0600 && rune <= 0x06FF) ? 'ar' : 'en';
    setState(() {
      _researchLoading = true;
      _storageNotice = null;
      _researchResults = [];
      _academicResults = [];
      _newsResults = [];
      _webResults = [];
    });
    try {
      final data = await _api.researchSearch(query: query, language: language);
      final values = data['results'];
      if (!mounted) return;
      setState(() {
        _researchResults = values is List
            ? values.whereType<Map<String, dynamic>>().toList()
            : <Map<String, dynamic>>[];
        final academic = data['academicResults'];
        _academicResults = academic is List ? academic.whereType<Map<String, dynamic>>().toList() : <Map<String, dynamic>>[];
        final news = data['newsResults'];
        _newsResults = news is List ? news.whereType<Map<String, dynamic>>().toList() : <Map<String, dynamic>>[];
        final web = data['generalWebResults'];
        _webResults = web is List ? web.whereType<Map<String, dynamic>>().toList() : <Map<String, dynamic>>[];
        _composer.clear();
        _storageNotice = data['limitation']?.toString() ??
            'هذه نتائج محدودة من ويكيبيديا وCrossref وOpenAlex وGDELT؛ لا تغطي كامل الإنترنت أو النص الكامل للأبحاث.';
      });
    } on ZmApiException catch (error) {
      if (!mounted) return;
      setState(() => _storageNotice = 'تعذر البحث: ${error.message}');
    } catch (_) {
      if (!mounted) return;
      setState(() => _storageNotice = 'تعذر إكمال البحث الآن.');
    } finally {
      if (mounted) setState(() => _researchLoading = false);
    }
  }

  Future<void> _openResearchSource(String value) async {
    final uri = Uri.tryParse(value);
    final host = uri?.host.toLowerCase() ?? '';
    final ipLiteral = RegExp(r'^\d{1,3}(?:\.\d{1,3}){3}
      if (mounted) setState(() => _storageNotice = 'تم رفض رابط مصدر غير موثوق.');
      return;
    }
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && mounted) {
      setState(() => _storageNotice = 'تعذر فتح المصدر.');
    }
  }

  Future<void> _openNewsSource(String value) async {
    final uri = Uri.tryParse(value);
    if (uri == null || uri.scheme != 'https' || !uri.hasAuthority ||
        uri.host.isEmpty || uri.userInfo.isNotEmpty ||
        uri.host == 'localhost' || uri.host.endsWith('.localhost') ||
        uri.host == '127.0.0.1' || uri.host == '::1') {
      if (mounted) setState(() => _storageNotice = 'تم رفض رابط خبر غير آمن.');
      return;
    }
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && mounted) {
      setState(() => _storageNotice = 'تعذر فتح موقع الخبر.');
    }
  }

  Future<void> _persistConversation() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = await prefs.setString(_storageKey, jsonEncode({
        'schemaVersion': _schemaVersion,
        'messages': _messages.map((message) => message.toJson()).toList(),
      }));
      if (!saved) throw StateError('Local conversation write failed');
    } catch (_) {
      if (mounted) {
        setState(() => _storageNotice =
            'تعذر تأكيد حفظ المحادثة على الجهاز. لا تحذف التطبيق قبل نسخ بياناتك.');
      }
    }
  }


  Future<void> _saveMessage() async {
    final value = _composer.text.trim();
    if (value.isEmpty) return;
    if (value.length > 5000) {
      setState(() => _storageNotice = 'الحد الأقصى للرسالة 5000 حرف.');
      return;
    }
    setState(() {
      _messages.add(_LocalMessage(text: value, createdAt: DateTime.now()));
      _composer.clear();
      _storageNotice = null;
    });
    await _persistConversation();
    if (_cloudSyncEnabled) await _syncConversation();
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator(color: gold));
    }
    return Column(
      children: [
        Expanded(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 18, 16, 12),
            children: [
              const _AssistantHeading(
                eyebrow: 'ZM AI ASSISTANT',
                title: 'مساعدك الذكي',
                subtitle: 'محادثة حقيقية عند إعداد الخادم وتسجيل الدخول.',
              ),
              _AssistantSurface(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Icon(Icons.info_outline, color: gold),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            'لا يتم إنشاء ردود وهمية. تُحفظ المحادثة محليًا، ويُرسل الطلب فقط عند تهيئة الخادم وتسجيل الدخول.',
                            style: const TextStyle(color: Colors.white70, fontSize: 12),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    const Divider(color: Colors.white12),
                    Row(
                      children: [
                        const Icon(Icons.cloud_outlined, color: gold, size: 18),
                        const SizedBox(width: 8),
                        const Expanded(
                          child: Text('حالة مزود الذكاء الاصطناعي',
                              style: TextStyle(fontWeight: FontWeight.w700)),
                        ),
                        if (_providerStatusLoading)
                          const SizedBox(
                            width: 15,
                            height: 15,
                            child: CircularProgressIndicator(strokeWidth: 2, color: gold),
                          )
                        else
                          Icon(
                            _providerStatus?['enabled'] == true &&
                                    _providerStatus?['configured'] == true
                                ? Icons.check_circle_outline
                                : Icons.info_outline,
                            color: _providerStatus?['enabled'] == true &&
                                    _providerStatus?['configured'] == true
                                ? Colors.greenAccent
                                : Colors.orangeAccent,
                            size: 18,
                          ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      _providerStatusLoading
                          ? 'جارٍ التحقق من إعداد الخادم...'
                          : _providerStatusMessage ??
                              (_providerStatus?['enabled'] != true
                                  ? 'المزود معطّل من كتالوج الخدمة.'
                                  : _providerStatus?['configured'] != true
                                      ? 'المزود مضاف، لكن الربط الفعلي غير مكتمل.'
                                      : 'المزود مضبوط على الخادم: ${_providerStatus?['model'] ?? 'موديل غير محدد'}'),
                      style: const TextStyle(color: Colors.white70, fontSize: 12),
                    ),
                    const SizedBox(height: 5),
                    const Text(
                      'قد تنطبق حصص المزود ورسومه وشروط استخدامه؛ لا يعني ظهوره هنا أنه مجاني أو غير محدود.',
                      style: TextStyle(color: Colors.orangeAccent, fontSize: 11),
                    ),
                    TextButton.icon(
                      onPressed: _providerStatusLoading ? null : _loadProviderStatus,
                      icon: const Icon(Icons.refresh, size: 16),
                      label: const Text('تحديث الحالة'),
                    ),
                  ],
                ),
              ),

              _AssistantSurface(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      value: _cloudSyncEnabled,
                      onChanged: _cloudSyncBusy ? null : _setCloudSyncEnabled,
                      activeThumbColor: gold,
                      title: const Text('مزامنة المحادثة سحابيًا',
                          style: TextStyle(fontWeight: FontWeight.w700)),
                      subtitle: const Text(
                        'المحادثات لا تُرفع إلى حسابك إلا بعد تفعيل هذا الخيار. يمكنك إيقاف المزامنة في أي وقت.',
                        style: TextStyle(color: Colors.white60, fontSize: 11),
                      ),
                    ),
                    if (_cloudSyncEnabled)
                      Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: TextButton.icon(
                          onPressed: _cloudSyncBusy ? null : _syncConversation,
                          icon: _cloudSyncBusy
                              ? const SizedBox(width: 14, height: 14,
                                  child: CircularProgressIndicator(strokeWidth: 2, color: gold))
                              : const Icon(Icons.cloud_sync_outlined, size: 17),
                          label: Text(_cloudSyncBusy ? 'جارٍ المزامنة...' : 'مزامنة الآن'),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 10),
              if (_storageNotice != null) ...[
                const SizedBox(height: 8),
                _AssistantSurface(
                  child: Text(_storageNotice!,
                      style: const TextStyle(color: Colors.orangeAccent, fontSize: 12)),
                ),
              ],
              const SizedBox(height: 12),
              if (_messages.isEmpty)
                const _AssistantSurface(
                  child: Column(
                    children: [
                      Icon(Icons.forum_outlined, color: gold, size: 38),
                      SizedBox(height: 8),
                      Text('ابدأ محادثتك'),
                      SizedBox(height: 5),
                      Text(
                        'اكتب رسالتك، ثم أرسلها إلى النموذج بعد تسجيل الدخول وإعداد الاتصال.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Colors.white54, fontSize: 12),
                      ),
                    ],
                  ),
                )
              else
                ..._messages.map((message) => Align(
                  alignment: message.isAssistant ? AlignmentDirectional.centerStart : AlignmentDirectional.centerEnd,
                  child: Container(
                    constraints: const BoxConstraints(maxWidth: 340),
                    margin: const EdgeInsets.only(bottom: 9),
                    padding: const EdgeInsets.all(13),
                    decoration: BoxDecoration(
                      color: message.isAssistant ? const Color(0xFF202A25) : const Color(0xFF29251D),
                      border: Border.all(color: gold.withValues(alpha: .35)),
                      borderRadius: BorderRadius.circular(15),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(message.text),
                        const SizedBox(height: 5),
                        Text(message.isAssistant ? (message.attribution ?? 'ZM AI') : 'رسالتك',
                            style: const TextStyle(color: gold, fontSize: 10)),
                      ],
                    ),
                  ),
                )),
              if (_webResults.isNotEmpty) ...[
                const _AssistantSurface(
                  child: Row(
                    children: [
                      Icon(Icons.public, color: gold),
                      SizedBox(width: 8),
                      Expanded(child: Text('نتائج بحث الويب العام — Tavily',
                          style: TextStyle(fontWeight: FontWeight.w700))),
                    ],
                  ),
                ),
                ..._webResults.map((result) => _AssistantSurface(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(result['title']?.toString() ?? 'نتيجة بدون عنوان',
                          style: const TextStyle(fontWeight: FontWeight.w700, color: gold)),
                      const SizedBox(height: 6),
                      Text(result['snippet']?.toString() ?? '',
                          style: const TextStyle(color: Colors.white70, fontSize: 12)),
                      const SizedBox(height: 5),
                      TextButton.icon(
                        onPressed: result['url'] is String
                            ? () => _openResearchSource(result['url'] as String)
                            : null,
                        icon: const Icon(Icons.open_in_new, size: 16),
                        label: const Text('فتح صفحة الويب'),
                      ),
                    ],
                  ),
                )),
              ],
              if (_researchResults.isNotEmpty) ...[
                const _AssistantSurface(
                  child: Row(
                    children: [
                      Icon(Icons.travel_explore, color: gold),
                      SizedBox(width: 8),
                      Expanded(child: Text('نتائج مرجعية — ويكيبيديا',
                          style: TextStyle(fontWeight: FontWeight.w700))),
                    ],
                  ),
                ),
                ..._researchResults.map((result) => _AssistantSurface(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(result['title']?.toString() ?? 'مصدر بدون عنوان',
                          style: const TextStyle(fontWeight: FontWeight.w700, color: gold)),
                      const SizedBox(height: 6),
                      Text(result['snippet']?.toString() ?? '',
                          style: const TextStyle(color: Colors.white70, fontSize: 12)),
                      const SizedBox(height: 5),
                      TextButton.icon(
                        onPressed: result['url'] is String
                            ? () => _openResearchSource(result['url'] as String)
                            : null,
                        icon: const Icon(Icons.open_in_new, size: 16),
                        label: const Text('فتح المصدر الأصلي'),
                      ),
                    ],
                  ),
                )),
              ],
              if (_newsResults.isNotEmpty) ...[
                const _AssistantSurface(
                  child: Row(
                    children: [
                      Icon(Icons.newspaper_outlined, color: gold),
                      SizedBox(width: 8),
                      Expanded(child: Text('أخبار حديثة يرصدها GDELT',
                          style: TextStyle(fontWeight: FontWeight.w700))),
                    ],
                  ),
                ),
                ..._newsResults.map((result) => _AssistantSurface(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(result['title']?.toString() ?? 'خبر بدون عنوان',
                          style: const TextStyle(fontWeight: FontWeight.w700, color: gold)),
                      const SizedBox(height: 6),
                      if ((result['publisher']?.toString() ?? '').isNotEmpty)
                        Text('المصدر: ${result['publisher']}',
                            style: const TextStyle(color: Colors.white70, fontSize: 12)),
                      if ((result['publishedAt']?.toString() ?? '').isNotEmpty)
                        Text('تاريخ الرصد: ${result['publishedAt']}',
                            style: const TextStyle(color: Colors.white60, fontSize: 11)),
                      TextButton.icon(
                        onPressed: result['url'] is String
                            ? () => _openNewsSource(result['url'] as String)
                            : null,
                        icon: const Icon(Icons.open_in_new, size: 16),
                        label: const Text('فتح موقع الخبر'),
                      ),
                    ],
                  ),
                )),
              ],
              if (_academicResults.isNotEmpty) ...[
                const _AssistantSurface(
                  child: Row(
                    children: [
                      Icon(Icons.science_outlined, color: gold),
                      SizedBox(width: 8),
                      Expanded(child: Text('أبحاث وبيانات أكاديمية — Crossref وOpenAlex',
                          style: TextStyle(fontWeight: FontWeight.w700))),
                    ],
                  ),
                ),
                ..._academicResults.map((result) => _AssistantSurface(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(result['title']?.toString() ?? 'بحث بدون عنوان',
                          style: const TextStyle(fontWeight: FontWeight.w700, color: gold)),
                      const SizedBox(height: 6),
                      if ((result['author']?.toString() ?? '').isNotEmpty)
                        Text('المؤلفون: ${result['author']}',
                            style: const TextStyle(color: Colors.white70, fontSize: 12)),
                      if (result['year'] != null)
                        Text('سنة النشر: ${result['year']}',
                            style: const TextStyle(color: Colors.white60, fontSize: 11)),
                      if ((result['publisher']?.toString() ?? '').isNotEmpty)
                        Text('الناشر: ${result['publisher']}',
                            style: const TextStyle(color: Colors.white60, fontSize: 11)),
                      const SizedBox(height: 5),
                      Text('DOI: ${result['doi'] ?? 'غير متاح'}',
                          style: const TextStyle(color: Colors.white54, fontSize: 10)),
                      TextButton.icon(
                        onPressed: result['url'] is String
                            ? () => _openResearchSource(result['url'] as String)
                            : null,
                        icon: const Icon(Icons.open_in_new, size: 16),
                        label: const Text('فتح صفحة البحث / DOI'),
                      ),
                    ],
                  ),
                )),
              ],
              const SizedBox(height: 8),
            ],
          ),
        ),
        SafeArea(
          top: false,
          child: Container(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
            decoration: const BoxDecoration(
              color: Color(0xFF171717),
              border: Border(top: BorderSide(color: Colors.white12)),
            ),
            child: Column(
              children: [
                if (_researchMode)
                  const Padding(
                    padding: EdgeInsets.only(bottom: 8),
                    child: Row(
                      children: [
                        Icon(Icons.info_outline, color: gold, size: 16),
                        SizedBox(width: 7),
                        Expanded(
                          child: Text(
                            'بحث محدود: ويكيبيديا + أبحاث Crossref وOpenAlex + أخبار GDELT — لا يغطي كامل الإنترنت.',
                            style: TextStyle(color: Colors.orangeAccent, fontSize: 11),
                          ),
                        ),
                      ],
                    ),
                  ),
                TextField(
                  controller: _composer,
                  minLines: 1,
                  maxLines: 4,
                  maxLength: 5000,
                  textInputAction: TextInputAction.newline,
                  decoration: InputDecoration(
                    hintText: _researchMode ? 'ابحث في المقالات المرجعية والأبحاث الأكاديمية...' : 'اكتب رسالتك هنا...',
                    counterText: '',
                    filled: true,
                    fillColor: ink,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                ),
                const SizedBox(height: 7),
                Row(
                  children: [
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: _sending || _researchLoading
                            ? null
                            : (_researchMode ? _searchResearch : _sendMessage),
                        icon: _sending || _researchLoading
                            ? const SizedBox(
                                width: 17,
                                height: 17,
                                child: CircularProgressIndicator(strokeWidth: 2),
                              )
                            : Icon(_researchMode ? Icons.search_rounded : Icons.send_rounded),
                        label: Text(_sending
                            ? 'جاري الإرسال...'
                            : _researchLoading
                                ? 'جاري البحث...'
                                : _researchMode ? 'ابحث في المصادر العامة' : 'إرسال إلى ZM AI'),
                        style: FilledButton.styleFrom(
                          backgroundColor: gold,
                          foregroundColor: ink,
                        ),
                      ),
                    ),
                    const SizedBox(width: 4),
                    IconButton(
                      tooltip: _researchMode ? 'العودة إلى المحادثة' : 'بحث المصادر العامة المحدود',
                      onPressed: _sending || _researchLoading
                          ? null
                          : () => setState(() {
                                _researchMode = !_researchMode;
                                _storageNotice = _researchMode
                                    ? 'وضع البحث محدود بمصادر عامة وأكاديمية، ولا يغطي كامل الإنترنت.'
                                    : null;
                              }),
                      icon: Icon(Icons.travel_explore,
                          color: _researchMode ? gold : Colors.white70),
                    ),
                    IconButton(
                      tooltip: 'حفظ كمسودة محلية',
                      onPressed: _sending || _researchLoading ? null : _saveMessage,
                      icon: const Icon(Icons.save_outlined, color: gold),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _LocalMessage {
  _LocalMessage({required this.text, required this.createdAt, this.isAssistant = false, this.attribution});

  final String text;
  final DateTime createdAt;
  final bool isAssistant;
  final String? attribution;

  Map<String, dynamic> toCloudJson() => {
    'role': isAssistant ? 'assistant' : 'user',
    'content': text,
    'createdAt': createdAt.toIso8601String(),
    if (attribution != null) 'provider': attribution,
  };

  factory _LocalMessage.fromCloudJson(Map<String, dynamic> json) {
    return _LocalMessage(
      text: json['content'] is String ? json['content'] as String : '',
      createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ??
          DateTime.now(),
      isAssistant: json['role'] == 'assistant',
      attribution: json['provider'] is String ? json['provider'] as String : null,
    );
  }

  Map<String, dynamic> toJson() => {
    'text': text,
    'createdAt': createdAt.toIso8601String(),
    'isAssistant': isAssistant,
    if (attribution != null) 'attribution': attribution,
  };

  factory _LocalMessage.fromJson(Map<String, dynamic> json) {
    return _LocalMessage(
      text: json['text'] is String ? json['text'] as String : '',
      createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ??
          DateTime.fromMillisecondsSinceEpoch(0),
      isAssistant: json['isAssistant'] == true,
      attribution: json['attribution'] is String ? json['attribution'] as String : null,
    );
  }
}


class _AssistantHeading extends StatelessWidget {
  const _AssistantHeading({
    required this.eyebrow,
    required this.title,
    this.subtitle,
  });

  final String eyebrow;
  final String title;
  final String? subtitle;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 18),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(eyebrow, style: const TextStyle(
          color: gold, fontSize: 11, fontWeight: FontWeight.bold, letterSpacing: 1.2,
        )),
        const SizedBox(height: 4),
        Text(title, style: const TextStyle(fontSize: 25, fontWeight: FontWeight.w800)),
        if (subtitle != null) ...[
          const SizedBox(height: 5),
          Text(subtitle!, style: const TextStyle(color: Colors.white60, fontSize: 13)),
        ],
      ],
    ),
  );
}

class _AssistantSurface extends StatelessWidget {
  const _AssistantSurface({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => Card(
    color: const Color(0xFF1B1B1B),
    child: Padding(padding: const EdgeInsets.all(16), child: child),
  );
}
).hasMatch(host) || host.contains(':');
    if (uri == null || uri.scheme != 'https' || !uri.hasAuthority ||
        uri.host.isEmpty || uri.userInfo.isNotEmpty ||
        (uri.hasPort && uri.port != 443) || ipLiteral ||
        host == 'localhost' || host.endsWith('.localhost') ||
        host.endsWith('.local') || host.endsWith('.internal')) {
      if (mounted) setState(() => _storageNotice = 'تم رفض رابط مصدر غير موثوق.');
      return;
    }
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && mounted) {
      setState(() => _storageNotice = 'تعذر فتح المصدر.');
    }
  }

  Future<void> _openNewsSource(String value) async {
    final uri = Uri.tryParse(value);
    if (uri == null || uri.scheme != 'https' || !uri.hasAuthority ||
        uri.host.isEmpty || uri.userInfo.isNotEmpty ||
        uri.host == 'localhost' || uri.host.endsWith('.localhost') ||
        uri.host == '127.0.0.1' || uri.host == '::1') {
      if (mounted) setState(() => _storageNotice = 'تم رفض رابط خبر غير آمن.');
      return;
    }
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && mounted) {
      setState(() => _storageNotice = 'تعذر فتح موقع الخبر.');
    }
  }

  Future<void> _persistConversation() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = await prefs.setString(_storageKey, jsonEncode({
        'schemaVersion': _schemaVersion,
        'messages': _messages.map((message) => message.toJson()).toList(),
      }));
      if (!saved) throw StateError('Local conversation write failed');
    } catch (_) {
      if (mounted) {
        setState(() => _storageNotice =
            'تعذر تأكيد حفظ المحادثة على الجهاز. لا تحذف التطبيق قبل نسخ بياناتك.');
      }
    }
  }


  Future<void> _saveMessage() async {
    final value = _composer.text.trim();
    if (value.isEmpty) return;
    if (value.length > 5000) {
      setState(() => _storageNotice = 'الحد الأقصى للرسالة 5000 حرف.');
      return;
    }
    setState(() {
      _messages.add(_LocalMessage(text: value, createdAt: DateTime.now()));
      _composer.clear();
      _storageNotice = null;
    });
    await _persistConversation();
    if (_cloudSyncEnabled) await _syncConversation();
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator(color: gold));
    }
    return Column(
      children: [
        Expanded(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 18, 16, 12),
            children: [
              const _AssistantHeading(
                eyebrow: 'ZM AI ASSISTANT',
                title: 'مساعدك الذكي',
                subtitle: 'محادثة حقيقية عند إعداد الخادم وتسجيل الدخول.',
              ),
              _AssistantSurface(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Icon(Icons.info_outline, color: gold),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            'لا يتم إنشاء ردود وهمية. تُحفظ المحادثة محليًا، ويُرسل الطلب فقط عند تهيئة الخادم وتسجيل الدخول.',
                            style: const TextStyle(color: Colors.white70, fontSize: 12),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    const Divider(color: Colors.white12),
                    Row(
                      children: [
                        const Icon(Icons.cloud_outlined, color: gold, size: 18),
                        const SizedBox(width: 8),
                        const Expanded(
                          child: Text('حالة مزود الذكاء الاصطناعي',
                              style: TextStyle(fontWeight: FontWeight.w700)),
                        ),
                        if (_providerStatusLoading)
                          const SizedBox(
                            width: 15,
                            height: 15,
                            child: CircularProgressIndicator(strokeWidth: 2, color: gold),
                          )
                        else
                          Icon(
                            _providerStatus?['enabled'] == true &&
                                    _providerStatus?['configured'] == true
                                ? Icons.check_circle_outline
                                : Icons.info_outline,
                            color: _providerStatus?['enabled'] == true &&
                                    _providerStatus?['configured'] == true
                                ? Colors.greenAccent
                                : Colors.orangeAccent,
                            size: 18,
                          ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      _providerStatusLoading
                          ? 'جارٍ التحقق من إعداد الخادم...'
                          : _providerStatusMessage ??
                              (_providerStatus?['enabled'] != true
                                  ? 'المزود معطّل من كتالوج الخدمة.'
                                  : _providerStatus?['configured'] != true
                                      ? 'المزود مضاف، لكن الربط الفعلي غير مكتمل.'
                                      : 'المزود مضبوط على الخادم: ${_providerStatus?['model'] ?? 'موديل غير محدد'}'),
                      style: const TextStyle(color: Colors.white70, fontSize: 12),
                    ),
                    const SizedBox(height: 5),
                    const Text(
                      'قد تنطبق حصص المزود ورسومه وشروط استخدامه؛ لا يعني ظهوره هنا أنه مجاني أو غير محدود.',
                      style: TextStyle(color: Colors.orangeAccent, fontSize: 11),
                    ),
                    TextButton.icon(
                      onPressed: _providerStatusLoading ? null : _loadProviderStatus,
                      icon: const Icon(Icons.refresh, size: 16),
                      label: const Text('تحديث الحالة'),
                    ),
                  ],
                ),
              ),

              _AssistantSurface(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      value: _cloudSyncEnabled,
                      onChanged: _cloudSyncBusy ? null : _setCloudSyncEnabled,
                      activeThumbColor: gold,
                      title: const Text('مزامنة المحادثة سحابيًا',
                          style: TextStyle(fontWeight: FontWeight.w700)),
                      subtitle: const Text(
                        'المحادثات لا تُرفع إلى حسابك إلا بعد تفعيل هذا الخيار. يمكنك إيقاف المزامنة في أي وقت.',
                        style: TextStyle(color: Colors.white60, fontSize: 11),
                      ),
                    ),
                    if (_cloudSyncEnabled)
                      Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: TextButton.icon(
                          onPressed: _cloudSyncBusy ? null : _syncConversation,
                          icon: _cloudSyncBusy
                              ? const SizedBox(width: 14, height: 14,
                                  child: CircularProgressIndicator(strokeWidth: 2, color: gold))
                              : const Icon(Icons.cloud_sync_outlined, size: 17),
                          label: Text(_cloudSyncBusy ? 'جارٍ المزامنة...' : 'مزامنة الآن'),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 10),
              if (_storageNotice != null) ...[
                const SizedBox(height: 8),
                _AssistantSurface(
                  child: Text(_storageNotice!,
                      style: const TextStyle(color: Colors.orangeAccent, fontSize: 12)),
                ),
              ],
              const SizedBox(height: 12),
              if (_messages.isEmpty)
                const _AssistantSurface(
                  child: Column(
                    children: [
                      Icon(Icons.forum_outlined, color: gold, size: 38),
                      SizedBox(height: 8),
                      Text('ابدأ محادثتك'),
                      SizedBox(height: 5),
                      Text(
                        'اكتب رسالتك، ثم أرسلها إلى النموذج بعد تسجيل الدخول وإعداد الاتصال.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Colors.white54, fontSize: 12),
                      ),
                    ],
                  ),
                )
              else
                ..._messages.map((message) => Align(
                  alignment: message.isAssistant ? AlignmentDirectional.centerStart : AlignmentDirectional.centerEnd,
                  child: Container(
                    constraints: const BoxConstraints(maxWidth: 340),
                    margin: const EdgeInsets.only(bottom: 9),
                    padding: const EdgeInsets.all(13),
                    decoration: BoxDecoration(
                      color: message.isAssistant ? const Color(0xFF202A25) : const Color(0xFF29251D),
                      border: Border.all(color: gold.withValues(alpha: .35)),
                      borderRadius: BorderRadius.circular(15),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(message.text),
                        const SizedBox(height: 5),
                        Text(message.isAssistant ? (message.attribution ?? 'ZM AI') : 'رسالتك',
                            style: const TextStyle(color: gold, fontSize: 10)),
                      ],
                    ),
                  ),
                )),
              if (_researchResults.isNotEmpty) ...[
                const _AssistantSurface(
                  child: Row(
                    children: [
                      Icon(Icons.travel_explore, color: gold),
                      SizedBox(width: 8),
                      Expanded(child: Text('نتائج مرجعية — ويكيبيديا',
                          style: TextStyle(fontWeight: FontWeight.w700))),
                    ],
                  ),
                ),
                ..._researchResults.map((result) => _AssistantSurface(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(result['title']?.toString() ?? 'مصدر بدون عنوان',
                          style: const TextStyle(fontWeight: FontWeight.w700, color: gold)),
                      const SizedBox(height: 6),
                      Text(result['snippet']?.toString() ?? '',
                          style: const TextStyle(color: Colors.white70, fontSize: 12)),
                      const SizedBox(height: 5),
                      TextButton.icon(
                        onPressed: result['url'] is String
                            ? () => _openResearchSource(result['url'] as String)
                            : null,
                        icon: const Icon(Icons.open_in_new, size: 16),
                        label: const Text('فتح المصدر الأصلي'),
                      ),
                    ],
                  ),
                )),
              ],
              if (_newsResults.isNotEmpty) ...[
                const _AssistantSurface(
                  child: Row(
                    children: [
                      Icon(Icons.newspaper_outlined, color: gold),
                      SizedBox(width: 8),
                      Expanded(child: Text('أخبار حديثة يرصدها GDELT',
                          style: TextStyle(fontWeight: FontWeight.w700))),
                    ],
                  ),
                ),
                ..._newsResults.map((result) => _AssistantSurface(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(result['title']?.toString() ?? 'خبر بدون عنوان',
                          style: const TextStyle(fontWeight: FontWeight.w700, color: gold)),
                      const SizedBox(height: 6),
                      if ((result['publisher']?.toString() ?? '').isNotEmpty)
                        Text('المصدر: ${result['publisher']}',
                            style: const TextStyle(color: Colors.white70, fontSize: 12)),
                      if ((result['publishedAt']?.toString() ?? '').isNotEmpty)
                        Text('تاريخ الرصد: ${result['publishedAt']}',
                            style: const TextStyle(color: Colors.white60, fontSize: 11)),
                      TextButton.icon(
                        onPressed: result['url'] is String
                            ? () => _openNewsSource(result['url'] as String)
                            : null,
                        icon: const Icon(Icons.open_in_new, size: 16),
                        label: const Text('فتح موقع الخبر'),
                      ),
                    ],
                  ),
                )),
              ],
              if (_academicResults.isNotEmpty) ...[
                const _AssistantSurface(
                  child: Row(
                    children: [
                      Icon(Icons.science_outlined, color: gold),
                      SizedBox(width: 8),
                      Expanded(child: Text('أبحاث وبيانات أكاديمية — Crossref وOpenAlex',
                          style: TextStyle(fontWeight: FontWeight.w700))),
                    ],
                  ),
                ),
                ..._academicResults.map((result) => _AssistantSurface(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(result['title']?.toString() ?? 'بحث بدون عنوان',
                          style: const TextStyle(fontWeight: FontWeight.w700, color: gold)),
                      const SizedBox(height: 6),
                      if ((result['author']?.toString() ?? '').isNotEmpty)
                        Text('المؤلفون: ${result['author']}',
                            style: const TextStyle(color: Colors.white70, fontSize: 12)),
                      if (result['year'] != null)
                        Text('سنة النشر: ${result['year']}',
                            style: const TextStyle(color: Colors.white60, fontSize: 11)),
                      if ((result['publisher']?.toString() ?? '').isNotEmpty)
                        Text('الناشر: ${result['publisher']}',
                            style: const TextStyle(color: Colors.white60, fontSize: 11)),
                      const SizedBox(height: 5),
                      Text('DOI: ${result['doi'] ?? 'غير متاح'}',
                          style: const TextStyle(color: Colors.white54, fontSize: 10)),
                      TextButton.icon(
                        onPressed: result['url'] is String
                            ? () => _openResearchSource(result['url'] as String)
                            : null,
                        icon: const Icon(Icons.open_in_new, size: 16),
                        label: const Text('فتح صفحة البحث / DOI'),
                      ),
                    ],
                  ),
                )),
              ],
              const SizedBox(height: 8),
            ],
          ),
        ),
        SafeArea(
          top: false,
          child: Container(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
            decoration: const BoxDecoration(
              color: Color(0xFF171717),
              border: Border(top: BorderSide(color: Colors.white12)),
            ),
            child: Column(
              children: [
                if (_researchMode)
                  const Padding(
                    padding: EdgeInsets.only(bottom: 8),
                    child: Row(
                      children: [
                        Icon(Icons.info_outline, color: gold, size: 16),
                        SizedBox(width: 7),
                        Expanded(
                          child: Text(
                            'بحث محدود: ويكيبيديا + أبحاث Crossref وOpenAlex + أخبار GDELT — لا يغطي كامل الإنترنت.',
                            style: TextStyle(color: Colors.orangeAccent, fontSize: 11),
                          ),
                        ),
                      ],
                    ),
                  ),
                TextField(
                  controller: _composer,
                  minLines: 1,
                  maxLines: 4,
                  maxLength: 5000,
                  textInputAction: TextInputAction.newline,
                  decoration: InputDecoration(
                    hintText: _researchMode ? 'ابحث في المقالات المرجعية والأبحاث الأكاديمية...' : 'اكتب رسالتك هنا...',
                    counterText: '',
                    filled: true,
                    fillColor: ink,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                ),
                const SizedBox(height: 7),
                Row(
                  children: [
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: _sending || _researchLoading
                            ? null
                            : (_researchMode ? _searchResearch : _sendMessage),
                        icon: _sending || _researchLoading
                            ? const SizedBox(
                                width: 17,
                                height: 17,
                                child: CircularProgressIndicator(strokeWidth: 2),
                              )
                            : Icon(_researchMode ? Icons.search_rounded : Icons.send_rounded),
                        label: Text(_sending
                            ? 'جاري الإرسال...'
                            : _researchLoading
                                ? 'جاري البحث...'
                                : _researchMode ? 'ابحث في المصادر العامة' : 'إرسال إلى ZM AI'),
                        style: FilledButton.styleFrom(
                          backgroundColor: gold,
                          foregroundColor: ink,
                        ),
                      ),
                    ),
                    const SizedBox(width: 4),
                    IconButton(
                      tooltip: _researchMode ? 'العودة إلى المحادثة' : 'بحث المصادر العامة المحدود',
                      onPressed: _sending || _researchLoading
                          ? null
                          : () => setState(() {
                                _researchMode = !_researchMode;
                                _storageNotice = _researchMode
                                    ? 'وضع البحث محدود بمصادر عامة وأكاديمية، ولا يغطي كامل الإنترنت.'
                                    : null;
                              }),
                      icon: Icon(Icons.travel_explore,
                          color: _researchMode ? gold : Colors.white70),
                    ),
                    IconButton(
                      tooltip: 'حفظ كمسودة محلية',
                      onPressed: _sending || _researchLoading ? null : _saveMessage,
                      icon: const Icon(Icons.save_outlined, color: gold),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _LocalMessage {
  _LocalMessage({required this.text, required this.createdAt, this.isAssistant = false, this.attribution});

  final String text;
  final DateTime createdAt;
  final bool isAssistant;
  final String? attribution;

  Map<String, dynamic> toCloudJson() => {
    'role': isAssistant ? 'assistant' : 'user',
    'content': text,
    'createdAt': createdAt.toIso8601String(),
    if (attribution != null) 'provider': attribution,
  };

  factory _LocalMessage.fromCloudJson(Map<String, dynamic> json) {
    return _LocalMessage(
      text: json['content'] is String ? json['content'] as String : '',
      createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ??
          DateTime.now(),
      isAssistant: json['role'] == 'assistant',
      attribution: json['provider'] is String ? json['provider'] as String : null,
    );
  }

  Map<String, dynamic> toJson() => {
    'text': text,
    'createdAt': createdAt.toIso8601String(),
    'isAssistant': isAssistant,
    if (attribution != null) 'attribution': attribution,
  };

  factory _LocalMessage.fromJson(Map<String, dynamic> json) {
    return _LocalMessage(
      text: json['text'] is String ? json['text'] as String : '',
      createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ??
          DateTime.fromMillisecondsSinceEpoch(0),
      isAssistant: json['isAssistant'] == true,
      attribution: json['attribution'] is String ? json['attribution'] as String : null,
    );
  }
}


class _AssistantHeading extends StatelessWidget {
  const _AssistantHeading({
    required this.eyebrow,
    required this.title,
    this.subtitle,
  });

  final String eyebrow;
  final String title;
  final String? subtitle;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 18),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(eyebrow, style: const TextStyle(
          color: gold, fontSize: 11, fontWeight: FontWeight.bold, letterSpacing: 1.2,
        )),
        const SizedBox(height: 4),
        Text(title, style: const TextStyle(fontSize: 25, fontWeight: FontWeight.w800)),
        if (subtitle != null) ...[
          const SizedBox(height: 5),
          Text(subtitle!, style: const TextStyle(color: Colors.white60, fontSize: 13)),
        ],
      ],
    ),
  );
}

class _AssistantSurface extends StatelessWidget {
  const _AssistantSurface({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => Card(
    color: const Color(0xFF1B1B1B),
    child: Padding(padding: const EdgeInsets.all(16), child: child),
  );
}
