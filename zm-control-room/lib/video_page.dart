// ignore_for_file: deprecated_member_use

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';
import 'package:video_player/video_player.dart';

import 'api_client.dart';
import 'video_store.dart';
import 'zm_theme.dart';

/// Turns one picture into a short clip that really moves.
///
/// The still is what keeps the character the same; the movement is written in
/// a few words, or picked from one of the ready ones. The clip is made on the
/// server, which takes about a minute, so this screen waits with a real
/// progress state instead of freezing.
class VideoPage extends StatefulWidget {
  const VideoPage({
    super.key,
    required this.imagePath,
    required this.imagePrompt,
  });

  final String imagePath;
  final String imagePrompt;

  @override
  State<VideoPage> createState() => _VideoPageState();
}

class _VideoPageState extends State<VideoPage> {
  static const List<String> _presets = [
    'تبتسم وترفع إيدها وتتكلم',
    'الكاميرا تقرب ببطء وهي بتبص للكاميرا',
    'تلف حوالين نفسها وتبص للكاميرا',
    'تتكلم وترمش وتحرك راسها بشكل طبيعي',
  ];

  final ZmApiClient _api = ZmApiClient();
  final ZmVideoStore _store = ZmVideoStore();
  final TextEditingController _motion = TextEditingController(text: _presets.first);

  bool _busy = false;
  String? _notice;
  String? _stage;
  String? _clipPath;
  int _elapsed = 0;
  Timer? _ticker;
  VideoPlayerController? _player;
  bool _playerFailed = false;

  @override
  void dispose() {
    _ticker?.cancel();
    _player?.dispose();
    _motion.dispose();
    _api.dispose();
    super.dispose();
  }

  String _plainError(Object error) {
    if (error is ZmApiException) return error.message;
    return 'تعذر عمل الفيديو دلوقتي. جرّب تاني.';
  }

