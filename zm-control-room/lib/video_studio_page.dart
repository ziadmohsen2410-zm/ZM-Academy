import 'dart:convert';

// This project currently targets Flutter's compatibility Material library.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'zm_theme.dart';

class VideoStudioPage extends StatefulWidget {
  const VideoStudioPage({super.key});

  @override
  State<VideoStudioPage> createState() => _VideoStudioPageState();
}

class _VideoStudioPageState extends State<VideoStudioPage> {
  static const _storageKey = 'zm_ai.video_studio.projects';
  static const _schemaVersion = 1;

  final _title = TextEditingController();
  final _prompt = TextEditingController();
  final List<_VideoDraft> _projects = [];
  bool _loading = true;
  String? _notice;
  String _aspectRatio = '9:16';

  @override
  void initState() {
    super.initState();
    _loadProjects();
  }

  @override
  void dispose() {
    _title.dispose();
    _prompt.dispose();
    super.dispose();
  }

  Future<void> _loadProjects() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_storageKey);
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map<String, dynamic> &&
            decoded['schemaVersion'] == _schemaVersion &&
            decoded['projects'] is List) {
          _projects
            ..clear()
            ..addAll((decoded['projects'] as List)
                .whereType<Map<String, dynamic>>()
                .map(_VideoDraft.fromJson));
        } else {
          _notice = 'صيغة مشاريع الفيديو غير معروفة؛ لم نحذف البيانات المحفوظة.';
        }
      }
    } catch (_) {
      _notice = 'تعذرت قراءة مشاريع الفيديو؛ احتفظنا بالبيانات ولم نستبدلها.';
    }
    if (mounted) setState(() => _loading = false);
  }

  Future<void> _saveDraft() async {
    final prompt = _prompt.text.trim();
    if (prompt.isEmpty) {
      setState(() => _notice = 'اكتب وصف الفيديو أولًا لحفظ المشروع.');
      return;
    }
    final draft = _VideoDraft(
      title: _title.text.trim().isEmpty ? 'مشروع فيديو جديد' : _title.text.trim(),
      prompt: prompt,
      aspectRatio: _aspectRatio,
      createdAt: DateTime.now(),
    );
    setState(() {
      _projects.insert(0, draft);
      _title.clear();
      _prompt.clear();
      _notice = 'تم حفظ المشروع كمسودة على هذا الجهاز فقط.';
    });
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = await prefs.setString(
        _storageKey,
        jsonEncode({
          'schemaVersion': _schemaVersion,
          'projects': _projects.map((project) => project.toJson()).toList(),
        }),
      );
      if (!saved) throw StateError('Local storage did not confirm the write');
    } catch (_) {
      if (mounted) {
        setState(() => _notice = 'تعذر تأكيد حفظ المسودة. لا تحذف التطبيق قبل أخذ نسخة احتياطية.');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator(color: ZmColors.brand));
    }
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 18, 16, 28),
      children: [
        const _VideoHeading(),
        const SizedBox(height: 14),
        const _ProviderNotice(),
        const SizedBox(height: 16),
        _StudioPanel(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('مشروع جديد', style: TextStyle(fontSize: ZmType.title, fontWeight: FontWeight.bold)),
              const SizedBox(height: 12),
              TextField(
                controller: _title,
                textAlign: TextAlign.right,
                decoration: _decoration('اسم المشروع (اختياري)'),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _prompt,
                minLines: 4,
                maxLines: 7,
                textAlign: TextAlign.right,
                decoration: _decoration('اكتب وصف الفيديو أو السيناريو الذي تريد تحويله إلى مشاهد...'),
              ),
              const SizedBox(height: 12),
              const Text('مقاس الفيديو', style: TextStyle(color: ZmColors.text, fontSize: ZmType.meta)),
              const SizedBox(height: 7),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: '9:16', label: Text('طولي')),
                  ButtonSegment(value: '1:1', label: Text('مربع')),
                  ButtonSegment(value: '16:9', label: Text('أفقي')),
                ],
                selected: {_aspectRatio},
                onSelectionChanged: (values) => setState(() => _aspectRatio = values.first),
                style: SegmentedButton.styleFrom(
                  foregroundColor: ZmColors.text,
                  selectedForegroundColor: ZmColors.brand,
                  selectedBackgroundColor: ZmColors.brand.withValues(alpha: .14),
                ),
              ),
              const SizedBox(height: 14),
              OutlinedButton.icon(
                onPressed: _saveDraft,
                icon: const Icon(Icons.save_outlined),
                label: const Text('حفظ المشروع كمسودة'),
                style: OutlinedButton.styleFrom(
                  foregroundColor: ZmColors.brand,
                  side: const BorderSide(color: ZmColors.brand),
                  padding: const EdgeInsets.symmetric(vertical: 13),
                ),
              ),
              const SizedBox(height: 8),
              FilledButton.icon(
                onPressed: null,
                icon: const Icon(Icons.movie_creation_outlined),
                label: const Text('توليد الفيديو غير متاح بعد'),
              ),
            ],
          ),
        ),
        if (_notice != null) ...[
          const SizedBox(height: 10),
          _StudioPanel(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(Icons.info_outline, color: ZmColors.brand, size: 19),
                const SizedBox(width: 9),
                Expanded(child: Text(_notice!, style: const TextStyle(color: ZmColors.text, fontSize: ZmType.meta))),
              ],
            ),
          ),
        ],
        const SizedBox(height: 20),
        Row(
          children: [
            const Expanded(child: Text('مشاريعي المحفوظة', style: TextStyle(fontSize: ZmType.title, fontWeight: FontWeight.bold))),
            Text('${_projects.length}', style: const TextStyle(color: ZmColors.brand, fontWeight: FontWeight.bold)),
          ],
        ),
        const SizedBox(height: 9),
        if (_projects.isEmpty)
          const _StudioPanel(
            child: Column(
              children: [
                Icon(Icons.video_library_outlined, color: ZmColors.brand, size: 34),
                SizedBox(height: 8),
                Text('لا توجد مشاريع بعد'),
                SizedBox(height: 4),
                Text('احفظ أول فكرة فيديو لتظهر هنا.', style: TextStyle(color: ZmColors.faint, fontSize: ZmType.meta)),
              ],
            ),
          )
        else
          ..._projects.map((project) => Padding(
                padding: const EdgeInsets.only(bottom: 9),
                child: _StudioPanel(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const Icon(Icons.video_file_outlined, color: ZmColors.brand),
                          const SizedBox(width: 9),
                          Expanded(child: Text(project.title, style: const TextStyle(fontWeight: FontWeight.bold))),
                          Text(project.aspectRatio, style: const TextStyle(color: ZmColors.brand, fontSize: ZmType.meta)),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Text(project.prompt, maxLines: 3, overflow: TextOverflow.ellipsis,
                          style: const TextStyle(color: ZmColors.text, fontSize: ZmType.meta)),
                      const SizedBox(height: 7),
                      const Text('مسودة محلية • لم يتم توليد فيديو', style: TextStyle(color: ZmColors.hint, fontSize: ZmType.micro)),
                    ],
                  ),
                ),
              )),
      ],
    );
  }

  InputDecoration _decoration(String hint) => InputDecoration(
        hintText: hint,
        hintStyle: const TextStyle(color: ZmColors.hint, fontSize: ZmType.meta),
        filled: true,
        fillColor: ZmColors.base,
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: const BorderSide(color: ZmColors.hairline)),
        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: const BorderSide(color: ZmColors.hairline)),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: const BorderSide(color: ZmColors.brand)),
      );
}

