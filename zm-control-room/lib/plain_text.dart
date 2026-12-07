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
