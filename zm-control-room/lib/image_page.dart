// ignore_for_file: deprecated_member_use

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';
import 'api_client.dart';
import 'attachment_sheet.dart';
import 'attachments.dart';
import 'clip_encoder.dart';
import 'image_history.dart';
import 'zm_theme.dart';

/// Image tab: describe it, get it, and keep it.
///
/// Every picture stays in the tab with the words that asked for it, newest
/// first, and survives closing the app: the PNGs live in the app's documents
/// folder behind a small index.
class ImagePage extends StatefulWidget {
  const ImagePage({super.key});

  @override
  State<ImagePage> createState() => _ImagePageState();
}

class _ImagePageState extends State<ImagePage> {
  static const _shapes = {'portrait': 'طولي', 'square': 'مربع', 'landscape': 'عريض'};
  final ZmApiClient _api = ZmApiClient();
  final ZmImageStore _store = ZmImageStore();
  final TextEditingController _prompt = TextEditingController();
  final Map<String, String> _clips = {};
  final Set<String> _clipBusy = {};
  List<ZmImageTurn> _turns = const [];
  String _shape = 'portrait';
  bool _busy = false;
  bool _loadingHistory = true;
  String? _notice;
  ZmAttachment? _reference;
  bool _reading = false;

  @override
  void initState() {
    super.initState();
    _loadHistory();
  }

  @override
  void dispose() {
    _prompt.dispose();
    _api.dispose();
    super.dispose();
  }

  Future<void> _loadHistory() async {
    final turns = await _store.load();
    if (!mounted) return;
    setState(() {
      _turns = turns;
      _loadingHistory = false;
    });
  }

  String _plainError(Object error) {
    if (!_api.isConfigured) return 'محتاج نت الأول.';
    if (error is ZmApiException && error.statusCode == 401) return 'سجّل دخولك الأول.';
    if (error is ZmApiException && error.statusCode == 429) {
      return 'وصلت لحد الصور النهاردة. جرّب بكرة.';
    }
    return 'تعذر عمل الصورة دلوقتي. جرّب تاني.';
  }

  /// Attach a picture to work from: it is read on the server, and the Arabic
  /// description it returns becomes the prompt, ready to edit.
  Future<void> _attach() async {
    if (_busy || _reading) return;
    setState(() => _reading = true);
    try {
      final picked = await pickAttachment(context);
      if (!mounted) return;
      if (picked == null) {
        setState(() => _reading = false);
        return;
      }
      if (picked.kind == ZmAttachmentKind.image && picked.base64Image != null) {
        final result = await _api.askAboutPhoto(
          image: picked.base64Image!,
          question: 'اوصف الصورة دي بالتفصيل بالعربي، وصف يصلح كطلب لعمل صورة جديدة زيها.',
        );
        final output = result['output'];
        if (!mounted) return;
        setState(() {
          _reading = false;
          _reference = picked;
          if (output is String && output.trim().isNotEmpty) {
            _prompt.text = output.trim();
            _notice = 'الوصف جاهز. عدّله لو عايز وبعدين اعمل الصورة.';
          } else {
            _notice = 'مقدرتش أقرأ الصورة دي.';
          }
        });
        return;
      }
      setState(() {
        _reading = false;
        _notice = 'الصور بس هي اللي تنفع هنا.';
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _reading = false;
        _notice = 'مقدرتش أقرأ الصورة دي.';
      });
    }
  }

