// Flutter's latest stable channel flags the standard Material import as deprecated.
// ignore_for_file: deprecated_member_use

// The one place the user is asked what to attach. Shared by اسأل and ابحث so
// the wording and the options stay identical.

import 'package:flutter/material.dart';

import 'attachments.dart';
import 'zm_theme.dart';

/// Ask what to attach, then read it. Returns null when the user backs out.
///
/// `allowPhotos` is false until a vision model that actually reads pictures is
/// chosen: a button that always ends in "مقدرتش أقرأ الصورة" is worse than no
/// button. The photo code is still here, behind the flag.
Future<ZmAttachment?> pickAttachment(BuildContext context, {bool allowPhotos = true}) async {
  final choice = await showModalBottomSheet<String>(
    context: context,
    backgroundColor: ZmColors.surfaceHi,
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(ZmRadius.sheet),
    ),
    builder: (sheetContext) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const SizedBox(height: 8),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('إرفاق ملف',
                    style: TextStyle(color: ZmColors.text, fontSize: ZmType.title,
                        fontWeight: FontWeight.w700)),
                const SizedBox(height: 2),
                Text(allowPhotos ? 'ملف PDF أو Word أو Excel، أو صورة' : 'PDF أو Word أو Excel',
                    style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
              ],
            ),
          ),
          if (allowPhotos) ...[
            ListTile(
              leading: Icon(Icons.photo_camera_outlined, color: ZmColors.brand),
              title: const Text('صورة من الكاميرا'),
              onTap: () => Navigator.of(sheetContext).pop('camera'),
            ),
            ListTile(
              leading: Icon(Icons.photo_library_outlined, color: ZmColors.brand),
              title: const Text('صورة من المعرض'),
              onTap: () => Navigator.of(sheetContext).pop('gallery'),
            ),
          ],
          ListTile(
            leading: Icon(Icons.attach_file, color: ZmColors.brand),
            title: const Text('ملف PDF أو Word أو Excel'),
            onTap: () => Navigator.of(sheetContext).pop('document'),
          ),
          const SizedBox(height: 8),
        ],
      ),
    ),
  );
  if (choice == null) return null;
  return switch (choice) {
    'camera' => pickPhoto(fromCamera: true),
    'gallery' => pickPhoto(fromCamera: false),
    _ => pickDocument(),
  };
}

/// A small removable chip that shows what is attached.
class AttachmentChip extends StatelessWidget {
  const AttachmentChip({super.key, required this.attachment, required this.onRemove});

  final ZmAttachment attachment;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final icon = attachment.kind == ZmAttachmentKind.image
        ? Icons.image_outlined
        : Icons.description_outlined;
    return Align(
      alignment: AlignmentDirectional.centerStart,
      child: Container(
        margin: const EdgeInsets.fromLTRB(12, 6, 12, 0),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: ZmColors.surface,
          borderRadius: BorderRadius.circular(ZmRadius.pill),
          border: Border.all(color: ZmColors.hairline),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 16, color: ZmColors.brand),
            const SizedBox(width: 6),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 190),
              child: Text(
                attachment.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: ZmColors.text, fontSize: ZmType.meta),
              ),
            ),
            const SizedBox(width: 4),
            InkWell(
              onTap: onRemove,
              child: Icon(Icons.close, size: 16, color: ZmColors.muted),
            ),
          ],
        ),
      ),
    );
  }
}
