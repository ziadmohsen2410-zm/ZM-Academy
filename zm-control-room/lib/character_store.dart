// The characters the person saves so a picture keeps describing the same person.
//
// A character is a name and a fixed description. The description is added to
// whatever the person types, so the words about that person are the same every
// time, and the picture stops drifting between one request and the next.
//
// The face itself is not guaranteed to repeat: the image models this app can
// reach do not take a reference picture yet, so a saved character fixes the
// description, not the likeness. The tab says that in plain words rather than
// promising something it cannot keep.
//
// The root is injectable so this can be tested without the platform channel that
// `getApplicationDocumentsDirectory` needs.

import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';

/// One saved person: a short name the person recognises, and the words that
/// describe them.
class ZmCharacter {
  const ZmCharacter({
    required this.id,
    required this.name,
    required this.description,
  });

  final String id;
  final String name;
  final String description;

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'description': description,
      };

  /// Returns null for anything that is not a complete record, so one bad row
  /// cannot take the whole list down with it.
  static ZmCharacter? fromJson(Object? value) {
    if (value is! Map) return null;
    final id = value['id'];
    final name = value['name'];
    final description = value['description'];
    if (id is! String || name is! String || description is! String) return null;
    if (id.isEmpty || name.trim().isEmpty || description.trim().isEmpty) return null;
    return ZmCharacter(
      id: id,
      name: name.trim(),
      description: description.trim(),
    );
  }
}

/// Where the saved characters live: one small JSON file in the app's folder.
class ZmCharacterStore {
  ZmCharacterStore({Directory? root}) : _root = root;

  /// A short list stays usable in a picker, and keeps the file small.
  static const int maxCharacters = 12;

  /// Long enough for wardrobe, age, build and a couple of marks; short enough
  /// to leave room in the prompt the server accepts.
  static const int maxDescription = 300;

  final Directory? _root;

  Future<File> _file() async {
    final base = _root ?? await getApplicationDocumentsDirectory();
    final directory = Directory('${base.path}/zm_ai');
    if (!await directory.exists()) {
      await directory.create(recursive: true);
    }
    return File('${directory.path}/characters.json');
  }

  Future<List<ZmCharacter>> load() async {
    try {
      final file = await _file();
      if (!await file.exists()) return <ZmCharacter>[];
      final decoded = jsonDecode(await file.readAsString());
      if (decoded is! List) return <ZmCharacter>[];
      final characters = <ZmCharacter>[];
      for (final item in decoded) {
        final character = ZmCharacter.fromJson(item);
        if (character != null) characters.add(character);
      }
      return characters;
    } catch (_) {
      return <ZmCharacter>[];
    }
  }

  Future<List<ZmCharacter>> _write(List<ZmCharacter> characters) async {
    final file = await _file();
    await file.writeAsString(
      jsonEncode(characters.take(maxCharacters).map((item) => item.toJson()).toList()),
      flush: true,
    );
    return characters.take(maxCharacters).toList();
  }

  /// Saves a character at the front of the list. A character with the same name
  /// replaces the old one, so a typo is fixed by saving again rather than by
  /// ending up with two near-identical entries.
  Future<List<ZmCharacter>> add({
    required String name,
    required String description,
    DateTime? now,
  }) async {
    final cleanName = name.trim();
    final cleanDescription = description.trim();
    if (cleanName.isEmpty || cleanDescription.isEmpty) return load();
    final stamp = now ?? DateTime.now();
    final character = ZmCharacter(
      id: 'char-${stamp.microsecondsSinceEpoch}',
      name: cleanName,
      description: cleanDescription.length > maxDescription
          ? cleanDescription.substring(0, maxDescription)
          : cleanDescription,
    );
    final existing = await load();
    final kept = existing.where((item) => item.name != cleanName).toList();
    return _write(<ZmCharacter>[character, ...kept]);
  }

  Future<List<ZmCharacter>> remove(String id) async {
    final existing = await load();
    return _write(existing.where((item) => item.id != id).toList());
  }
}

/// The words that actually go to the model: what the person typed, then the
/// saved character underneath it.
///
/// Kept as one function so the tab and its test agree on the exact wording, and
/// so the server's 600 character limit is respected here rather than failing
/// there.
String composeImagePrompt(String prompt, ZmCharacter? character, {int limit = 1000}) {
  final base = prompt.trim();
  final clause = character?.description.trim() ?? '';
  if (clause.isEmpty) return base.length > limit ? base.substring(0, limit) : base;
  final tail = '\n\nالشخصية: $clause';
  final room = limit - tail.length;
  if (room <= 0) return tail.trim().substring(0, limit);
  final head = base.length > room ? base.substring(0, room) : base;
  return '$head$tail';
}
