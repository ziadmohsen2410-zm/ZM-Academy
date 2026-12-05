import 'dart:convert';
import 'package:flutter/material.dart';
import 'api_client.dart';

class StudentExamsPage extends StatefulWidget {
  const StudentExamsPage({super.key, required this.token});
  final String token;
  @override
  State<StudentExamsPage> createState() => _StudentExamsPageState();
}

class _StudentExamsPageState extends State<StudentExamsPage> {
  final _api = ApiClient();
  bool _loading = true, _busy = false;
  String? _error, _message;
  List<dynamic> _exams = [], _questions = [];
  int? _attemptId;
  Map<String, dynamic> _answers = {};

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final d = await _api.get('/api/student/platform/exams', token: widget.token);
      if (mounted) setState(() { _exams = d['exams'] is List ? d['exams'] as List : []; });
    } catch (e) {
      if (mounted) setState(() { _error = e.toString().replaceFirst('Exception: ', ''); });
    } finally {
      if (mounted) setState(() { _loading = false; });
    }
  }

  Future<void> _open(dynamic exam) async {
    setState(() { _busy = true; _message = null; });
    try {
      final active = int.tryParse((exam['active_attempt_id'] ?? '').toString());
      final id = int.tryParse((exam['id'] ?? '').toString());
      if (id == null) throw Exception('رقم الاختبار غير صالح.');
      final d = active != null
          ? await _api.get('/api/student/platform/exam-attempts/' + active.toString(), token: widget.token)
          : await _api.post('/api/student/platform/exams/' + id.toString() + '/start', {}, token: widget.token);
      if (mounted) {
        setState(() {
          _attemptId = int.tryParse((d['attempt_id'] ?? active ?? '').toString());
          _questions = d['questions'] is List ? d['questions'] as List : [];
          _answers = d['answers'] is Map ? Map<String, dynamic>.from(d['answers'] as Map) : {};
        });
      }
    } catch (e) {
      if (mounted) setState(() { _message = e.toString().replaceFirst('Exception: ', ''); });
    } finally {
      if (mounted) setState(() { _busy = false; });
    }
  }

  Future<void> _save() async {
    if (_attemptId == null) return;
    setState(() { _busy = true; });
    try {
      await _api.put('/api/student/platform/exam-attempts/' + _attemptId.toString() + '/answers',
          {'answers': _answers}, token: widget.token);
      if (mounted) setState(() { _message = 'تم حفظ الإجابات.'; });
    } catch (e) {
      if (mounted) setState(() { _message = e.toString().replaceFirst('Exception: ', ''); });
    } finally {
      if (mounted) setState(() { _busy = false; });
    }
  }

  Future<void> _submit() async {
    if (_attemptId == null) return;
    final yes = await showDialog<bool>(context: context, builder: (c) => AlertDialog(
      title: const Text('تأكيد التسليم'),
      content: const Text('بعد التسليم لن تتمكن من تعديل إجابات هذه المحاولة.'),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('رجوع')),
        FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('تسليم')),
      ],
    ));
    if (yes != true) return;
    setState(() { _busy = true; });
    try {
      final path = '/api/student/platform/exam-attempts/' + _attemptId.toString();
      await _api.put(path + '/answers', {'answers': _answers}, token: widget.token);
      final d = await _api.post(path + '/submit', {'answers': _answers}, token: widget.token);
      if (!mounted) return;
      setState(() {
        _attemptId = null;
        _questions = [];
        _answers = {};
        _message = d['results_pending_manual'] == true
            ? 'تم التسليم، والإجابات المقالية بانتظار تصحيح المدرس.'
            : d['score'] == null
                ? 'تم تسليم الاختبار.'
                : 'النتيجة: ' + d['score'].toString() + ' / ' + d['max_score'].toString();
      });
      await _load();
    } catch (e) {
      if (mounted) setState(() { _message = e.toString().replaceFirst('Exception: ', ''); });
    } finally {
      if (mounted) setState(() { _busy = false; });
    }
  }

  Future<void> _result(dynamic exam) async {
    final id = int.tryParse((exam['last_attempt_id'] ?? '').toString());
    if (id == null) return;
    setState(() { _busy = true; });
    try {
      final d = await _api.get('/api/student/platform/exam-attempts/' + id.toString() + '/result', token: widget.token);
      if (mounted) {
        setState(() {
          _message = d['results_pending_manual'] == true ? 'الاختبار بانتظار التصحيح.'
              : d['results_hidden'] == true ? 'النتيجة مخفية حسب إعدادات الاختبار.'
              : d['score'] == null ? 'لم يتم اعتماد النتيجة بعد.'
              : 'النتيجة النهائية: ' + d['score'].toString() + ' / ' + d['max_score'].toString();
        });
      }
    } catch (e) {
      if (mounted) setState(() { _message = e.toString().replaceFirst('Exception: ', ''); });
    } finally {
      if (mounted) setState(() { _busy = false; });
    }
  }

  Widget _question(dynamic q, int i) {
    final id = q['id'].toString();
    final type = (q['type'] ?? 'essay').toString();
    final value = _answers[id];
    final heading = (i + 1).toString() + '. ' + (q['question_text'] ?? '').toString();
    if (type == 'true_false') {
      return Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(
        crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(heading, style: const TextStyle(fontWeight: FontWeight.bold)),
          RadioListTile<bool>(value: true, groupValue: value is bool ? value : null,
            title: const Text('صح'), onChanged: (v) { setState(() { _answers[id] = v; }); }),
          RadioListTile<bool>(value: false, groupValue: value is bool ? value : null,
            title: const Text('خطأ'), onChanged: (v) { setState(() { _answers[id] = v; }); }),
        ],
      )));
    }
    if (type == 'mcq') {
      final opts = q['options'] is List ? q['options'] as List : <dynamic>[];
      final encoded = opts.map((x) => jsonEncode(x)).toList();
      final selected = value == null ? null : jsonEncode(value);
      return Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(
        crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(heading, style: const TextStyle(fontWeight: FontWeight.bold)),
          DropdownButtonFormField<String>(
            value: encoded.contains(selected) ? selected : null,
            items: List.generate(opts.length, (n) => DropdownMenuItem(
              value: encoded[n], child: Text(opts[n] is String ? opts[n].toString() : encoded[n]))),
            onChanged: (v) { if (v != null) setState(() { _answers[id] = jsonDecode(v); }); },
            decoration: const InputDecoration(labelText: 'اختر الإجابة'),
          ),
        ],
      )));
    }
    return Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(
      crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(heading, style: const TextStyle(fontWeight: FontWeight.bold)),
        TextFormField(initialValue: value?.toString() ?? '', minLines: 3, maxLines: 7,
          decoration: const InputDecoration(hintText: 'اكتب إجابتك', border: OutlineInputBorder()),
          onChanged: (v) { _answers[id] = v; }),
      ],
    )));
  }

  @override
  void dispose() { _api.close(); super.dispose(); }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('الامتحانات'), actions: [
      IconButton(onPressed: _loading ? null : _load, icon: const Icon(Icons.refresh)),
    ]),
    body: _loading ? const Center(child: CircularProgressIndicator())
      : _error != null ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center)))
      : ListView(padding: const EdgeInsets.all(16), children: [
        if (_message != null) Card(child: Padding(padding: const EdgeInsets.all(12), child: Text(_message!))),
        if (_attemptId != null) ...[
          Text('محاولة رقم ' + _attemptId.toString(), style: Theme.of(context).textTheme.titleLarge),
          for (var i = 0; i < _questions.length; i++) _question(_questions[i], i),
          OutlinedButton.icon(onPressed: _busy ? null : _save, icon: const Icon(Icons.save), label: const Text('حفظ الإجابات')),
          FilledButton.icon(onPressed: _busy ? null : _submit, icon: const Icon(Icons.send), label: const Text('تسليم الاختبار')),
        ] else if (_exams.isEmpty)
          const Padding(padding: EdgeInsets.all(24), child: Text('لا توجد اختبارات منشورة حاليًا.'))
        else
          for (final exam in _exams) Card(child: Padding(padding: const EdgeInsets.all(14), child: Column(
            crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text((exam['title'] ?? 'اختبار').toString(), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
              Text('المدة: ' + (exam['duration_minutes'] ?? '-').toString() + ' دقيقة • المحاولات: ' +
                (exam['my_attempts'] ?? 0).toString() + '/' + (exam['attempts_allowed'] ?? 1).toString()),
              Wrap(spacing: 8, children: [
                FilledButton(onPressed: _busy ? null : () => _open(exam),
                  child: Text(exam['active_attempt_id'] != null ? 'استكمال الاختبار' : 'بدء الاختبار')),
                if (exam['last_attempt_id'] != null && ['submitted', 'graded'].contains(exam['last_attempt_status']))
                  OutlinedButton(onPressed: _busy ? null : () => _result(exam), child: const Text('عرض النتيجة')),
              ]),
            ],
          ))),
        if (_busy) const LinearProgressIndicator(),
      ]),
  );
}