class _VideoHeading extends StatelessWidget {
  const _VideoHeading();

  @override
  Widget build(BuildContext context) => const Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('ZM AI CREATIVE STUDIO', style: TextStyle(color: ZmColors.brand, fontSize: ZmType.meta, fontWeight: FontWeight.bold, letterSpacing: 1.2)),
          SizedBox(height: 4),
          Text('استوديو الفيديو', style: TextStyle(fontSize: ZmType.display, fontWeight: FontWeight.w800)),
          SizedBox(height: 5),
          Text('جهّز فكرتك وسيناريو الفيديو واحفظ المشروع لحين تفعيل محرك التوليد.',
              style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
        ],
      );
}

class _ProviderNotice extends StatelessWidget {
  const _ProviderNotice();

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(13),
        decoration: BoxDecoration(
          color: ZmColors.brand.withValues(alpha: .08),
          border: Border.all(color: ZmColors.brand.withValues(alpha: .35)),
          borderRadius: BorderRadius.circular(15),
        ),
        child: const Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(Icons.hourglass_top_rounded, color: ZmColors.brand),
            SizedBox(width: 10),
            Expanded(
              child: Text(
                'محرك توليد الفيديو غير متصل حاليًا. لا يوجد مزود فيديو حي أو تكلفة معتمدة؛ لذلك لن نعرض زرًا يوهمك بأن التوليد يعمل.',
                style: TextStyle(color: ZmColors.text, fontSize: ZmType.meta),
              ),
            ),
          ],
        ),
      );
}

class _StudioPanel extends StatelessWidget {
  const _StudioPanel({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => Card(
        color: ZmColors.surface,
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(17)),
        child: Padding(padding: const EdgeInsets.all(15), child: child),
      );
}

class _VideoDraft {
  const _VideoDraft({
    required this.title,
    required this.prompt,
    required this.aspectRatio,
    required this.createdAt,
  });

  final String title;
  final String prompt;
  final String aspectRatio;
  final DateTime createdAt;

  Map<String, dynamic> toJson() => {
        'title': title,
        'prompt': prompt,
        'aspectRatio': aspectRatio,
        'createdAt': createdAt.toIso8601String(),
      };

  factory _VideoDraft.fromJson(Map<String, dynamic> json) => _VideoDraft(
        title: json['title'] is String ? json['title'] as String : 'مشروع فيديو',
        prompt: json['prompt'] is String ? json['prompt'] as String : '',
        aspectRatio: const {'9:16', '1:1', '16:9'}.contains(json['aspectRatio'])
            ? json['aspectRatio'] as String
            : '9:16',
        createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ?? DateTime.fromMillisecondsSinceEpoch(0),
      );
}
