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
///
/// The feature is for subscribers, and the whole account shares a small daily
/// budget, so the screen asks first: a locked card for an account that is not
/// on a plan, and what is left of today's clips for one that is. Nobody writes
/// a motion for a render that would be refused.
class VideoPage extends StatefulWidget {
  const VideoPage({
    super.key,
    required this.imagePath,
    required this.imagePrompt,
    this.api,
  });

  final String imagePath;
  final String imagePrompt;

  /// Lets a test hand in a client that already knows the answer.
  final ZmApiClient? api;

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

  late final ZmApiClient _api;
  final ZmVideoStore _store = ZmVideoStore();
  final TextEditingController _motion = TextEditingController(text: _presets.first);

  bool _accessChecking = true;
  bool? _videoAllowed;
  int? _remainingToday;
  int? _appRemaining;

  bool _busy = false;
  String? _notice;
  String? _stage;
  String? _clipPath;
  int _elapsed = 0;
  Timer? _ticker;
  VideoPlayerController? _player;
  bool _playerFailed = false;

  @override
  void initState() {
    super.initState();
    _api = widget.api ?? ZmApiClient();
    _loadAccess();
  }

  @override
  void dispose() {
    _ticker?.cancel();
    _player?.dispose();
    _motion.dispose();
    _api.dispose();
    super.dispose();
  }

  /// Whether this account may make a clip, and how much of today's budget is
  /// left. A failed check never blocks a subscriber: the server still refuses.
  Future<void> _loadAccess() async {
    bool? allowed;
    int? remaining;
    int? appRemaining;
    try {
      final data = await _api.entitlements();
      final features = data['features'];
      if (features is Map && features['videos.generate'] is bool) {
        allowed = features['videos.generate'] as bool;
      }
      final usage = data['videoUsage'];
      if (usage is Map && usage['remaining'] is num) {
        remaining = (usage['remaining'] as num).toInt();
      }
      if (usage is Map && usage['appRemaining'] is num) {
        appRemaining = (usage['appRemaining'] as num).toInt();
      }
    } catch (_) {
      // Left unknown on purpose: the server is the authority anyway.
    }
    if (!mounted) return;
    setState(() {
      _accessChecking = false;
      _videoAllowed = allowed;
      _remainingToday = remaining;
      _appRemaining = appRemaining;
    });
  }

  /// The app's shared budget runs out before anyone's own clip does, so both
  /// are checked before the button is offered.
  bool get _appQuotaUsedUp => _appRemaining != null && _appRemaining! <= 0;

  bool get _quotaUsedUp =>
      _appQuotaUsedUp || (_remainingToday != null && _remainingToday! <= 0);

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
    if (text.isEmpty || _busy || _quotaUsedUp) return;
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

      // The server usually answers with the finished clip, because it waits for
      // the render. A "running" answer means the render outlasted that wait, so
      // the app keeps asking.
      if (started['status'] == 'ready') {
        // The clip usually rides back with the answer; the download is only a
        // fallback for a server that does not send it.
        final inline = started['video'];
        final clip = inline is String && inline.isNotEmpty
            ? base64Decode(inline)
            : await _api.downloadVideo(jobId);
        final stored = await _store.add(prompt: text, bytes: clip);
        if (!mounted) return;
        _ticker?.cancel();
        setState(() {
          _busy = false;
          _stage = null;
          _clipPath = stored.first.path;
          if (_remainingToday != null && _remainingToday! > 0) {
            _remainingToday = _remainingToday! - 1;
          }
        });
        await _loadPlayer(stored.first.path);
        return;
      }
      if (started['status'] == 'failed') {
        final failure = started['error'];
        final code = failure is Map && failure['code'] is String
            ? failure['code'] as String
            : 'VIDEO_QUOTA_EXHAUSTED';
        throw ZmApiException(
          code == 'VIDEO_TIMEOUT'
              ? 'الفيديو خد وقت أطول من المعتاد. جرّب تاني.'
              : 'حصة توليد الفيديو النهاردة خلصت. جرّب بكرة.',
        );
      }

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
            if (_remainingToday != null && _remainingToday! > 0) {
              _remainingToday = _remainingToday! - 1;
            }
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
      // A refusal from the server is the truth about this account: re-read the
      // state so the screen settles on the locked card or the empty budget
      // instead of offering the button again.
      if (error is ZmApiException &&
          (error.code == 'VIDEO_SUBSCRIBERS_ONLY' || error.code == 'VIDEO_DAILY_LIMIT')) {
        _loadAccess();
      }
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
          if (_accessChecking)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 28),
              child: Center(
                child: SizedBox(
                  width: 22,
                  height: 22,
                  child: CircularProgressIndicator(strokeWidth: 2, color: ZmColors.muted),
                ),
              ),
            )
          else if (_videoAllowed == false)
            _lockedCard()
          else ...[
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
              onPressed: _busy || _quotaUsedUp ? null : _generate,
              icon: const Icon(Icons.movie_creation_outlined),
              label: Text(_busy ? 'بجهّز…' : 'اعمل الفيديو'),
            ),
            const SizedBox(height: 8),
            Text(
              _remainingToday == null
                  ? 'المقطع حوالي ٤ ثواني، ومقطع واحد في اليوم لكل حساب.'
                  : 'المقطع حوالي ٤ ثواني. فاضل لك $_remainingToday من 1 النهاردة.',
              style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta),
            ),
            if (_appQuotaUsedUp) ...[
              const SizedBox(height: 8),
              Text('حصة الفيديو النهاردة على مستوى التطبيق خلصت، بتتجدد بكرة.',
                  style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
            ] else if (_quotaUsedUp) ...[
              const SizedBox(height: 8),
              Text('خلصت حصتك من الفيديو النهاردة (مقطع واحد في اليوم). جرّب بكرة.',
                  style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
            ],
          ],
          if (_busy) ...[
            const SizedBox(height: 16),
            const LinearProgressIndicator(minHeight: 3),
            const SizedBox(height: 8),
            Text('${_stage ?? 'بجهّز الفيديو…'} ($_elapsed ث)',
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

  /// What an account without a plan sees instead of the motion box.
  Widget _lockedCard() {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: ZmColors.surfaceHi,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: ZmColors.hairline),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.lock_outline, size: 20, color: ZmColors.muted),
              const SizedBox(width: 8),
              Text('الفيديو للمشتركين',
                  style: TextStyle(
                      color: ZmColors.text,
                      fontSize: ZmType.title,
                      fontWeight: FontWeight.w700)),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            'توليد الفيديو من صورة مقفول على المشتركين. حسابك الحالي على الخطة المجانية، فمش هينفع تعمل مقطع دلوقتي.',
            style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta),
          ),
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
                onPressed: _busy || _quotaUsedUp ? null : _generate,
                child: const Text('اعمل واحد تاني'),
              ),
            ),
          ],
        ),
      ],
    );
  }
}