  void _startTicker() {
    _ticker?.cancel();
    _elapsed = 0;
    _ticker = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) return;
      setState(() => _elapsed += 1);
    });
  }

  Future<void> _generate() async {
    final text = _motion.text.trim();
    if (text.isEmpty || _busy) return;
    setState(() {
      _busy = true;
      _notice = null;
      _clipPath = null;
      _playerFailed = false;
      _stage = 'ببعت الصورة…';
    });
    _startTicker();
    await _player?.pause();
    try {
      final bytes = await File(widget.imagePath).readAsBytes();
      final started = await _api.startVideo(
        image: base64Encode(bytes),
        prompt: text,
        mimeType: widget.imagePath.toLowerCase().endsWith('.png')
            ? 'image/png'
            : 'image/jpeg',
      );
      final jobId = started['jobId'];
      if (jobId is! String || jobId.isEmpty) {
        throw const ZmApiException('الخدمة مش ردت بشكل صح. جرّب تاني.');
      }
      if (!mounted) return;
      setState(() => _stage = 'بجهّز الفيديو…');

      // The server holds each poll until the render moves on, so a handful of
      // rounds covers the whole clip without a busy loop.
      for (var round = 0; round < 6; round += 1) {
        final status = await _api.videoStatus(jobId);
        final state = status['status'];
        if (state == 'ready') {
          final clip = await _api.downloadVideo(jobId);
          final stored = await _store.add(prompt: text, bytes: clip);
          if (!mounted) return;
          _ticker?.cancel();
          setState(() {
            _busy = false;
            _stage = null;
            _clipPath = stored.first.path;
          });
          await _loadPlayer(stored.first.path);
          return;
        }
        if (state == 'failed') {
          final failure = status['error'];
          final code = failure is Map && failure['code'] is String
              ? failure['code'] as String
              : 'VIDEO_QUOTA_EXHAUSTED';
          throw ZmApiException(
            code == 'VIDEO_TIMEOUT'
                ? 'الفيديو خد وقت أطول من المعتاد. جرّب تاني.'
                : 'حصة توليد الفيديو النهاردة خلصت. جرّب بكرة.',
          );
        }
        if (!mounted) return;
        await Future<void>.delayed(const Duration(seconds: 2));
      }
      throw const ZmApiException('الفيديو خد وقت أطول من المعتاد. جرّب تاني.');
    } catch (error) {
      if (!mounted) return;
      _ticker?.cancel();
      setState(() {
        _busy = false;
        _stage = null;
        _notice = _plainError(error);
      });
    }
  }

  Future<void> _loadPlayer(String path) async {
    try {
      final controller = VideoPlayerController.file(File(path));
      await controller.initialize();
      await controller.setLooping(true);
      await controller.play();
      if (!mounted) {
        await controller.dispose();
        return;
      }
      final previous = _player;
      setState(() => _player = controller);
      await previous?.dispose();
    } catch (_) {
      if (!mounted) return;
      setState(() => _playerFailed = true);
    }
  }

  Future<void> _share() async {
    final path = _clipPath;
    if (path == null) return;
    try {
      await Share.shareXFiles([XFile(path)], text: 'من ZM AI');
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('تعذر الحفظ. جرّب تاني.'),
          behavior: SnackBarBehavior.floating,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('فيديو من صورة')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: Container(
              color: ZmColors.surfaceHi,
              constraints: const BoxConstraints(maxHeight: 220),
              child: Image.file(
                File(widget.imagePath),
                fit: BoxFit.contain,
                errorBuilder: (context, error, stackTrace) => Padding(
                  padding: const EdgeInsets.all(24),
                  child: Text('الصورة دي مش موجودة على الجهاز.',
                      style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
                ),
              ),
            ),
          ),
          const SizedBox(height: 16),
          Text('الحركة اللي عايزها',
              style: TextStyle(
                  color: ZmColors.text,
                  fontSize: ZmType.title,
                  fontWeight: FontWeight.w700)),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final preset in _presets)
                ChoiceChip(
                  label: Text(preset, style: const TextStyle(fontSize: 13)),
                  selected: _motion.text.trim() == preset,
                  onSelected: _busy ? null : (_) => setState(() => _motion.text = preset),
                ),
            ],
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _motion,
            minLines: 1,
            maxLines: 3,
            enabled: !_busy,
            style: TextStyle(color: ZmColors.text, fontSize: ZmType.body),
            decoration: InputDecoration(
              hintText: 'اكتب الحركة بكلامك',
              hintStyle: TextStyle(color: ZmColors.hint, fontSize: ZmType.body),
              filled: true,
              fillColor: ZmColors.base,
              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(16),
                borderSide: BorderSide(color: ZmColors.hairline),
              ),
            ),
          ),
          const SizedBox(height: 14),
          FilledButton.icon(
            onPressed: _busy ? null : _generate,
            icon: const Icon(Icons.movie_creation_outlined),
            label: Text(_busy ? 'بجهّز…' : 'اعمل الفيديو'),
          ),
          const SizedBox(height: 8),
          Text(
            'المقطع حوالي ٣–٤ ثواني بجودة متوسطة، والحصة المجانية ٣ مقاطع في اليوم.',
            style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta),
          ),
          if (_busy) ...[
            const SizedBox(height: 16),
            const LinearProgressIndicator(minHeight: 3),
            const SizedBox(height: 8),
            Text('${_stage ?? 'بجهّز الفيديو…'} (${_elapsed}ث)',
                style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
          ],
          if (_notice != null) ...[
            const SizedBox(height: 16),
            Text(_notice!, style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
          ],
          if (_clipPath != null) ...[
            const SizedBox(height: 18),
            _clipCard(),
          ],
        ],
      ),
    );
  }

  Widget _clipCard() {
    final player = _player;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(16),
          child: Container(
            color: ZmColors.surfaceHi,
            child: player != null && player.value.isInitialized
                ? AspectRatio(
                    aspectRatio: player.value.aspectRatio,
                    child: VideoPlayer(player),
                  )
                : _playerFailed
                    ? Padding(
                        padding: const EdgeInsets.all(24),
                        child: Text('الفيديو اتعمل. احفظه وشوفه من برنامج الفيديو.',
                            style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
                      )
                    : const Padding(
                        padding: EdgeInsets.all(24),
                        child: Center(child: CircularProgressIndicator()),
                      ),
          ),
        ),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: FilledButton.tonal(
                onPressed: _share,
                child: const Text('احفظ في الموبايل'),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: OutlinedButton(
                onPressed: _busy ? null : _generate,
                child: const Text('اعمل واحد تاني'),
              ),
            ),
          ],
        ),
      ],
    );
  }
}
