import 'package:flutter/material.dart';
import 'api_client.dart';

class DataModulePage extends StatefulWidget {
  const DataModulePage({super.key, required this.title, required this.path, required this.listKey, required this.token});
  final String title;
  final String path;
  final String listKey;
  final String token;

  @override
  State<DataModulePage> createState() => _DataModulePageState();
}

class _DataModulePageState extends State<DataModulePage> {
  final _api = ApiClient();
  bool _loading = true;
  String? _error;
  List<dynamic> _items = [];

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final data = await _api.get(widget.path, token: widget.token);
      final list = data[widget.listKey];
      if (!mounted) return;
      setState(() => _items = list is List ? list : []);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String _label(dynamic item) {
    if (item is! Map) return item.toString();
    for (final key in ['title', 'name', 'display_name', 'subject', 'message']) {
      final value = item[key];
      if (value != null && value.toString().trim().isNotEmpty) return value.toString();
    }
    return 'عنصر من الأكاديمية';
  }

  String _subtitle(dynamic item) {
    if (item is! Map) return '';
    final parts = <String>[];
    for (final key in ['description', 'grade', 'status', 'created_at', 'starts_at']) {
      final value = item[key];
      if (value != null && value.toString().isNotEmpty) parts.add(value.toString());
    }
    return parts.join(' • ');
  }

  @override
  void dispose() { _api.close(); super.dispose(); }

  @override
  Widget build(BuildContext context) => Scaffold(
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
        : _items.isEmpty
          ? Center(child: Text('لا توجد بيانات متاحة في قسم ${widget.title} حاليًا.'))
          : ListView.builder(
              padding: const EdgeInsets.all(16),
              itemCount: _items.length,
              itemBuilder: (context, index) {
                final item = _items[index];
                return Card(child: ListTile(
                  leading: const Icon(Icons.article_outlined, color: Color(0xFFD9A441)),
                  title: Text(_label(item)),
                  subtitle: Text(_subtitle(item)),
                ));
              },
            ),
  );
}
