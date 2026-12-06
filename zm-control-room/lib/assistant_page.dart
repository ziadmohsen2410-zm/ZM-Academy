// ignore_for_file: deprecated_member_use

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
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
  final _composer = TextEditingController();
  final List<_LocalMessage> _messages = [];
  final ZmApiClient _api = ZmApiClient();
  bool _sending = false;
  bool _loading = true;
  String? _storageNotice;
  Map<String, dynamic>? _providerStatus;
  bool _providerStatusLoading = true;
  String? _providerStatusMessage;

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
    try {
      final prefs = await SharedPreferences.getInstance();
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
    if (mounted) setState(() => _loading = false);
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
            'تعذر تأكيد حفظ الرسالة على الجهاز. لا تحذف التطبيق قبل نسخ بياناتك.');
      }
    }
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
                TextField(
                  controller: _composer,
                  minLines: 1,
                  maxLines: 4,
                  maxLength: 5000,
                  textInputAction: TextInputAction.newline,
                  decoration: InputDecoration(
                    hintText: 'اكتب رسالتك هنا...',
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
                        onPressed: _sending ? null : _sendMessage,
                        icon: _sending
                            ? const SizedBox(
                                width: 17,
                                height: 17,
                                child: CircularProgressIndicator(strokeWidth: 2),
                              )
                            : const Icon(Icons.send_rounded),
                        label: Text(_sending ? 'جاري الإرسال...' : 'إرسال إلى ZM AI'),
                        style: FilledButton.styleFrom(
                          backgroundColor: gold,
                          foregroundColor: ink,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    IconButton(
                      tooltip: 'حفظ كمسودة محلية',
                      onPressed: _sending ? null : _saveMessage,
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
