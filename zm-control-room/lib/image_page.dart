// ignore_for_file: deprecated_member_use

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'api_client.dart';
import 'attachment_sheet.dart';
import 'attachments.dart';
import 'clip_encoder.dart';
import 'zm_theme.dart';

/// Image tab: describe it, get it, save it.
class ImagePage extends StatefulWidget {
  const ImagePage({super.key});

  @override
  State<ImagePage> createState() => _ImagePageState();
}

class _ImagePageState extends State<ImagePage> {
  static const _shapes = {'portrait': 'طولي', 'square': 'مربع', 'landscape': 'عريض'};
  final ZmApiClient _api = ZmApiClient();
  final TextEditingController _prompt = TextEditingController();
  String _shape = 'portrait';
  bool _busy = false;
  String? _notice;
  Uint8List? _bytes;
  String? _clipPath;
  bool _clipBusy = false;
  ZmAttachment? _reference;
  bool _reading = false;

  @override
  void dispose() {
    _prompt.dispose();
    _api.dispose();
    super.dispose();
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
      if (!mounted) return;
      setState(() {
        _busy = false;
        _bytes = base64Decode(encoded);
        _clipPath = null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _notice = _plainError(error);
      });
    }
  }

  Future<void> _makeClip() async {
    final bytes = _bytes;
    if (bytes == null || _clipBusy) return;
    setState(() {
      _clipBusy = true;
      _notice = null;
    });
    try {
      final path = await renderImageClip(bytes);
      if (!mounted) return;
      setState(() {
        _clipBusy = false;
        _clipPath = path;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _clipBusy = false;
        _notice = 'تعذر عمل الفيديو على الجهاز ده. جرّب تاني.';
      });
    }
  }

  Future<void> _saveClip() async {
    final path = _clipPath;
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

  Future<void> _save() async {
    final bytes = _bytes;
    if (bytes == null) return;
    try {
      final directory = await getApplicationDocumentsDirectory();
      final file = File('${directory.path}/zm-ai-${DateTime.now().millisecondsSinceEpoch}.png');
      await file.writeAsBytes(bytes);
      await Share.shareXFiles([XFile(file.path)], text: 'من ZM AI');
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تعذر الحفظ. جرّب تاني.'), behavior: SnackBarBehavior.floating),
      );
    }
  }

  double get _aspect => _shape == 'portrait' ? 9 / 16 : (_shape == 'landscape' ? 16 / 9 : 1);

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 20),
      children: [
        if (_reference != null)
          AttachmentChip(
            attachment: _reference!,
            onRemove: () => setState(() => _reference = null),
          ),
        Row(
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
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _generate(),
          style: TextStyle(color: ZmColors.text, fontSize: ZmType.body),
          decoration: InputDecoration(
            hintText: 'اوصف الصورة اللي عايزها',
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
        const SizedBox(height: 12),
        Wrap(
          spacing: 8,
          children: [
            for (final entry in _shapes.entries)
              ChoiceChip(
                label: Text(entry.value),
                selected: _shape == entry.key,
                onSelected: (_) => setState(() => _shape = entry.key),
              ),
          ],
        ),
        const SizedBox(height: 12),
        FilledButton(onPressed: _busy ? null : _generate, child: const Text('اعمل الصورة')),
        if (_busy) ...[
          const SizedBox(height: 24),
          Center(child: CircularProgressIndicator(color: ZmColors.brand)),
          const SizedBox(height: 10),
          Center(
            child: Text('بجهّز الصورة…',
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
          ),
        ],
        if (_notice != null) ...[
          const SizedBox(height: 16),
          Text(_notice!, style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
        ],
        if (_bytes != null) ...[
          const SizedBox(height: 18),
          ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: AspectRatio(
              aspectRatio: _aspect,
              child: Image.memory(_bytes!, fit: BoxFit.cover),
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: FilledButton.tonal(onPressed: _save, child: const Text('احفظ في الموبايل')),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: OutlinedButton(
                    onPressed: _busy ? null : _generate, child: const Text('اعمل تانية')),
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (_clipBusy)
            Row(
              children: [
                SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                SizedBox(width: 10),
                Text('بجهّز الفيديو…',
                    style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
              ],
            )
          else if (_clipPath == null)
            FilledButton.tonal(onPressed: _makeClip, child: const Text('اعمل فيديو'))
          else
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('الفيديو جاهز.',
                    style: TextStyle(color: ZmColors.text, fontSize: ZmType.meta)),
                const SizedBox(height: 8),
                FilledButton.tonal(
                    onPressed: _saveClip, child: const Text('احفظ الفيديو في الموبايل')),
              ],
            ),
        ],
      ],
    );
  }
}
