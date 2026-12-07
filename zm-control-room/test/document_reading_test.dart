// Word and Excel files are read on the phone, not on the server. These tests
// build a tiny file of each kind in memory and check the words come out with
// their page and sheet markers, which is what the answer cites.

import 'dart:convert';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zm_control_room/attachments.dart';

Uint8List zipOf(Map<String, String> files) {
  final archive = Archive();
  files.forEach((name, body) {
    final bytes = utf8.encode(body);
    archive.addFile(ArchiveFile(name, bytes.length, bytes));
  });
  final encoded = ZipEncoder().encode(archive);
  if (encoded == null) throw StateError('could not build the test file');
  return Uint8List.fromList(encoded);
}

void main() {
  test('a Word file comes out paragraph by paragraph', () {
    final docx = zipOf({
      'word/document.xml': '''
<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>العقد يبدأ في أول يناير</w:t></w:r></w:p>
    <w:p><w:r><w:t>قيمة الإيجار 4500 جنيه</w:t></w:r></w:p>
  </w:body>
</w:document>''',
    });

    final text = readDocxText(docx);

    expect(text, contains('العقد يبدأ في أول يناير'));
    expect(text, contains('قيمة الإيجار 4500 جنيه'));
    expect(text, contains('[[صفحة 1]]'));
  });

  test('an Excel file comes out sheet by sheet with its numbers', () {
    final xlsx = zipOf({
      'xl/workbook.xml': '''
<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheets><sheet name="المصاريف" sheetId="1"/></sheets>
</workbook>''',
      'xl/sharedStrings.xml': '''
<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>البند</t></si>
  <si><t>إيجار</t></si>
</sst>''',
      'xl/worksheets/sheet1.xml': '''
<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row>
    <row><c t="s"><v>0</v></c><c><v>4500</v></c></row>
  </sheetData>
</worksheet>''',
    });

    final text = readXlsxText(xlsx);

    expect(text, contains('[[شيت المصاريف]]'));
    expect(text, contains('البند | إيجار'));
    expect(text, contains('البند | 4500'));
  });

  test('a file that is not really a document fails instead of inventing text', () {
    expect(() => readDocxText(Uint8List.fromList(utf8.encode('not a zip'))), throwsA(anything));
  });
}