  Future<void> _generate() async {
    final text = _prompt.text.trim();
    if (text.isEmpty || _busy) return;
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final result = await _api.generateImage(prompt: text, shape: _shape);
      final encoded = result['image'];
      if (encoded is! String || encoded.isEmpty) {
        throw const ZmApiException('empty');
      }
      final bytes = base64Decode(encoded);
      final turns = await _store.add(prompt: text, bytes: bytes);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _turns = turns;
        _reference = null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _notice = _plainError(error);
      });
    }
  }

  Future<void> _save(ZmImageTurn turn) async {
    try {
      await Share.shareXFiles([XFile(turn.path)], text: 'من ZM AI');
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تعذر الحفظ. جرّب تاني.'), behavior: SnackBarBehavior.floating),
      );
    }
  }

  Future<void> _makeClip(ZmImageTurn turn) async {
    if (_clipBusy.contains(turn.id) || _clips.containsKey(turn.id)) return;
    setState(() {
      _clipBusy.add(turn.id);
      _notice = null;
    });
    try {
      final bytes = await File(turn.path).readAsBytes();
      final path = await renderImageClip(bytes);
      if (!mounted) return;
      setState(() {
        _clipBusy.remove(turn.id);
        _clips[turn.id] = path;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _clipBusy.remove(turn.id);
        _notice = 'تعذر عمل الفيديو على الجهاز ده. جرّب تاني.';
      });
    }
  }

  Future<void> _saveClip(ZmImageTurn turn) async {
    final path = _clips[turn.id];
    if (path == null) return;
    try {
      await Share.shareXFiles([XFile(path)], text: 'من ZM AI');
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تعذر الحفظ. جرّب تاني.'), behavior: SnackBarBehavior.floating),
      );
    }
  }

  Future<void> _delete(ZmImageTurn turn) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('تمسح الصورة دي؟'),
        content: const Text('هتتشال من القائمة على الجهاز.'),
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
    await _store.remove(turn.id);
    if (!mounted) return;
    setState(() {
      _turns = _turns.where((item) => item.id != turn.id).toList();
      _clips.remove(turn.id);
    });
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Expanded(
          child: _loadingHistory
              ? const Center(child: CircularProgressIndicator())
              : _turns.isEmpty
                  ? _emptyState()
                  : ListView.builder(
                      padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
                      itemCount: _turns.length,
                      itemBuilder: (context, index) => _turnCard(_turns[index]),
                    ),
        ),
        if (_busy) ...[
          const LinearProgressIndicator(minHeight: 2),
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text('بجهّز الصورة…',
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
          ),
        ],
        if (_notice != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: Text(_notice!, style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
          ),
        _composerBar(),
      ],
    );
  }

  Widget _emptyState() {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 24, 16, 8),
      children: [
        Text('صوّر أي حاجة',
            style: TextStyle(
                color: ZmColors.text, fontSize: ZmType.display, fontWeight: FontWeight.w700)),
        const SizedBox(height: 6),
        Text('اكتب اللي عايزه تحت، واضغط الزرار. الصور اللي تعملها هتفضل هنا.',
            style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
      ],
    );
  }

  Widget _turnCard(ZmImageTurn turn) {
    final clipBusy = _clipBusy.contains(turn.id);
    final clipPath = _clips[turn.id];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Align(
          alignment: AlignmentDirectional.centerEnd,
          child: Container(
            margin: const EdgeInsets.only(bottom: 8),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.82),
            decoration: BoxDecoration(
              color: ZmColors.bubbleUser,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: ZmColors.brand.withValues(alpha: .25)),
            ),
            child: Text(turn.prompt,
                style: TextStyle(color: ZmColors.text, fontSize: ZmType.body)),
          ),
        ),
        GestureDetector(
          onLongPress: () => _delete(turn),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: Container(
              color: ZmColors.surfaceHi,
              child: Image.file(
                File(turn.path),
                fit: BoxFit.contain,
                errorBuilder: (context, error, stackTrace) => Padding(
                  padding: const EdgeInsets.all(24),
                  child: Text('الصورة دي مش موجودة على الجهاز.',
                      style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
                ),
              ),
            ),
          ),
        ),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: FilledButton.tonal(
                onPressed: () => _save(turn),
                child: const Text('احفظ في الموبايل'),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: OutlinedButton(
                onPressed: clipBusy || clipPath != null ? null : () => _makeClip(turn),
                child: Text(clipBusy ? 'بجهّز…' : (clipPath != null ? 'الفيديو جاهز' : 'اعمل فيديو')),
              ),
            ),
          ],
        ),
        if (clipPath != null) ...[
          const SizedBox(height: 8),
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: TextButton.icon(
              onPressed: () => _saveClip(turn),
              icon: Icon(Icons.movie_outlined, size: 18, color: ZmColors.brand),
              label: const Text('احفظ الفيديو في الموبايل'),
            ),
          ),
        ],
        const SizedBox(height: 22),
      ],
    );
  }

  Widget _composerBar() {
    final reference = _reference;
    return SafeArea(
      top: false,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (reference != null)
            AttachmentChip(
              attachment: reference,
              onRemove: () => setState(() => _reference = null),
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 4),
            child: Row(
              children: [
                IconButton(
                  onPressed: (_busy || _reading) ? null : _attach,
                  tooltip: 'صورة مرجعية',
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
                    controller: _prompt,
                    minLines: 1,
                    maxLines: 3,
                    textInputAction: TextInputAction.send,
                    onSubmitted: (_) => _generate(),
                    style: TextStyle(color: ZmColors.text, fontSize: ZmType.body),
                    decoration: InputDecoration(
                      hintText: 'اوصف الصورة اللي عايزها',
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
                  onPressed: _busy ? null : _generate,
                  icon: const Icon(Icons.auto_awesome),
                  tooltip: 'اعمل الصورة',
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
            child: Row(
              children: [
                for (final entry in _shapes.entries)
                  Padding(
                    padding: const EdgeInsets.only(left: 8),
                    child: ChoiceChip(
                      label: Text(entry.value),
                      selected: _shape == entry.key,
                      onSelected: (_) => setState(() => _shape = entry.key),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
