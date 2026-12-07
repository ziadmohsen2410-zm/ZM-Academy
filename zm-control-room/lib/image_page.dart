// ignore_for_file: deprecated_member_use

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'api_client.dart';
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
        TextField(
          controller: _prompt,
          minLines: 1,
          maxLines: 3,
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _generate(),
          style: const TextStyle(color: ZmColors.text, fontSize: ZmType.body),
          decoration: InputDecoration(
            hintText: 'اوصف الصورة اللي عايزها',
            hintStyle: const TextStyle(color: ZmColors.hint, fontSize: ZmType.body),
            filled: true,
            fillColor: ZmColors.base,
            contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(24),
              borderSide: const BorderSide(color: ZmColors.hairline),
            ),
          ),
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
          const Center(child: CircularProgressIndicator(color: ZmColors.brand)),
          const SizedBox(height: 10),
          const Center(
            child: Text('بجهّز الصورة…',
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
          ),
        ],
        if (_notice != null) ...[
          const SizedBox(height: 16),
          Text(_notice!, style: const TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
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
            const Row(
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
                const Text('الفيديو جاهز.',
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
