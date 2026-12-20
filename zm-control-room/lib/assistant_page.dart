// ignore_for_file: deprecated_member_use

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'api_client.dart';
import 'plain_text.dart';
import 'attachment_sheet.dart';
import 'attachments.dart';
import 'ids.dart';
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
  // عام writes an answer; برمجة writes code in fenced blocks the bubble renders
  // as code. Same assistant, same permissions, same providers.
  String _mode = 'general';
  String? _notice;
  String? _conversationId;
  ZmAttachment? _attachment;
  bool _reading = false;
  // Titles of the stored material the last answer actually used, so the user
  // can see the memory working instead of taking it on trust.
  List<String> _memoryTitles = [];
  bool _exporting = false;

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
              'content': withoutMarkdownKeepingCode(item['content'] as String),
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

  /// Save the last answer as a PDF and hand it to the share sheet.
  ///
  /// The answer is drawn by Flutter itself into a picture first, so Arabic comes
  /// out joined and in the right order; the PDF then carries that page image.
  Future<void> _exportPdf() async {
    if (_exporting) return;
    String? answer;
    for (var index = _messages.length - 1; index >= 0; index -= 1) {
      if (_messages[index]['role'] == 'assistant') {
        answer = _messages[index]['content'];
        break;
      }
    }
    if (answer == null || answer.trim().isEmpty) return;
    setState(() => _exporting = true);
    OverlayEntry? entry;
    try {
      final key = GlobalKey();
      entry = OverlayEntry(
        builder: (_) => Positioned(
          left: -4000,
          top: 0,
          child: Material(
            color: const Color(0xFFFFFFFF),
            child: SizedBox(
              width: 700,
              child: RepaintBoundary(
                key: key,
                child: Padding(
                  padding: const EdgeInsets.all(28),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('ZM AI',
                          style: TextStyle(color: Color(0xFF0A76B8), fontSize: 13, fontWeight: FontWeight.w700)),
                      const SizedBox(height: 10),
                      Text(answer ?? '',
                          style: const TextStyle(color: Color(0xFF0B1C27), fontSize: 16, height: 1.7)),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      Overlay.of(context, rootOverlay: true).insert(entry);
      await Future<void>.delayed(const Duration(milliseconds: 140));
      final boundary = key.currentContext?.findRenderObject() as RenderRepaintBoundary?;
      final picture = await boundary?.toImage(pixelRatio: 2);
      if (picture == null) throw StateError('no picture');
      final data = await picture.toByteData(format: ui.ImageByteFormat.rawRgba);
      if (data == null) throw StateError('no bytes');
      final pdfBytes = _imageOnlyPdf(data.buffer.asUint8List(), picture.width, picture.height);
      final directory = await getTemporaryDirectory();
      final file = File('${directory.path}/zm-ai-answer.pdf');
      await file.writeAsBytes(pdfBytes);
      await Share.shareXFiles([XFile(file.path)], text: 'من ZM AI');
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تعذر حفظ الرد. جرّب تاني.'), behavior: SnackBarBehavior.floating),
      );
    } finally {
      entry?.remove();
      if (mounted) setState(() => _exporting = false);
    }
  }


  /// A one-page PDF holding one picture.
  ///
  /// Written by hand because the answer is drawn by Flutter first: that is what
  /// keeps Arabic joined and right-to-left. No font, no shaping, no PDF library.
  Uint8List _imageOnlyPdf(Uint8List rgba, int width, int height) {
    final rgb = Uint8List(width * height * 3);
    var target = 0;
    for (var source = 0; source + 3 < rgba.length; source += 4) {
      rgb[target++] = rgba[source];
      rgb[target++] = rgba[source + 1];
      rgb[target++] = rgba[source + 2];
    }
    final compressed = ZLibCodec(level: 9).encode(rgb);
    final pageWidth = (width / 2).toStringAsFixed(2);
    final pageHeight = (height / 2).toStringAsFixed(2);
    final content = 'q $pageWidth 0 0 $pageHeight 0 0 cm /Im0 Do Q';

    final objects = <String>[
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 $pageWidth $pageHeight] '
          '/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>',
      '<< /Length ${content.length} >>\nstream\n$content\nendstream',
      '',
    ];

    final builder = BytesBuilder();
    builder.add(ascii.encode('%PDF-1.4\n'));
    final offsets = <int>[];
    for (var index = 0; index < objects.length; index += 1) {
      offsets.add(builder.length);
      if (index == 4) {
        // The image: its dictionary, then the compressed samples, then the end.
        builder.add(ascii.encode(
            '5 0 obj\n<< /Type /XObject /Subtype /Image /Width $width /Height $height '
            '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode '
            '/Length ${compressed.length} >>\nstream\n'));
        builder.add(compressed);
        builder.add(ascii.encode('\nendstream\nendobj\n'));
      } else {
        builder.add(ascii.encode('${index + 1} 0 obj\n${objects[index]}\nendobj\n'));
      }
    }
    final xrefOffset = builder.length;
    final xref = StringBuffer('xref\n0 ${objects.length + 1}\n0000000000 65535 f \n');
    for (final offset in offsets) {
      xref.write('${offset.toString().padLeft(10, '0')} 00000 n \n');
    }
    builder.add(ascii.encode(xref.toString()));
    builder.add(ascii.encode(
        'trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n$xrefOffset\n%%EOF\n'));
    return builder.toBytes();
  }

  /// Attach a photo or a document. The sheet is the only place the user is
  /// asked anything, and every label stays plain Arabic.
  Future<void> _attach() async {
    if (_sending || _reading) return;
    setState(() => _reading = true);
    try {
      final picked = await pickAttachment(context, allowPhotos: false);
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
      _memoryTitles = [];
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
      if (attachment != null && attachment.needsServerRead) {
        final result = await _api.askAboutPdf(
          pdf: attachment.base64Image!,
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
      // The server writes code answers whole rather than piece by piece, because
      // a half-written fenced block reads as noise. So code mode asks for the
      // finished answer and shows a spinner while it is written.
      if (_mode == 'code') {
        setState(() {
          _messages.add({'role': 'assistant', 'content': ''});
        });
        final result = await _api.sendChat(payload, mode: 'code');
        final codeAnswer = result['output'];
        if (codeAnswer is! String || codeAnswer.trim().isEmpty) {
          throw const ZmApiException('empty');
        }
        if (!mounted) return;
        final used = result['memoryUsed'];
        setState(() {
          _messages[_messages.length - 1] = {
            'role': 'assistant',
            'content': withoutMarkdownKeepingCode(codeAnswer.trim()),
          };
          _memoryTitles = used is List
              ? used
                  .whereType<Map>()
                  .map((row) => (row['title'] ?? '').toString())
                  .where((title) => title.isNotEmpty)
                  .toList()
              : <String>[];
          _sending = false;
        });
        _persist();
        return;
      }
      // The answer is written into its bubble as it arrives, so the first words
      // show up straight away instead of a spinner that waits for the whole reply.
      setState(() {
        _messages.add({'role': 'assistant', 'content': ''});
      });
      final answer = StringBuffer();
      await for (final piece in _api.streamChat(
        payload,
        mode: _mode,
        onMemory: (used) {
          if (!mounted) return;
          setState(() {
            _memoryTitles = used
                .map((row) => (row['title'] ?? '').toString())
                .where((title) => title.isNotEmpty)
                .toList();
          });
        },
      )) {
        answer.write(piece);
        if (!mounted) return;
        setState(() {
          _messages[_messages.length - 1] = {
            'role': 'assistant',
            'content': withoutMarkdownKeepingCode(answer.toString()),
          };
        });
      }
      if (answer.toString().trim().isEmpty) {
        throw const ZmApiException('empty');
      }
      if (!mounted) return;
      setState(() {
        _messages[_messages.length - 1] = {
          'role': 'assistant',
          'content': withoutMarkdownKeepingCode(answer.toString().trim()),
        };
        _sending = false;
      });
      _persist();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _sending = false;
        // Drop a half-written answer first, then the question, so the user gets
        // their words back in the composer instead of a broken bubble.
        while (_messages.isNotEmpty && _messages.last['role'] == 'assistant') {
          _messages.removeLast();
        }
        if (_messages.isNotEmpty) _messages.removeLast();
        _composer.text = text;
        _notice = _plainError(error);
      });
    }
  }

  Future<void> _persist() async {
    if (!_api.isConfigured || _messages.isEmpty) return;
    try {
      final id = _conversationId ?? newUuidV4();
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

  /// Start a fresh chat. The one on screen is already saved, so nothing is lost.
  void _newChat() {
    setState(() {
      _messages.clear();
      _conversationId = null;
      _notice = null;
      _attachment = null;
      _memoryTitles = [];
    });
    _loadRecent();
  }

  Future<void> _deleteConversation(String id) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('تمسح المحادثة دي؟'),
        content: const Text('هتتشال من حسابك على السيرفر.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('لا'),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('امسح'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await _api.deleteConversation(id);
    } catch (_) {
      if (!mounted) return;
      setState(() => _notice = 'مقدرتش أمسح المحادثة. جرّب تاني.');
      return;
    }
    if (!mounted) return;
    if (_conversationId == id) {
      _messages.clear();
      _conversationId = null;
    }
    _loadRecent();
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
                    final message = _messages[index];
                    final isLastAnswer = index == _messages.length - 1 &&
                        message['role'] == 'assistant' &&
                        _notice == null;
                    if (!isLastAnswer) return _bubble(message);
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        _bubble(message),
                        if (_memoryTitles.isNotEmpty)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 2, right: 4, left: 4),
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Icon(Icons.psychology_outlined,
                                    size: 15, color: ZmColors.brand),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    'من اللي فاكره: ${_memoryTitles.join('، ')}',
                                    style: TextStyle(
                                        color: ZmColors.muted,
                                        fontSize: ZmType.micro,
                                        height: 1.5),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        Padding(
                          padding: const EdgeInsets.only(bottom: 12),
                          child: TextButton.icon(
                            onPressed: _exporting ? null : _exportPdf,
                            icon: Icon(Icons.picture_as_pdf_outlined,
                                size: 18, color: ZmColors.brand),
                            label: const Text('احفظ الرد كـ PDF'),
                          ),
                        ),
                      ],
                    );
                  },
                )
              : _emptyState(),
        ),
        if (_sending) const LinearProgressIndicator(minHeight: 2),
        _composerBar(),
      ],
    );
  }

  /// A plain answer is one paragraph of text. A code answer may hold fenced
  /// blocks, and those are shown in a monospace block that scrolls sideways
  /// rather than a wrapped paragraph that breaks the indentation.
  List<Widget> _bubbleBody(String content) {
    if (!content.contains('```')) {
      return [Text(content, style: TextStyle(color: ZmColors.text, fontSize: ZmType.body))];
    }
    final parts = content.split('```');
    final widgets = <Widget>[];
    for (var index = 0; index < parts.length; index += 1) {
      final part = parts[index];
      if (part.trim().isEmpty) continue;
      if (index.isOdd) {
        var code = part;
        final newline = code.indexOf('\n');
        if (newline >= 0) code = code.substring(newline + 1);
        if (code.trim().isEmpty) continue;
        widgets.add(Container(
          width: double.infinity,
          margin: const EdgeInsets.symmetric(vertical: 6),
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: ZmColors.base,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: ZmColors.hairline),
          ),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Text(
              code.trimRight(),
              style: TextStyle(
                fontFamily: 'monospace',
                fontSize: ZmType.meta,
                height: 1.45,
                color: ZmColors.text,
              ),
            ),
          ),
        ));
      } else {
        widgets.add(Padding(
          padding: const EdgeInsets.symmetric(vertical: 2),
          child: Text(part.trim(), style: TextStyle(color: ZmColors.text, fontSize: ZmType.body)),
        ));
      }
    }
    if (widgets.isEmpty) {
      return [Text(content, style: TextStyle(color: ZmColors.text, fontSize: ZmType.body))];
    }
    return widgets;
  }

  Widget _modeBar() => Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
        child: Row(
          children: [
            _modeChip('عام', 'general'),
            const SizedBox(width: 8),
            _modeChip('برمجة', 'code'),
          ],
        ),
      );

  Widget _modeChip(String label, String value) {
    final selected = _mode == value;
    return ChoiceChip(
      label: Text(label,
          style: TextStyle(
              fontSize: ZmType.meta, color: selected ? Colors.white : ZmColors.text)),
      selected: selected,
      onSelected: (_) => setState(() => _mode = value),
      selectedColor: ZmColors.brand,
      backgroundColor: ZmColors.base,
      side: BorderSide(color: ZmColors.hairline),
      showCheckmark: false,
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
              ..._bubbleBody(message['content'] ?? ''),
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
              onLongPress: () => _deleteConversation(item['id'].toString()),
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
          _modeBar(),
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
            // Only offered when there is something to clear, so a tap always does
            // something. A disabled icon here read as a broken button.
            if (_messages.isNotEmpty)
              IconButton(
                onPressed: _newChat,
                tooltip: 'محادثة جديدة',
                icon: Icon(Icons.add_comment_outlined, color: ZmColors.brand),
              ),
            // Says what it does. Pictures are hidden until a model reads them, so
            // a bare plus would promise photos it cannot deliver.
            Tooltip(
              message: 'إرفاق ملف PDF أو Word أو Excel',
              child: TextButton.icon(
                onPressed: (_sending || _reading) ? null : _attach,
                icon: _reading
                    ? SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2, color: ZmColors.brand),
                      )
                    : Icon(Icons.attach_file, size: 18, color: ZmColors.brand),
                label: Text('إرفاق ملف',
                    style: TextStyle(color: ZmColors.brand, fontSize: ZmType.meta)),
              ),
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
                  hintText: _mode == 'code' ? 'اكتب طلب البرمجة…' : 'اكتب سؤالك هنا…',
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
