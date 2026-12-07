// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'api_client.dart';
import 'attachment_sheet.dart';
import 'attachments.dart';
import 'zm_theme.dart';

/// The ask tab: one input, bubbles, and the last few conversations.
class AssistantPage extends StatefulWidget {
  const AssistantPage({super.key});

  @override
  State<AssistantPage> createState() => _AssistantPageState();
}

class _AssistantPageState extends State<AssistantPage> {
  final ZmApiClient _api = ZmApiClient();
  final TextEditingController _composer = TextEditingController();
  final List<Map<String, String>> _messages = [];
  List<Map<String, dynamic>> _recent = [];
  bool _sending = false;
  String? _notice;
  String? _conversationId;
  ZmAttachment? _attachment;
  bool _reading = false;

  @override
  void initState() {
    super.initState();
    _loadRecent();
  }

  @override
  void dispose() {
    _composer.dispose();
    _api.dispose();
    super.dispose();
  }

  Future<void> _loadRecent() async {
    if (!_api.isConfigured) return;
    try {
      final list = await _api.conversations();
      if (!mounted) return;
      setState(() => _recent = list.take(5).toList());
    } catch (_) {
      // Recent conversations are a convenience; a failure here is not shown.
    }
  }

  String _plainError(Object error) {
    if (!_api.isConfigured) return 'محتاج نت الأول.';
    if (error is ZmApiException && error.statusCode == 401) return 'سجّل دخولك الأول.';
    return 'مش قادر أرد دلوقتي.';
  }

  Future<void> _openConversation(String id) async {
    try {
      final data = await _api.conversation(id);
      final stored = data['messages'];
      final loaded = <Map<String, String>>[];
      if (stored is List) {
        for (final item in stored) {
          if (item is Map && item['content'] is String) {
            loaded.add({
              'role': item['role'] == 'assistant' ? 'assistant' : 'user',
              'content': item['content'] as String,
            });
          }
        }
      }
      if (!mounted) return;
      setState(() {
        _messages
          ..clear()
          ..addAll(loaded);
        _conversationId = id;
        _notice = null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _notice = _plainError(error));
    }
  }

  /// Attach a photo or a document. The sheet is the only place the user is
  /// asked anything, and every label stays plain Arabic.
  Future<void> _attach() async {
    if (_sending || _reading) return;
    setState(() => _reading = true);
    try {
      final picked = await pickAttachment(context);
      if (!mounted) return;
      setState(() {
        _reading = false;
        if (picked != null) {
          _attachment = picked;
          _notice = picked.note;
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _reading = false;
        _notice = 'مقدرتش أفتح الملف ده.';
      });
    }
  }

  Future<void> _send() async {
    final text = _composer.text.trim();
    if (_sending) return;
    final attachment = _attachment;
    if (text.isEmpty && attachment == null) return;
    final label = attachment == null
        ? text
        : (text.isEmpty ? '📎 ${attachment.name}' : '$text\n📎 ${attachment.name}');
    setState(() {
      _messages.add({'role': 'user', 'content': label});
      _composer.clear();
      _attachment = null;
      _sending = true;
      _notice = null;
    });
    try {
      if (attachment != null && attachment.kind == ZmAttachmentKind.image &&
          attachment.base64Image != null) {
        final result = await _api.askAboutPhoto(
          image: attachment.base64Image!,
          question: text,
        );
        final answer = result['output'];
        if (answer is! String || answer.trim().isEmpty) {
          throw const ZmApiException('empty');
        }
        if (!mounted) return;
        setState(() {
          _messages.add({'role': 'assistant', 'content': answer.trim()});
          _sending = false;
        });
        _persist();
        return;
      }
      if (attachment != null && attachment.text != null) {
        final result = await _api.askAboutDocument(
          text: attachment.text!,
          name: attachment.name,
          question: text,
        );
        final answer = result['output'];
        if (answer is! String || answer.trim().isEmpty) {
          throw const ZmApiException('empty');
        }
        if (!mounted) return;
        setState(() {
          _messages.add({'role': 'assistant', 'content': answer.trim()});
          _sending = false;
        });
        _persist();
        return;
      }
      final payload = _messages
          .map((message) => {'role': message['role']!, 'content': message['content']!})
          .toList();
      final result = await _api.sendChat(payload);
      final answer = result['output'];
      if (answer is! String || answer.trim().isEmpty) {
        throw const ZmApiException('empty');
      }
      if (!mounted) return;
      setState(() {
        _messages.add({'role': 'assistant', 'content': answer.trim()});
        _sending = false;
      });
      _persist();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _sending = false;
        if (_messages.isNotEmpty) _messages.removeLast();
        _composer.text = text;
        _notice = _plainError(error);
      });
    }
  }

