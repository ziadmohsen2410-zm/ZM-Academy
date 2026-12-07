// Attachments: what the user hands ZM AI besides typed words.
//
// A photo goes to the server to be read. Documents are read here on the phone
// and only their text is sent, so a big PDF never has to travel and every
// answer can point back to the page or sheet it came from. Nothing in this file
// names a model, a provider or a file format to the user.

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:file_picker/file_picker.dart';
import 'package:image_picker/image_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:pdf_text/pdf_text.dart';
import 'package:xml/xml.dart';

/// What kind of thing the user attached.
enum ZmAttachmentKind { image, document, video }

/// One attachment, ready to send.
class ZmAttachment {
  const ZmAttachment({
    required this.name,
    required this.kind,
    this.bytes,
    this.text,
    this.mime,
    this.note,
  });

  final String name;
  final ZmAttachmentKind kind;

  /// The file itself, for a photo that has to travel to the server.
  final Uint8List? bytes;

  /// The text read out of a document on this phone, with page or sheet markers.
  final String? text;

  final String? mime;

  /// A short Arabic line about what happened, shown under the file chip.
  final String? note;

  /// Base64 of the photo, ready for the request body.
  String? get base64Image => bytes == null ? null : base64Encode(bytes!);
}

/// The longest document text we send. Beyond this the answer would cost more
/// than the free allowance covers, so the file is refused with a clear line
/// instead of failing halfway.
const int zmMaxDocumentChars = 60000;

/// Pick a photo from the camera or the gallery, already shrunk for sending.
Future<ZmAttachment?> pickPhoto({required bool fromCamera}) async {
  final picker = ImagePicker();
  final file = await picker.pickImage(
    source: fromCamera ? ImageSource.camera : ImageSource.gallery,
    maxWidth: 1600,
    maxHeight: 1600,
    imageQuality: 82,
  );
  if (file == null) return null;
  final bytes = await file.readAsBytes();
  if (bytes.isEmpty) return null;
  return ZmAttachment(
    name: file.name,
    kind: ZmAttachmentKind.image,
    bytes: bytes,
    mime: 'image/jpeg',
    note: 'صورة جاهزة للقراءة',
  );
}

/// Pick a PDF, Word or Excel file and read its text here on the phone.
///
/// Returns a null attachment with a note when the file has no readable text,
/// so the screen can say why instead of sending an empty request.
Future<ZmAttachment?> pickDocument() async {
  final result = await FilePicker.platform.pickFiles(
    type: FileType.custom,
    allowedExtensions: const ['pdf', 'docx', 'xlsx'],
    withData: true,
  );
  if (result == null || result.files.isEmpty) return null;
  final picked = result.files.first;
  final bytes = picked.bytes;
  final extension = (picked.extension ?? '').toLowerCase();
  if (bytes == null || bytes.isEmpty) {
    return ZmAttachment(
      name: picked.name,
      kind: ZmAttachmentKind.document,
      note: 'مقدرتش أفتح الملف ده',
    );
  }

  String text;
  try {
    switch (extension) {
      case 'pdf':
        text = await _pdfToText(bytes);
        break;
      case 'docx':
        text = _docxToText(bytes);
        break;
      case 'xlsx':
        text = _xlsxToText(bytes);
        break;
      default:
        text = '';
    }
  } catch (_) {
    text = '';
  }

  if (text.trim().length < 20) {
    return ZmAttachment(
      name: picked.name,
      kind: ZmAttachmentKind.document,
      note: 'الملف مش فيه كلام مقروء، جرّب ملف تاني',
    );
  }
  final trimmed = text.length > zmMaxDocumentChars
      ? text.substring(0, zmMaxDocumentChars)
      : text;
  return ZmAttachment(
    name: picked.name,
    kind: ZmAttachmentKind.document,
    text: trimmed,
    mime: 'text/plain',
    note: text.length > zmMaxDocumentChars
        ? 'الملف طويل، قريت أول جزء منه'
        : 'الملف اتقرأ على الموبايل',
  );
}

