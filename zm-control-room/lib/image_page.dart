// ignore_for_file: deprecated_member_use

import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';
import 'api_client.dart';
import 'attachment_sheet.dart';
import 'attachments.dart';
import 'character_store.dart';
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
  final ZmApiClient _api = ZmApiClient();
  final ZmImageStore _store = ZmImageStore();
  final ZmCharacterStore _characterStore = ZmCharacterStore();
  final TextEditingController _prompt = TextEditingController();
  final Map<String, String> _clips = {};
  final Set<String> _clipBusy = {};
  List<ZmImageTurn> _turns = const [];
  List<ZmCharacter> _characters = const [];
  ZmCharacter? _character;
  // The everyday model by default; the sharper one is a choice, because it is
  // roughly seven pictures a day on the free allowance.
  String _quality = 'standard';
  bool _busy = false;
  String? _notice;
  ZmAttachment? _reference;
  bool _reading = false;

  @override
  void initState() {
    super.initState();
    _loadHistory();
    _loadCharacters();
  }

  Future<void> _loadCharacters() async {
    final characters = await _characterStore.load();
    if (!mounted) return;
    setState(() => _characters = characters);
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
    setState(() => _turns = turns);
  }

  String _plainError(Object error) {
    if (!_api.isConfigured) return 'محتاج نت الأول.';
    if (error is ZmApiException) {
      if (error.statusCode == 401) return 'سجّل دخولك الأول.';
      if (error.code == 'QUOTA_EXHAUSTED') {
        return 'خلص رصيد الصور المجاني النهاردة. بيرجع تاني بعد ١٢ بالليل بتوقيت جرينتش.';
      }
      if (error.statusCode == 429) return 'وصلت لحد الصور النهاردة. جرّب بكرة.';
      // The server already says why in Arabic. Hiding it behind one generic
      // sentence is why a failure took a day to explain; the code stays on the
      // line so a screenshot is enough to trace it.
      final reason = error.message.trim();
      if (reason.isNotEmpty && reason != 'empty') {
        final code = error.code;
        return code == null || code.isEmpty ? reason : '$reason ($code)';
      }
    }
    return 'تعذر عمل الصورة دلوقتي. جرّب تاني.';
  }

  /// Attach a picture to work from: it is read on the server, and the Arabic
  /// description it returns becomes the prompt, ready to edit.
  ///
  /// Not shown while pictures cannot be read. Kept, and public, so the button
  /// comes back with one line once a working vision model is chosen.
  Future<void> attachReference() async {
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
      // Every picture comes back square, so the tab asks for one shape and does
      // not offer a control that would change nothing.
      final result = await _api.generateImage(
        prompt: composeImagePrompt(text, _character),
        shape: 'square',
        quality: _quality,
      );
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
          // No spinner while the history loads: the pictures are on the phone and
          // arrive in a frame or two, and a spinner that keeps turning is exactly
          // what made the widget tests hang.
          child: _turns.isEmpty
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

  Widget _qualityChip(String value, String label) {
    return ChoiceChip(
      label: Text(label),
      selected: _quality == value,
      onSelected: _busy ? null : (_) => setState(() => _quality = value),
    );
  }

  Future<void> _pickCharacter() async {
    final chosen = await showModalBottomSheet<String>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            ListTile(
              title: const Text('من غير شخصية'),
              trailing: _character == null ? const Icon(Icons.check) : null,
              onTap: () => Navigator.pop(sheetContext, ''),
            ),
            for (final character in _characters)
              ListTile(
                title: Text(character.name),
                subtitle: Text(character.description,
                    maxLines: 2, overflow: TextOverflow.ellipsis),
                trailing: _character?.id == character.id ? const Icon(Icons.check) : null,
                onTap: () => Navigator.pop(sheetContext, character.id),
                onLongPress: () async {
                  final left = await _characterStore.remove(character.id);
                  if (!mounted) return;
                  setState(() {
                    _characters = left;
                    if (_character?.id == character.id) _character = null;
                  });
                  Navigator.pop(sheetContext, '');
                },
              ),
            ListTile(
              leading: const Icon(Icons.add),
              title: const Text('أضف شخصية'),
              onTap: () => Navigator.pop(sheetContext, 'new'),
            ),
          ],
        ),
      ),
    );
    if (!mounted || chosen == null) return;
    if (chosen == 'new') {
      await _addCharacter();
      return;
    }
    ZmCharacter? next;
    for (final character in _characters) {
      if (character.id == chosen) next = character;
    }
    setState(() => _character = chosen.isEmpty ? null : next);
  }

  Future<void> _addCharacter() async {
    final name = TextEditingController();
    final description = TextEditingController();
    final saved = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('شخصية جديدة'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            TextField(
              controller: name,
              decoration: const InputDecoration(labelText: 'الاسم'),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: description,
              minLines: 2,
              maxLines: 4,
              decoration: const InputDecoration(
                labelText: 'الوصف الثابت',
                hintText: 'شاب مصري في العشرين، شعر أسود قصير، قميص كحلي، نظرة هادية',
              ),
            ),
            const SizedBox(height: 10),
            Text(
                'الوصف بيتضاف لكل صورة تختار الشخصية فيها، فالوصف بيفضل هو هو. الوجه نفسه مش مضمون يتكرر.',
                style: TextStyle(color: ZmColors.faint, fontSize: ZmType.micro)),
          ],
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('إلغاء')),
          FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: const Text('احفظ')),
        ],
      ),
    );
    if (saved == true) {
      final left = await _characterStore.add(
        name: name.text,
        description: description.text,
      );
      if (!mounted) return;
      setState(() {
        _characters = left;
        if (left.isNotEmpty) _character = left.first;
      });
    }
    name.dispose();
    description.dispose();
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
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
            child: Row(
              children: [
                _qualityChip('standard', 'عادي'),
                const SizedBox(width: 8),
                _qualityChip('high', 'جودة أعلى'),
                const Spacer(),
                TextButton.icon(
                  onPressed: _busy ? null : _pickCharacter,
                  icon: const Icon(Icons.person_outline, size: 18),
                  label: Text(_character?.name ?? 'شخصية'),
                ),
              ],
            ),
          ),
          if (_quality == 'high' || _character != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 2, 16, 0),
              child: Text(
                _quality == 'high'
                    ? 'جودة أعلى: حوالي ٧ صور في اليوم، والشخصية بتثبت الوصف مش الوجه.'
                    : 'الشخصية بتثبت الوصف، لكن الوجه نفسه مش مضمون يتكرر.',
                style: TextStyle(color: ZmColors.faint, fontSize: ZmType.micro),
              ),
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 4),
            child: Row(
              children: [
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
        ],
      ),
    );
  }
}
