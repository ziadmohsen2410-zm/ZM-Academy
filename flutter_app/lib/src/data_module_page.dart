import 'package:flutter/material.dart';
import 'api_client.dart';

class DataModulePage extends StatefulWidget {
  const DataModulePage({super.key, required this.title, required this.path, required this.listKey, required this.token});
  final String title, path, listKey, token;
  @override
  State<DataModulePage> createState() => _DataModulePageState();
}

class _DataModulePageState extends State<DataModulePage> {
  final _api = ApiClient();
  bool _loading = true;
  String? _error;
  List<dynamic> _items = [];
  Map<String, dynamic> _summary = {};
  String _query = '';
  final _noticeTitle = TextEditingController();
  final _noticeBody = TextEditingController();
  bool _creating = false;
  bool get _isAdminNotifications => widget.path == '/api/admin/platform/notifications';

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final data = await _api.get(widget.path, token: widget.token);
      final value = data[widget.listKey];
      final List<dynamic> rows = value is List ? value : _firstList(data);
      final Map<String, dynamic> summary = value is Map
          ? Map<String, dynamic>.from(value)
          : <String, dynamic>{};
      if (!mounted) return;
      setState(() { _items = rows; _summary = summary; });
    } catch (e) {
      if (mounted) setState(() { _error = e.toString().replaceFirst('Exception: ', ''); });
    } finally {
      if (mounted) setState(() { _loading = false; });
    }
  }

  List<dynamic> _firstList(Map<String, dynamic> data) {
    for (final entry in data.entries) {
      if (entry.value is List) return entry.value as List<dynamic>;
    }
    return [];
  }

  String _label(dynamic item) {
    if (item is! Map) return item.toString();
    for (final key in ['title', 'name', 'display_name', 'username', 'subject', 'message', 'body', 'exam_title', 'action', 'path', 'file_name']) {
      final value = item[key];
      if (value != null && value.toString().trim().isNotEmpty) return value.toString();
    }
    return 'عنصر من الأكاديمية';
  }

  String _subtitle(dynamic item) {
    if (item is! Map) return '';
    final parts = <String>[];
    for (final key in ['description', 'grade', 'status', 'role', 'phone', 'created_at', 'starts_at', 'duration_minutes', 'price', 'views', 'clicks', 'is_active', 'payment_status', 'placement']) {
      final value = item[key];
      if (value != null && value.toString().isNotEmpty) {
        final suffix = key == 'price' ? ' جنيه' : key == 'duration_minutes' ? ' دقيقة' : '';
        parts.add(value.toString() + suffix);
      }
    }
    return parts.join(' • ');
  }

  Future<void> _markRead(dynamic item) async {
    if (item is! Map || item['id'] == null) return;
    final id = item['id'].toString();
    final endpoint = widget.path.startsWith('/api/parent/')
        ? '/api/parent/notifications/' + id + '/read'
        : '/api/student/platform/notifications/' + id + '/read';
    try {
      await _api.post(endpoint, {}, token: widget.token);
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
      );
    }
  }


  Future<void> _createNotification() async {
    final title = _noticeTitle.text.trim();
    final body = _noticeBody.text.trim();
    if (title.isEmpty || body.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('اكتب عنوان الإشعار ونصه أولًا.')),
      );
      return;
    }
    setState(() => _creating = true);
    try {
      await _api.post(widget.path, {
        'title': title, 'body': body, 'audience_type': 'all',
        'type': 'general', 'is_important': false,
      }, token: widget.token);
      _noticeTitle.clear();
      _noticeBody.clear();
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تم نشر الإشعار لجميع المستهدفين.')),
      );
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
      );
    } finally {
      if (mounted) setState(() => _creating = false);
    }
  }

  Future<void> _deleteNotification(dynamic item) async {
    if (item is! Map || item['id'] == null) return;
    final yes = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('حذف الإشعار'),
        content: const Text('سيتم حذف الإشعار نهائيًا من الأكاديمية.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('إلغاء')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('حذف')),
        ],
      ),
    );
    if (yes != true) return;
    try {
      await _api.delete(widget.path + '/' + item['id'].toString(), token: widget.token);
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
      );
    }
  }

  @override
  void dispose() {
    _noticeTitle.dispose();
    _noticeBody.dispose();
    _api.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final children = <Widget>[];
    if (_summary.isNotEmpty) {
      children.add(Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: _summary.entries.map((entry) => Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Text(entry.key + ': ' + entry.value.toString()),
            )).toList(),
          ),
        ),
      ));
    }
    final filteredItems = _items.where((item) => _query.trim().isEmpty ||
      (_label(item) + ' ' + _subtitle(item)).toLowerCase().contains(_query.trim().toLowerCase())).toList();
    for (final item in filteredItems) {
      final isNotification = widget.path.contains('notifications');
      final isUnread = item is Map && item['is_read'].toString() == '0';
      children.add(Card(
        child: ListTile(
          leading: const Icon(Icons.article_outlined, color: Color(0xFFD9A441)),
          title: Text(_label(item)),
          subtitle: Text(_subtitle(item)),
          trailing: _isAdminNotifications
              ? IconButton(
                  tooltip: 'حذف الإشعار',
                  onPressed: () => _deleteNotification(item),
                  icon: const Icon(Icons.delete_outline, color: Colors.redAccent),
                )
              : isNotification && isUnread
                  ? TextButton(onPressed: () => _markRead(item), child: const Text('تحديد كمقروء'))
                  : null,
          onTap: !_isAdminNotifications && isNotification && isUnread ? () => _markRead(item) : null,
        ),
      ));
    }

    return Scaffold(
      appBar: AppBar(title: Text(widget.title), actions: [
        IconButton(onPressed: _loading ? null : _load, icon: const Icon(Icons.refresh)),
      ]),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? Center(child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    Text(_error!, textAlign: TextAlign.center),
                    const SizedBox(height: 12),
                    FilledButton(onPressed: _load, child: const Text('إعادة المحاولة')),
                  ]),
                ))
              : Column(children: [
                  if (_isAdminNotifications) Card(
                    margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const Text('نشر إشعار جديد لكل المستخدمين',
                            style: TextStyle(fontWeight: FontWeight.bold)),
                          const SizedBox(height: 10),
                          TextField(controller: _noticeTitle,
                            decoration: const InputDecoration(labelText: 'عنوان الإشعار', border: OutlineInputBorder())),
                          const SizedBox(height: 8),
                          TextField(controller: _noticeBody, minLines: 2, maxLines: 4,
                            decoration: const InputDecoration(labelText: 'نص الإشعار', border: OutlineInputBorder())),
                          const SizedBox(height: 10),
                          FilledButton(
                            onPressed: _creating ? null : _createNotification,
                            child: _creating ? const CircularProgressIndicator() : const Text('نشر الإشعار'),
                          ),
                        ],
                      ),
                    ),
                  ),
                  if (_items.isNotEmpty) Padding(
                    padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                    child: TextField(
                      decoration: const InputDecoration(
                        prefixIcon: Icon(Icons.search),
                        hintText: 'بحث داخل القسم',
                        border: OutlineInputBorder(),
                      ),
                      onChanged: (value) => setState(() => _query = value),
                    ),
                  ),
                  Expanded(child: children.isEmpty
                    ? Center(child: Text('لا توجد بيانات متاحة في قسم ' + widget.title + ' حاليًا.'))
                    : ListView(padding: const EdgeInsets.all(16), children: children)),
                ]),
    );
  }
}
