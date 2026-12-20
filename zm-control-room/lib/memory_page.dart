// ignore_for_file: deprecated_member_use

// اللي ZM AI فاكره: the one screen that shows what this account has taught the
// assistant, and the one place it can be taken back.
//
// Nothing technical appears here: a note, a page, a file, a picture, a clip, a
// date and a way to remove it. What the server does with the words (splitting,
// vectors, ranking) is not the user's problem and is never named.

import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import 'api_client.dart';
import 'attachments.dart';
import 'zm_theme.dart';

/// The kinds memory holds, in the words a person would use.
String _kindLabel(String kind) {
  switch (kind) {
    case 'link':
      return 'لينك';
    case 'file':
      return 'ملف';
    case 'image':
      return 'صورة';
    case 'video':
      return 'فيديو';
    default:
      return 'ملاحظة';
  }
}

IconData _kindIcon(String kind) {
  switch (kind) {
    case 'link':
      return Icons.link;
    case 'file':
      return Icons.description_outlined;
    case 'image':
      return Icons.image_outlined;
    case 'video':
      return Icons.movie_outlined;
    default:
      return Icons.sticky_note_2_outlined;
  }
}

class MemoryPage extends StatefulWidget {
  const MemoryPage({super.key});

  @override
  State<MemoryPage> createState() => _MemoryPageState();
}

class _MemoryPageState extends State<MemoryPage> {
  final ZmApiClient _api = ZmApiClient();
  final TextEditingController _input = TextEditingController();

