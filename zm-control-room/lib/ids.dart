// Identifier helpers.
//
// The conversation API only accepts a v4 UUID as an id, so the app has to make
// one itself before it can save anything. `Random.secure` is enough: the id is
// never a secret, it only has to be unique and the right shape.

import 'dart:math';

/// A random v4 UUID, lowercase, with the version and variant bits set.
String newUuidV4([Random? source]) {
  final random = source ?? Random.secure();
  final bytes = List<int>.generate(16, (_) => random.nextInt(256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  final buffer = StringBuffer();
  for (var index = 0; index < 16; index += 1) {
    if (index == 4 || index == 6 || index == 8 || index == 10) buffer.write('-');
    buffer.write(bytes[index].toRadixString(16).padLeft(2, '0'));
  }
  return buffer.toString();
}

/// The shape the server checks: 8-4-4-4-12 hex, version 1-8, variant 89ab.
final RegExp uuidV4Pattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
);
