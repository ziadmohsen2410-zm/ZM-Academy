// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'api_client.dart';
import 'plain_text.dart';
import 'attachment_sheet.dart';
import 'attachments.dart';
import 'zm_theme.dart';

/// Search tab: one question, an answer, and its sources.
class SearchPage extends StatefulWidget {
  const SearchPage({super.key});

  @override
  State<SearchPage> createState() => _SearchPageState();
}

class _SearchPageState extends State<SearchPage> {
  static const _examples = ['أسعار الذهب النهاردة', 'أخبار مصر', 'إزاي أتعلم إنجليزي'];
  final ZmApiClient _api = ZmApiClient();
  final TextEditingController _query = TextEditingController();
  bool _busy = false;
  String? _answer;
  String? _notice;
  List<Map<String, dynamic>> _sources = [];
  ZmAttachment? _attachment;
  bool _reading = false;

  @override
  void dispose() {
    _query.dispose();
    _api.dispose();
    super.dispose();
  }

  String _plainError(Object error) {
    if (!_api.isConfigured) return 'محتاج نت الأول.';
    if (error is ZmApiException && error.statusCode == 401) return 'سجّل دخولك الأول.';
    if (error is ZmApiException && error.statusCode == 429) return 'استنى شوية وجرّب تاني.';
    return 'مفيش نتايج واضحة. جرّب كلام تاني.';
  }

  /// Attach a photo or a document to search from.
  Future<void> _attach() async {
    if (_busy || _reading) return;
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

  /// Turn the attachment into a search query: the phone reads the file, the
  /// server turns it into one short line, and that line is what gets searched.
  Future<String?> _queryFromAttachment(ZmAttachment attachment, String asked) async {
    const instruction = 'لخّص المحتوى في سطر واحد قصير يصلح كسؤال بحث. اكتب السطر بس.';
    try {
      final Map<String, dynamic> result;
      if (attachment.kind == ZmAttachmentKind.image && attachment.base64Image != null) {
        result = await _api.askAboutPhoto(
          image: attachment.base64Image!,
          question: asked.isEmpty ? instruction : '$instruction\n$asked',
        );
      } else if (attachment.text != null) {
        result = await _api.askAboutDocument(
          text: attachment.text!,
          name: attachment.name,
          question: asked.isEmpty ? instruction : '$instruction\n$asked',
        );
      } else {
        return null;
      }
      final output = result['output'];
      if (output is! String) return null;
      final line = output.trim().split('\n').first.trim();
      return line.isEmpty ? null : line;
    } catch (_) {
      return null;
    }
  }

  Future<void> _run([String? preset]) async {
    var text = (preset ?? _query.text).trim();
    if (text.isEmpty || _busy) return;
    _query.text = text;
    setState(() {
      _busy = true;
      _answer = null;
      _notice = null;
      _sources = [];
    });
    try {
      final attachment = _attachment;
      if (attachment != null) {
        final derived = await _queryFromAttachment(attachment, text);
        if (derived != null) {
          text = derived;
          if (mounted) setState(() => _attachment = null);
        }
      }
      final research = await _api.researchSearch(query: text, language: 'ar');
      final raw = research['results'];
      final found = <Map<String, dynamic>>[];
      if (raw is List) {
        for (final item in raw.whereType<Map>()) {
          final url = item['url']?.toString() ?? '';
          final title = item['title']?.toString() ?? '';
          if (url.isEmpty || title.isEmpty) continue;
          found.add({
            'title': title,
            'url': url,
            'snippet': item['snippet']?.toString() ?? '',
            'site': Uri.tryParse(url)?.host ?? '',
            'date': item['publishedAt']?.toString() ?? '',
          });
        }
      }
      if (found.isEmpty) {
        if (!mounted) return;
        setState(() {
          _busy = false;
          _notice = 'مفيش نتايج واضحة. جرّب كلام تاني.';
        });
        return;
      }
      final result = await _api.sendChat(
        [
          {'role': 'user', 'content': text},
        ],
        sources: found.take(6).toList(),
      );
      final answer = result['output'];
      if (!mounted) return;
      setState(() {
        _busy = false;
        _answer = answer is String && answer.trim().isNotEmpty ? answer.trim() : null;
        _sources = found.take(5).toList();
        _notice = _answer == null ? 'مفيش نتايج واضحة. جرّب كلام تاني.' : null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _notice = _plainError(error);
      });
    }
  }

  Future<void> _open(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return;
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 20),
      children: [
        if (_attachment != null)
          AttachmentChip(
            attachment: _attachment!,
            onRemove: () => setState(() {
              _attachment = null;
              _notice = null;
            }),
          ),
        Row(
          children: [
            IconButton(
              onPressed: (_busy || _reading) ? null : _attach,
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
          controller: _query,
          textInputAction: TextInputAction.search,
          onSubmitted: (_) => _run(),
          style: TextStyle(color: ZmColors.text, fontSize: ZmType.body),
          decoration: InputDecoration(
            hintText: 'دوّر عن إيه؟',
            hintStyle: TextStyle(color: ZmColors.hint, fontSize: ZmType.body),
            filled: true,
            fillColor: ZmColors.base,
            contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(24),
              borderSide: BorderSide(color: ZmColors.hairline),
            ),
          ),
              ),
            ),
          ],
        ),
        const SizedBox(height: 10),
        FilledButton(onPressed: _busy ? null : () => _run(), child: const Text('دوّر')),
        const SizedBox(height: 14),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final example in _examples)
              ActionChip(label: Text(example), onPressed: _busy ? null : () => _run(example)),
          ],
        ),
        if (_busy) ...[
          const SizedBox(height: 20),
          Center(child: CircularProgressIndicator(color: ZmColors.brand)),
        ],
        if (_answer != null) ...[
          const SizedBox(height: 20),
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: ZmColors.bubbleAgent,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: ZmColors.brand.withValues(alpha: .25)),
            ),
            child: Text(withoutMarkdown(_answer!),
                style: TextStyle(color: ZmColors.text, fontSize: ZmType.body)),
          ),
        ],
        if (_notice != null) ...[
          const SizedBox(height: 16),
          Text(_notice!, style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
        ],
        if (_sources.isNotEmpty) ...[
          const SizedBox(height: 20),
          Text('المصادر',
              style: TextStyle(
                  color: ZmColors.text, fontSize: ZmType.title, fontWeight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text('من مواقع وأبحاث على النت.',
              style: TextStyle(color: ZmColors.faint, fontSize: ZmType.micro)),
          const SizedBox(height: 8),
          for (final source in _sources)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(source['title'].toString(),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: ZmColors.text, fontSize: ZmType.body)),
              subtitle: Text(
                [source['site'], source['date']]
                    .where((value) => value.toString().isNotEmpty)
                    .join(' · '),
                style: TextStyle(color: ZmColors.faint, fontSize: ZmType.micro),
              ),
              trailing: Icon(Icons.open_in_new, size: 16, color: ZmColors.brand),
              onTap: () => _open(source['url'].toString()),
            ),
        ],
      ],
    );
  }
}
