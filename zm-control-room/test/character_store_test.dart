// A saved character has to survive a restart and has to change the words that
// go to the model. Both are checked here against a temporary folder, so the test
// needs no phone.

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:zm_control_room/character_store.dart';

void main() {
  late Directory root;
  late ZmCharacterStore store;

  setUp(() async {
    root = await Directory.systemTemp.createTemp('zm-characters');
    store = ZmCharacterStore(root: root);
  });

  tearDown(() async {
    if (await root.exists()) await root.delete(recursive: true);
  });

  test('a saved character comes back after a restart', () async {
    await store.add(
      name: 'أستاذ الفلسفة',
      description: 'شاب مصري في العشرين، شعر أسود قصير، قميص كحلي، نظرة هادية',
      now: DateTime(2026, 12, 14, 11, 0),
    );
    final reopened = ZmCharacterStore(root: root);
    final characters = await reopened.load();
    expect(characters.length, 1);
    expect(characters.first.name, 'أستاذ الفلسفة');
    expect(characters.first.description, contains('قميص كحلي'));
  });

  test('saving the same name again replaces the old words instead of duplicating them', () async {
    await store.add(name: 'سارة', description: 'بنت في التاسعة، شعر مجدول', now: DateTime(2026, 12, 14, 11, 0));
    await store.add(name: 'سارة', description: 'بنت في العاشرة، شعر مجدول وشنطة صفراء', now: DateTime(2026, 12, 14, 11, 5));
    final characters = await store.load();
    expect(characters.length, 1);
    expect(characters.first.description, contains('شنطة صفراء'));
  });

  test('a broken record is skipped, not fatal', () async {
    final directory = Directory('${root.path}/zm_ai');
    await directory.create(recursive: true);
    await File('${directory.path}/characters.json').writeAsString('[{"id":"x"},{"id":"y","name":"","description":"z"}]');
    expect(await store.load(), isEmpty);
  });

  test('the character words are added under what the person typed', () {
    const character = ZmCharacter(id: 'c1', name: 'زياد', description: 'شاب مصري، قميص كحلي');
    final composed = composeImagePrompt('مدرس بيشرح فلسفة', character);
    expect(composed.startsWith('مدرس بيشرح فلسفة'), isTrue);
    expect(composed, contains('الشخصية: شاب مصري، قميص كحلي'));
  });

  test('with no character the prompt is untouched', () {
    expect(composeImagePrompt('  قطة بتلعب  ', null), 'قطة بتلعب');
  });

  test('the composed prompt never passes the length the server accepts', () {
    final long = 'ا' * 700;
    final character = ZmCharacter(id: 'c1', name: 'طويل', description: 'ب' * 300);
    expect(composeImagePrompt(long, character).length, lessThanOrEqualTo(1000));
  });
}
