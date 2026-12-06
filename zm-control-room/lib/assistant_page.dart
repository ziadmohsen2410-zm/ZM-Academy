// ignore_for_file: deprecated_member_use

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

const gold = Color(0xFFD6AD58);
const ink = Color(0xFF101010);

class AssistantPage extends StatefulWidget {
  const AssistantPage({super.key});

  @override
  State<AssistantPage> createState() => _AssistantPageState();
}

class _AssistantPageState extends State<AssistantPage> {
  static const _storageKey = 'zm_ai.assistant_conversation';
  static const _schemaVersion = 1;
  final _composer = TextEditingController();
  final List<_LocalMessage> _messages = [];
  bool _loading = true;
  String? _storageNotice;

  @override
  void initState() {
    super.initState();
    _loadConversation();
  }

  @override
  void dispose() {
    _composer.dispose();
    super.dispose();
  }

  Future<void> _loadConversation() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_storageKey);
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map<String, dynamic> &&
            decoded['schemaVersion'] == _schemaVersion &&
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
                subtitle: 'واجهة المحادثة الأساسية — جاهزة لربط مزود AI فعلي.',
              ),
              const _Assistant_AssistantSurface(
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(Icons.info_outline, color: gold),
                    SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'الاتصال بنموذج الذكاء الاصطناعي غير مفعّل بعد. الرسائل هنا تُحفظ محليًا فقط ولا يتم إرسالها أو توليد ردود وهمية.',
                        style: TextStyle(color: Colors.white70, fontSize: 12),
                      ),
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
                const _Assistant_AssistantSurface(
                  child: Column(
                    children: [
                      Icon(Icons.forum_outlined, color: gold, size: 38),
                      SizedBox(height: 8),
                      Text('ابدأ محادثتك'),
                      SizedBox(height: 5),
                      Text(
                        'اكتب رسالتك واحفظها كمسودة محلية إلى أن يتم توصيل مزود AI واختباره.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Colors.white54, fontSize: 12),
                      ),
                    ],
                  ),
                )
              else
                ..._messages.map((message) => Align(
                  alignment: AlignmentDirectional.centerEnd,
                  child: Container(
                    constraints: const BoxConstraints(maxWidth: 340),
                    margin: const EdgeInsets.only(bottom: 9),
                    padding: const EdgeInsets.all(13),
                    decoration: BoxDecoration(
                      color: const Color(0xFF29251D),
                      border: Border.all(color: gold.withValues(alpha: .35)),
                      borderRadius: BorderRadius.circular(15),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(message.text),
                        const SizedBox(height: 5),
                        const Text('مسودة محفوظة على هذا الجهاز',
                            style: TextStyle(color: gold, fontSize: 10)),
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
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    onPressed: _saveMessage,
                    icon: const Icon(Icons.save_outlined),
                    label: const Text('حفظ الرسالة محليًا'),
                    style: FilledButton.styleFrom(
                      backgroundColor: gold,
                      foregroundColor: ink,
                    ),
                  ),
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
  _LocalMessage({required this.text, required this.createdAt});

  final String text;
  final DateTime createdAt;

  Map<String, dynamic> toJson() => {
    'text': text,
    'createdAt': createdAt.toIso8601String(),
  };

  factory _LocalMessage.fromJson(Map<String, dynamic> json) {
    return _LocalMessage(
      text: json['text'] is String ? json['text'] as String : '',
      createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ??
          DateTime.fromMillisecondsSinceEpoch(0),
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