  Future<void> _persist() async {
    if (!_api.isConfigured || _messages.isEmpty) return;
    try {
      final id = _conversationId ?? 'conv-${DateTime.now().millisecondsSinceEpoch}';
      final first = _messages.first['content'] ?? '';
      await _api.saveConversation(
        id: id,
        title: first.length > 60 ? first.substring(0, 60) : first,
        messages: _messages
            .map((message) => {'role': message['role'], 'content': message['content']})
            .toList(),
      );
      if (!mounted) return;
      setState(() => _conversationId = id);
      _loadRecent();
    } catch (_) {
      // Saving is best effort; the conversation on screen is unaffected.
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasConversation = _messages.isNotEmpty;
    return Column(
      children: [
        Expanded(
          child: hasConversation
              ? ListView.builder(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
                  itemCount: _messages.length + (_notice == null ? 0 : 1),
                  itemBuilder: (context, index) {
                    if (index == _messages.length) return _errorCard();
                    return _bubble(_messages[index]);
                  },
                )
              : _emptyState(),
        ),
        if (_sending) const LinearProgressIndicator(minHeight: 2),
        _composerBar(),
      ],
    );
  }

  Widget _bubble(Map<String, String> message) {
    final isUser = message['role'] == 'user';
    return Align(
      alignment: AlignmentDirectional.centerEnd,
      child: GestureDetector(
        onLongPress: () {
          Clipboard.setData(ClipboardData(text: message['content'] ?? ''));
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('اتنسخ'), behavior: SnackBarBehavior.floating),
          );
        },
        child: Container(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.82),
          decoration: BoxDecoration(
            color: isUser ? ZmColors.bubbleUser : ZmColors.bubbleAgent,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: ZmColors.brand.withValues(alpha: .25)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (!isUser)
                Padding(
                  padding: EdgeInsets.only(bottom: 4),
                  child: Text('ZM AI',
                      style: TextStyle(color: ZmColors.brand, fontSize: ZmType.micro)),
                ),
              Text(message['content'] ?? '',
                  style: TextStyle(color: ZmColors.text, fontSize: ZmType.body)),
            ],
          ),
        ),
      ),
    );
  }

  Widget _errorCard() => Container(
        margin: const EdgeInsets.only(top: 4, bottom: 12),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: ZmColors.surfaceHi,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: ZmColors.fail.withValues(alpha: .5)),
        ),
        child: Row(
          children: [
            Expanded(
              child: Text(_notice ?? 'مش قادر أرد دلوقتي.',
                  style: TextStyle(color: ZmColors.text, fontSize: ZmType.meta)),
            ),
            TextButton(onPressed: _send, child: const Text('جرّب تاني')),
          ],
        ),
      );

  Widget _emptyState() {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 24, 16, 8),
      children: [
        Text('إزيك 👋',
            style: TextStyle(
                color: ZmColors.text, fontSize: ZmType.display, fontWeight: FontWeight.w700)),
        const SizedBox(height: 6),
        Text('اسألني أي حاجة.',
            style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
        const SizedBox(height: 24),
        Text('آخر محادثاتك',
            style: TextStyle(
                color: ZmColors.text, fontSize: ZmType.title, fontWeight: FontWeight.w700)),
        const SizedBox(height: 8),
        if (_recent.isEmpty)
          Text('لسه مفيش محادثات. اكتب سؤالك فوق وابدأ.',
              style: TextStyle(color: ZmColors.faint, fontSize: ZmType.meta))
        else
          for (final item in _recent)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(Icons.chat_bubble_outline, color: ZmColors.brand, size: 20),
              title: Text(
                (item['title'] ?? 'محادثة').toString(),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: ZmColors.text, fontSize: ZmType.body),
              ),
              subtitle: Text((item['updatedAt'] ?? '').toString(),
                  style: TextStyle(color: ZmColors.faint, fontSize: ZmType.micro)),
              onTap: () => _openConversation(item['id'].toString()),
            ),
      ],
    );
  }

  Widget _composerBar() {
    final attachment = _attachment;
    return SafeArea(
      top: false,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (attachment != null)
            AttachmentChip(
              attachment: attachment,
              onRemove: () => setState(() {
                _attachment = null;
                _notice = null;
              }),
            ),
          Padding(
        padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
        child: Row(
          children: [
            IconButton(
              onPressed: (_sending || _reading) ? null : _attach,
              tooltip: 'إرفاق',
              icon: _reading
                  ? SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2, color: ZmColors.brand),
                    )
                  : Icon(Icons.add_circle_outline, color: ZmColors.brand),
            ),
            Expanded(
              child: TextField(
                controller: _composer,
                minLines: 1,
                maxLines: 4,
                textInputAction: TextInputAction.send,
                onSubmitted: (_) => _send(),
                style: TextStyle(color: ZmColors.text, fontSize: ZmType.body),
                decoration: InputDecoration(
                  hintText: 'اكتب سؤالك هنا…',
                  hintStyle: TextStyle(color: ZmColors.hint, fontSize: ZmType.body),
                  filled: true,
                  fillColor: ZmColors.base,
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(24),
                    borderSide: BorderSide(color: ZmColors.hairline),
                  ),
                ),
              ),
            ),
            const SizedBox(width: 8),
            IconButton.filled(
              onPressed: _sending ? null : _send,
              icon: const Icon(Icons.send),
              tooltip: 'ابعت',
            ),
          ],
        ),
          ),
        ],
      ),
    );
  }
}
