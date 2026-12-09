/// The assistant is asked for plain conversational text, but a model can still
/// slip a markdown marker into an answer. Everything that reaches a bubble goes
/// through here, so the user never sees literal asterisks, hashes or backticks.
String withoutMarkdown(String value) {
  if (value.isEmpty) return value;
  var text = value.replaceAll(RegExp(r'\*\*|__|`'), '');
  text = text.replaceAll(RegExp(r'^\s{0,3}#{1,6}\s*', multiLine: true), '');
  text = text.replaceAll(RegExp(r'\*([^*\n]+)\*'), r'$1');
  text = text.replaceAll(RegExp(r'^\s{0,3}[-*]\s+', multiLine: true), '• ');
  return text;
}

/// Code mode returns fenced code. The fences have to survive so the bubble can
/// show the code in a monospace block, so only the prose around them is cleaned.
/// A fence that is still open while the answer streams stays a fence.
String withoutMarkdownKeepingCode(String value) {
  if (value.isEmpty || !value.contains('```')) return withoutMarkdown(value);
  final parts = value.split('```');
  final buffer = StringBuffer();
  for (var index = 0; index < parts.length; index += 1) {
    final part = parts[index];
    if (index.isOdd) {
      buffer.write('```');
      buffer.write(part);
      buffer.write('```');
    } else {
      buffer.write(withoutMarkdown(part));
    }
  }
  return buffer.toString();
}
