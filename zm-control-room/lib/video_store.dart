// The clips the صوّر tab has made, kept on the phone.
//
// The MP4 lives in the app's documents folder; the index is a small JSON file
// next to it holding the movement that was asked for and the time. Nothing
// leaves the device, and closing the app does not lose the clips.

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:path_provider/path_provider.dart';

/// One clip and the movement that asked for it.
class ZmVideoClip {
  const ZmVideoClip({
    required this.id,
    required this.prompt,
    required this.path,
    required this.createdAt,
  });

  final String id;
  final String prompt;
  final String path;
  final String createdAt;

  Map<String, dynamic> toJson() => {
        'id': id,
        'prompt': prompt,
        'path': path,
        'createdAt': createdAt,
      };

  static ZmVideoClip? fromJson(Object? value) {
    if (value is! Map) return null;
    final id = value['id'];
    final prompt = value['prompt'];
    final path = value['path'];
    if (id is! String || prompt is! String || path is! String) return null;
    final createdAt = value['createdAt'];
    return ZmVideoClip(
      id: id,
      prompt: prompt,
      path: path,
      createdAt: createdAt is String ? createdAt : '',
    );
  }
}

/// Where the clips live.
class ZmVideoStore {
  ZmVideoStore({Directory? root}) : _root = root;

  /// Enough clips to scroll back through without filling the phone.
  static const int maxClips = 20;

  final Directory? _root;

  Future<Directory> _directory() async {
    final base = _root ?? await getApplicationDocumentsDirectory();
    final directory = Directory('${base.path}/zm_ai_videos');
    if (!await directory.exists()) {
      await directory.create(recursive: true);
    }
    return directory;
  }

  Future<File> _indexFile() async {
    final directory = await _directory();
    return File('${directory.path}/index.json');
  }

  Future<List<ZmVideoClip>> load() async {
    try {
      final file = await _indexFile();
      if (!await file.exists()) return <ZmVideoClip>[];
      final decoded = jsonDecode(await file.readAsString());
      if (decoded is! List) return <ZmVideoClip>[];
      final clips = <ZmVideoClip>[];
      for (final item in decoded) {
        final clip = ZmVideoClip.fromJson(item);
        if (clip == null) continue;
        if (!await File(clip.path).exists()) continue;
        clips.add(clip);
      }
      return clips;
    } catch (_) {
      return <ZmVideoClip>[];
    }
  }

  Future<List<ZmVideoClip>> add({
    required String prompt,
    required Uint8List bytes,
    DateTime? now,
  }) async {
    final directory = await _directory();
    final stamp = now ?? DateTime.now();
    final id = 'vid-${stamp.microsecondsSinceEpoch}';
    final file = File('${directory.path}/$id.mp4');
    await file.writeAsBytes(bytes, flush: true);
    final clip = ZmVideoClip(
      id: id,
      prompt: prompt.trim(),
      path: file.path,
      createdAt: stamp.toIso8601String(),
    );
    final clips = <ZmVideoClip>[clip, ...await load()];
    final kept = clips.take(maxClips).toList();
    for (final dropped in clips.skip(maxClips)) {
      try {
        final droppedFile = File(dropped.path);
        if (await droppedFile.exists()) await droppedFile.delete();
      } catch (_) {
        // A file that is already gone is not a problem.
      }
    }
    await _write(kept);
    return kept;
  }

  Future<void> _write(List<ZmVideoClip> clips) async {
    final file = await _indexFile();
    await file.writeAsString(
      jsonEncode(clips.map((clip) => clip.toJson()).toList()),
      flush: true,
    );
  }
}
