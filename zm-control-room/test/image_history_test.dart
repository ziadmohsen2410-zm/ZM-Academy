// The صوّر history has to survive a restart, which is the whole point of it.
// These tests run the store against a temporary folder, so they need no phone.

import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:zm_control_room/ids.dart';
import 'package:zm_control_room/image_history.dart';

void main() {
  late Directory root;

  setUp(() async {
    root = await Directory.systemTemp.createTemp('zm_image_history_test');
  });

  tearDown(() async {
    if (await root.exists()) await root.delete(recursive: true);
  });

  Uint8List picture(int fill) => Uint8List.fromList(List<int>.filled(48, fill));

  test('a picture comes back after the app is reopened', () async {
    await ZmImageStore(root: root).add(prompt: 'قطة على الشباك', bytes: picture(9));

    final reopened = await ZmImageStore(root: root).load();

    expect(reopened, hasLength(1));
    expect(reopened.first.prompt, 'قطة على الشباك');
    expect(reopened.first.path.endsWith('.png'), isTrue);
    expect(await File(reopened.first.path).exists(), isTrue);
  });

  test('the newest picture is first', () async {
    final store = ZmImageStore(root: root);
    await store.add(prompt: 'الأولى', bytes: picture(1), now: DateTime(2026, 12, 7, 20, 0));
    await store.add(prompt: 'التانية', bytes: picture(2), now: DateTime(2026, 12, 7, 20, 1));

    final turns = await store.load();

    expect(turns.map((turn) => turn.prompt).toList(), ['التانية', 'الأولى']);
  });

  test('the oldest picture is dropped past the cap, file and all', () async {
    final store = ZmImageStore(root: root);
    late ZmImageTurn oldest;
    for (var index = 0; index < ZmImageStore.maxTurns + 2; index += 1) {
      final turns = await store.add(
        prompt: 'صورة $index',
        bytes: picture(index),
        now: DateTime(2026, 12, 7, 20, 0).add(Duration(minutes: index)),
      );
      if (index == 0) oldest = turns.last;
    }

    final turns = await store.load();

    expect(turns, hasLength(ZmImageStore.maxTurns));
    expect(await File(oldest.path).exists(), isFalse);
  });

  test('deleting a picture removes its file too', () async {
    final store = ZmImageStore(root: root);
    final turns = await store.add(prompt: 'هتتشال', bytes: picture(3));

    await store.remove(turns.first.id);

    expect(await store.load(), isEmpty);
    expect(await File(turns.first.path).exists(), isFalse);
  });

  test('a picture whose file disappeared is not offered', () async {
    final store = ZmImageStore(root: root);
    final turns = await store.add(prompt: 'ملف اتشال', bytes: picture(4));
    await File(turns.first.path).delete();

    expect(await store.load(), isEmpty);
  });

  test('a broken index does not take the tab down', () async {
    final directory = Directory('${root.path}/zm_ai_images');
    await directory.create(recursive: true);
    await File('${directory.path}/index.json').writeAsString('not json at all');

    expect(await ZmImageStore(root: root).load(), isEmpty);
  });

  test('conversation ids have the shape the server accepts', () {
    for (var index = 0; index < 20; index += 1) {
      expect(uuidV4Pattern.hasMatch(newUuidV4()), isTrue);
    }
    expect(uuidV4Pattern.hasMatch('conv-1765143600000'), isFalse);
  });
}
