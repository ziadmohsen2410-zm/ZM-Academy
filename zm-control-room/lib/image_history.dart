// The pictures the صوّر tab has made, kept on the phone.
//
// The image itself is a PNG in the app's documents folder; the index is a small
// JSON file next to it holding the prompt and the time. Nothing leaves the
// device, and closing the app does not lose the pictures.
//
// The root is injectable so this can be tested without the platform channel
// that `getApplicationDocumentsDirectory` needs.

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:path_provider/path_provider.dart';

/// One picture and the words that asked for it.
class ZmImageTurn {
  const ZmImageTurn({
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

  /// Returns null for anything that is not a complete record, so one bad row
  /// cannot take the whole history down with it.
  static ZmImageTurn? fromJson(Object? value) {
    if (value is! Map) return null;
    final id = value['id'];
    final prompt = value['prompt'];
    final path = value['path'];
    final createdAt = value['createdAt'];
    if (id is! String || prompt is! String || path is! String) return null;
    return ZmImageTurn(
      id: id,
      prompt: prompt,
      path: path,
      createdAt: createdAt is String ? createdAt : '',
    );
  }
}

/// Where the صوّر history lives.
class ZmImageStore {
  ZmImageStore({Directory? root}) : _root = root;

  /// Enough history to scroll back through without filling the phone.
  static const int maxTurns = 40;

  final Directory? _root;

  Future<Directory> _directory() async {
    final base = _root ?? await getApplicationDocumentsDirectory();
    final directory = Directory('${base.path}/zm_ai_images');
    if (!await directory.exists()) {
      await directory.create(recursive: true);
    }
    return directory;
  }

  Future<File> _indexFile() async {
    final directory = await _directory();
    return File('${directory.path}/index.json');
  }

  /// Newest first, which is the order the tab shows them in.
  Future<List<ZmImageTurn>> load() async {
    try {
      final file = await _indexFile();
      if (!await file.exists()) return <ZmImageTurn>[];
      final decoded = jsonDecode(await file.readAsString());
      if (decoded is! List) return <ZmImageTurn>[];
      final turns = <ZmImageTurn>[];
      for (final item in decoded) {
        final turn = ZmImageTurn.fromJson(item);
        if (turn == null) continue;
        if (!await File(turn.path).exists()) continue;
        turns.add(turn);
      }
      return turns;
    } catch (_) {
      return <ZmImageTurn>[];
    }
  }

  /// Writes the picture, puts it at the front of the history, and prunes the
  /// oldest entries (and their files) once the cap is passed.
  Future<List<ZmImageTurn>> add({
    required String prompt,
    required Uint8List bytes,
    DateTime? now,
  }) async {
    final directory = await _directory();
    final stamp = now ?? DateTime.now();
    final id = 'img-${stamp.microsecondsSinceEpoch}';
    final file = File('${directory.path}/$id.png');
    await file.writeAsBytes(bytes, flush: true);
    final turn = ZmImageTurn(
      id: id,
      prompt: prompt.trim(),
      path: file.path,
      createdAt: stamp.toIso8601String(),
    );
    final turns = <ZmImageTurn>[turn, ...await load()];
    final kept = turns.take(maxTurns).toList();
    for (final dropped in turns.skip(maxTurns)) {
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

  Future<void> remove(String id) async {
    final turns = await load();
    final kept = <ZmImageTurn>[];
    for (final turn in turns) {
      if (turn.id == id) {
        try {
          final file = File(turn.path);
          if (await file.exists()) await file.delete();
        } catch (_) {
          // Nothing to clean up.
        }
        continue;
      }
      kept.add(turn);
    }
    await _write(kept);
  }

  Future<void> clear() async {
    for (final turn in await load()) {
      try {
        final file = File(turn.path);
        if (await file.exists()) await file.delete();
      } catch (_) {
        // Nothing to clean up.
      }
    }
    await _write(<ZmImageTurn>[]);
  }

  Future<void> _write(List<ZmImageTurn> turns) async {
    final file = await _indexFile();
    await file.writeAsString(
      jsonEncode(turns.map((turn) => turn.toJson()).toList()),
      flush: true,
    );
  }
}
