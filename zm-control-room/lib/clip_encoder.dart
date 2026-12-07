// ignore_for_file: deprecated_member_use

import 'dart:typed_data';

import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';

/// Renders one image into a short silent clip on the device.
///
/// The encoder lives in the Android app (MediaCodec + MediaMuxer, no GPL
/// dependency) and is reached through this channel.
const MethodChannel zmClipChannel = MethodChannel('zm_ai/clip');

Future<String> renderImageClip(
  Uint8List imageBytes, {
  int width = 720,
  int height = 1280,
  int durationMs = 3500,
  int fps = 30,
}) async {
  final directory = await getTemporaryDirectory();
  final outputPath =
      '${directory.path}/zm-ai-clip-${DateTime.now().millisecondsSinceEpoch}.mp4';
  final path = await zmClipChannel.invokeMethod<String>('renderClip', {
    'image': imageBytes,
    'outputPath': outputPath,
    'width': width,
    'height': height,
    'durationMs': durationMs,
    'fps': fps,
  });
  return path ?? outputPath;
}