  List<Map<String, dynamic>> _items = [];
  bool _loading = true;
  bool _busy = false;
  bool _videoAllowed = false;
  String? _notice;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _input.dispose();
    _api.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_api.isConfigured) {
      setState(() {
        _loading = false;
        _notice = 'محتاج نت الأول.';
      });
      return;
    }
    try {
      final data = await _api.knowledgeList();
      final items = data['items'];
      final loaded = items is List
          ? items.whereType<Map<String, dynamic>>().toList()
          : <Map<String, dynamic>>[];
      // Video is the one kind a normal account cannot add. Asking the server
      // here is what lets the screen refuse in words instead of failing later.
      var videoAllowed = false;
      try {
        final entitlements = await _api.entitlements();
        final features = entitlements['features'];
        videoAllowed = features is Map && features['files.video'] == true;
      } catch (_) {
        videoAllowed = false;
      }
      if (!mounted) return;
      setState(() {
        _items = loaded;
        _videoAllowed = videoAllowed;
        _loading = false;
        _notice = null;
      });
    } on ZmApiException catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _notice = error.statusCode == 401
            ? 'سجّل دخولك الأول عشان تشوف اللي ZM AI فاكره.'
            : error.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _notice = 'مش قادر أجيب اللي فاكره دلوقتي. جرّب تاني.';
      });
    }
  }

  Future<void> _add(Future<Map<String, dynamic>> Function() call, String successLine) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final result = await call();
      final item = result['item'];
      final title = item is Map ? (item['title'] ?? '') : '';
      if (!mounted) return;
      setState(() {
        _busy = false;
        _notice = title.toString().isEmpty ? successLine : '$successLine: $title';
      });
      await _load();
    } on ZmApiException catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _notice = error.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _notice = 'مقدرتش أضيف ده. جرّب تاني.';
      });
    }
  }

  Future<void> _askText({required bool isLink}) async {
    _input.clear();
    final title = isLink ? 'لينك' : 'ملاحظة';
    final value = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: _input,
          maxLines: isLink ? 2 : 8,
          minLines: 1,
          keyboardType: isLink ? TextInputType.url : TextInputType.multiline,
          textDirection: TextDirection.rtl,
          autofocus: true,
          decoration: InputDecoration(
            hintText: isLink
                ? 'حطّ لينك صفحة أو مقال https://'
                : 'اكتب اللي عايز ZM AI يفتكره: شرح، ملاحظة، كلام من درس…',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(null),
            child: const Text('إلغاء'),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(_input.text.trim()),
            child: const Text('علّمه'),
          ),
        ],
      ),
    );
    if (value == null || value.trim().isEmpty) return;
    if (isLink) {
      await _add(
        () => _api.addKnowledgeLink(url: value),
        'اتعلّم اللينك',
      );
    } else {
      await _add(
        () => _api.addKnowledgeText(text: value),
        'اتعلّم الملاحظة',
      );
    }
  }

  Future<void> _addPicture() async {
    final picked = await pickPhoto(fromCamera: false);
    if (picked == null || picked.base64Image == null) return;
    await _add(
      () => _api.addKnowledgeImage(image: picked.base64Image!, name: picked.name),
      'اتعلّم الصورة',
    );
  }

  Future<void> _addDocument() async {
    final picked = await pickDocument();
    if (picked == null) return;
    if (picked.text != null) {
      await _add(
        () => _api.addKnowledgeText(text: picked.text!, title: picked.name),
        'اتعلّم الملف',
      );
      return;
    }
    if (picked.needsServerRead && picked.base64Image != null) {
      await _add(
        () => _api.addKnowledgePdf(pdf: picked.base64Image!, name: picked.name),
        'اتعلّم الملف',
      );
      return;
    }
    if (!mounted) return;
    setState(() => _notice = picked.note ?? 'الملف مش فيه كلام مقروء.');
  }

  /// Video is a subscriber feature. The refusal happens here, before anything is
  /// picked or uploaded, and it says what to do about it.
  Future<void> _addVideo() async {
    if (!_videoAllowed) {
      await showDialog<void>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('الفيديو للمشتركين'),
          content: const Text(
            'رفع الفيديو للمشتركين بس. لو عايز ZM AI يتعلم من الفيديوهات، لازم تشترك الأول.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('تمام'),
            ),
          ],
        ),
      );
      return;
    }
    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: const ['mp4', 'mov', 'm4a', 'mp3', 'wav'],
      withData: true,
    );
    if (result == null || result.files.isEmpty) return;
    final picked = result.files.first;
    final bytes = picked.bytes;
    if (bytes == null || bytes.isEmpty) {
      setState(() => _notice = 'مقدرتش أفتح المقطع ده.');
      return;
    }
    if (bytes.length > 6000000) {
      setState(() => _notice = 'المقطع كبير. جرّب مقطع أقصر من ٦ ميجا.');
      return;
    }
    final extension = (picked.extension ?? 'mp4').toLowerCase();
    await _add(
      () => _api.addKnowledgeVideo(
        video: base64Encode(bytes),
        name: picked.name,
        mimeType: extension == 'mp3'
            ? 'audio/mpeg'
            : extension == 'wav'
                ? 'audio/wav'
                : extension == 'm4a'
                    ? 'audio/mp4'
                    : 'video/mp4',
      ),
      'اتعلّم المقطع',
    );
  }

  Future<void> _delete(Map<String, dynamic> item) async {
    final id = (item['id'] ?? '').toString();
    final title = (item['title'] ?? '').toString();
    if (id.isEmpty) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('تمسح ده من اللي فاكره؟'),
        content: Text('«$title» هيتشال، ومش هيستخدمه في إجابته تاني.'),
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
      await _api.deleteKnowledge(id);
    } on ZmApiException catch (error) {
      if (!mounted) return;
      setState(() => _notice = error.message);
      return;
    } catch (_) {
      if (!mounted) return;
      setState(() => _notice = 'مقدرتش أمسحه. جرّب تاني.');
      return;
    }
    if (!mounted) return;
    setState(() {
      _items = _items.where((row) => row['id'] != id).toList();
      _notice = 'اتمسح.';
    });
  }

  Future<void> _openAddSheet() async {
    final choice = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: ZmColors.surfaceHi,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(ZmRadius.sheet)),
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 8),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('علّم ZM AI حاجة',
                      style: TextStyle(
                          color: ZmColors.text,
                          fontSize: ZmType.title,
                          fontWeight: FontWeight.w700)),
                  const SizedBox(height: 2),
                  Text('أي حاجة تديهاله هيفتكرها ويستخدمها في إجابته',
                      style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
                ],
              ),
            ),
            ListTile(
              leading: Icon(Icons.edit_note, color: ZmColors.brand),
              title: const Text('ملاحظة أو نص'),
              subtitle: const Text('شرح، فكرة، كلام من درس'),
              onTap: () => Navigator.of(sheetContext).pop('text'),
            ),
            ListTile(
              leading: Icon(Icons.link, color: ZmColors.brand),
              title: const Text('لينك'),
              subtitle: const Text('صفحة أو مقال يقراه ويتعلم منه'),
              onTap: () => Navigator.of(sheetContext).pop('link'),
            ),
            ListTile(
              leading: Icon(Icons.image_outlined, color: ZmColors.brand),
              title: const Text('صورة'),
              subtitle: const Text('من المعرض؛ بيقرا اللي فيها'),
              onTap: () => Navigator.of(sheetContext).pop('image'),
            ),
            ListTile(
              leading: Icon(Icons.description_outlined, color: ZmColors.brand),
              title: const Text('ملف PDF أو Word أو Excel'),
              onTap: () => Navigator.of(sheetContext).pop('document'),
            ),
            ListTile(
              leading: Icon(Icons.movie_outlined, color: ZmColors.brand),
              title: const Text('فيديو'),
              subtitle: Text(
                _videoAllowed ? 'مقطع قصير؛ بيتعلم من الكلام اللي فيه' : 'للمشتركين',
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta),
              ),
              onTap: () => Navigator.of(sheetContext).pop('video'),
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
    switch (choice) {
      case 'text':
        await _askText(isLink: false);
        break;
      case 'link':
        await _askText(isLink: true);
        break;
      case 'image':
        await _addPicture();
        break;
      case 'document':
        await _addDocument();
        break;
      case 'video':
        await _addVideo();
        break;
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('اللي ZM AI فاكره')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _busy ? null : _openAddSheet,
        icon: const Icon(Icons.add),
        label: const Text('علّمه حاجة'),
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 96),
          children: [
            Text(
              'دي الحاجات اللي علّمتها لـ ZM AI. بيرجع لها قبل ما يجاوب، ولو مسحتها مش هيستخدمها تاني.',
              style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta, height: 1.6),
            ),
            const SizedBox(height: 12),
            if (_busy) const LinearProgressIndicator(minHeight: 2),
            if (_notice != null) ...[
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: ZmColors.surface,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: ZmColors.hairline),
                ),
                child: Text(_notice!,
                    style: TextStyle(color: ZmColors.text, fontSize: ZmType.meta, height: 1.5)),
              ),
            ],
            const SizedBox(height: 8),
            if (_loading)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 40),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (_items.isEmpty)
              _emptyState()
            else ...[
              Text('${_items.length} حاجة محفوظة',
                  style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
              const SizedBox(height: 8),
              for (final item in _items) _itemCard(item),
            ],
          ],
        ),
      ),
    );
  }

  Widget _emptyState() => Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          color: ZmColors.surface,
          borderRadius: BorderRadius.circular(ZmRadius.card),
          border: Border.all(color: ZmColors.hairline),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(Icons.psychology_outlined, color: ZmColors.brand, size: 28),
            const SizedBox(height: 10),
            Text('لسه فاضي',
                style: TextStyle(
                    color: ZmColors.text, fontSize: ZmType.title, fontWeight: FontWeight.w700)),
            const SizedBox(height: 6),
            Text(
              'علّمه أول حاجة من اللي بتشرحه أو بتكتبه، وبعدها اسأله عنها وشوف إجابته بتستخدمها.',
              style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta, height: 1.6),
            ),
          ],
        ),
      );

  Widget _itemCard(Map<String, dynamic> item) {
    final kind = (item['kind'] ?? 'note').toString();
    final title = (item['title'] ?? '').toString();
    final preview = (item['preview'] ?? '').toString();
    final chars = item['chars'];
    final createdAt = (item['createdAt'] ?? '').toString();
    // The whole app speaks dd/mm/yyyy, Cairo time. The server sends a UTC stamp,
    // so the date is shifted before it is shown.
    var day = '';
    final parsed = DateTime.tryParse(createdAt);
    if (parsed != null) {
      final cairo = parsed.toUtc().add(const Duration(hours: 2));
      String two(int value) => value.toString().padLeft(2, '0');
      day = '${two(cairo.day)}/${two(cairo.month)}/${cairo.year}';
    } else if (createdAt.length >= 10) {
      day = createdAt.substring(0, 10);
    }
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.fromLTRB(14, 12, 6, 12),
      decoration: BoxDecoration(
        color: ZmColors.surface,
        borderRadius: BorderRadius.circular(ZmRadius.card),
        border: Border.all(color: ZmColors.hairline),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(_kindIcon(kind), color: ZmColors.brand, size: 20),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title.isEmpty ? _kindLabel(kind) : title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                          color: ZmColors.text,
                          fontSize: ZmType.body,
                          fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      [
                        _kindLabel(kind),
                        if (chars is int) '$chars حرف',
                        if (day.isNotEmpty) day,
                      ].join(' • '),
                      style: TextStyle(color: ZmColors.faint, fontSize: ZmType.micro),
                    ),
                  ],
                ),
              ),
              IconButton(
                tooltip: 'امسح',
                icon: Icon(Icons.delete_outline, color: ZmColors.muted, size: 20),
                onPressed: _busy ? null : () => _delete(item),
              ),
            ],
          ),
          if (preview.trim().isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 6, left: 30, right: 8),
              child: Text(
                preview,
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta, height: 1.5),
              ),
            ),
        ],
      ),
    );
  }
}