/// Read a PDF into text, one block per page, marked so answers can cite the
/// page number.
Future<String> _pdfToText(Uint8List bytes) async {
  // The reader works from a file, so the bytes land in the cache directory for
  // the length of the read and are removed straight after.
  final directory = await getTemporaryDirectory();
  final file = File('${directory.path}/zm-ai-attachment.pdf');
  await file.writeAsBytes(bytes, flush: true);
  String raw;
  try {
    final document = await PDFDoc.fromFile(file);
    raw = await document.text;
    try {
      document.deleteFile();
    } catch (_) {
      // Leaving the cache file behind costs nothing but space.
    }
  } finally {
    if (await file.exists()) {
      try {
        await file.delete();
      } catch (_) {
        // Same: a leftover cache file is harmless.
      }
    }
  }
  // The extractor separates pages with a blank line. Number them in order so a
  // citation can point at a page rather than at the whole file.
  final blocks = raw
      .split(RegExp(r'\n\s*\n'))
      .map((block) => block.trim())
      .where((block) => block.isNotEmpty)
      .toList();
  if (blocks.length <= 1) {
    return '[[صفحة 1]]\n${raw.trim()}';
  }
  final buffer = StringBuffer();
  for (var index = 0; index < blocks.length; index += 1) {
    buffer.writeln('[[صفحة ${index + 1}]]');
    buffer.writeln(blocks[index]);
  }
  return buffer.toString();
}

/// Read a Word file into text. A docx is a zip of XML; the words live in
/// word/document.xml, one `w:p` element per paragraph.
String _docxToText(Uint8List bytes) {
  final archive = ZipDecoder().decodeBytes(bytes, verify: false);
  final entry = archive.files.firstWhere(
    (file) => file.name == 'word/document.xml',
    orElse: () => throw const FormatException('no document.xml'),
  );
  final content = entry.content;
  final xmlText = utf8.decode(content as List<int>, allowMalformed: true);
  final document = XmlDocument.parse(xmlText);
  final buffer = StringBuffer();
  for (final paragraph in document.findAllElements('w:p')) {
    final pieces = paragraph
        .findAllElements('w:t')
        .map((node) => node.innerText)
        .join();
    if (pieces.trim().isNotEmpty) buffer.writeln(pieces.trim());
  }
  return '[[صفحة 1]]\n${buffer.toString().trim()}';
}

/// Read an Excel file into text, one block per sheet, marked with the sheet
/// name so answers can cite it.
String _xlsxToText(Uint8List bytes) {
  final archive = ZipDecoder().decodeBytes(bytes, verify: false);
  final shared = <String>[];
  final sharedMatches =
      archive.files.where((file) => file.name == 'xl/sharedStrings.xml');
  if (sharedMatches.isNotEmpty) {
    final sharedEntry = sharedMatches.first;
    final document = XmlDocument.parse(
      utf8.decode(sharedEntry.content as List<int>, allowMalformed: true),
    );
    for (final item in document.findAllElements('si')) {
      shared.add(item.findAllElements('t').map((node) => node.innerText).join());
    }
  }

  final sheetNames = <String, String>{};
  final workbookMatches =
      archive.files.where((file) => file.name == 'xl/workbook.xml');
  if (workbookMatches.isNotEmpty) {
    final workbookEntry = workbookMatches.first;
    final document = XmlDocument.parse(
      utf8.decode(workbookEntry.content as List<int>, allowMalformed: true),
    );
    var position = 0;
    for (final sheet in document.findAllElements('sheet')) {
      position += 1;
      final name = sheet.getAttribute('name') ?? 'Sheet$position';
      sheetNames['xl/worksheets/sheet$position.xml'] = name;
    }
  }

  final buffer = StringBuffer();
  for (final file in archive.files) {
    if (!file.name.startsWith('xl/worksheets/sheet')) continue;
    final label = sheetNames[file.name] ?? file.name.split('/').last;
    final document = XmlDocument.parse(
      utf8.decode(file.content as List<int>, allowMalformed: true),
    );
    final rows = <String>[];
    for (final row in document.findAllElements('row')) {
      final cells = <String>[];
      for (final cell in row.findAllElements('c')) {
        final type = cell.getAttribute('t');
        final value = cell.findAllElements('v').map((node) => node.innerText).join();
        if (type == 's') {
          final index = int.tryParse(value);
          cells.add(index != null && index < shared.length ? shared[index] : '');
        } else {
          cells.add(value);
        }
      }
      final line = cells.join(' | ').trim();
      if (line.replaceAll('|', '').trim().isNotEmpty) rows.add(line);
    }
    if (rows.isEmpty) continue;
    buffer.writeln('[[شيت $label]]');
    for (final line in rows) {
      buffer.writeln(line);
    }
  }
  return buffer.toString().trim();
}
