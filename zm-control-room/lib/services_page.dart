// Flutter's latest stable channel currently flags the standard Material import as deprecated.
// ignore_for_file: deprecated_member_use

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'api_client.dart';
import 'zm_theme.dart';

/// The services centre: the free services ZM AI can call with no key, no card
/// and no account of his own. The phone only ever talks to the ZM AI server.
class ServicesPage extends StatefulWidget {
  const ServicesPage({super.key});

  @override
  State<ServicesPage> createState() => _ServicesPageState();
}

class _ServicesPageState extends State<ServicesPage> {
  final ZmApiClient _api = ZmApiClient();
  bool _loading = true;
  String? _notice;
  List<Map<String, dynamic>> _services = [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _api.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _notice = null;
    });
    try {
      final services = await _api.servicesCatalog();
      if (!mounted) return;
      setState(() {
        _services = services;
        _loading = false;
        _notice = services.isEmpty ? 'مفيش خدمات متاحة دلوقتي.' : null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _notice = _plainError(error);
      });
    }
  }

  String _plainError(Object error) {
    if (!_api.isConfigured) return 'محتاج نت الأول.';
    if (error is ZmApiException) return error.message;
    return 'مقدرتش أجيب الخدمات دلوقتي.';
  }

  Future<void> _open(Map<String, dynamic> service) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: ZmColors.base,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (_) => _ServiceSheet(api: _api, service: service),
    );
  }

  /// Categories keep the order the server sent them in, so the screen does not
  /// reshuffle itself between refreshes.
  List<String> get _categories {
    final ordered = <String>[];
    for (final service in _services) {
      final category = service['category']?.toString() ?? '';
      if (category.isNotEmpty && !ordered.contains(category)) ordered.add(category);
    }
    return ordered;
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return Center(child: CircularProgressIndicator(color: ZmColors.brand));
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 18, 16, 24),
        children: [
          Text('خدمات مجانية شغالة من غير أي مفتاح',
              style: TextStyle(
                  color: ZmColors.text,
                  fontSize: ZmType.title,
                  fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text('دوس على أي خدمة واكتب اللي عايزه.',
              style: TextStyle(color: ZmColors.faint, fontSize: ZmType.micro)),
          if (_notice != null) ...[
            const SizedBox(height: 14),
            Text(_notice!, style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
            const SizedBox(height: 6),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: OutlinedButton(onPressed: _load, child: const Text('جرّب تاني')),
            ),
          ],
          for (final category in _categories) ...[
            const SizedBox(height: 18),
            Text(category,
                style: TextStyle(
                    color: ZmColors.text,
                    fontSize: ZmType.meta,
                    fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            for (final service in _services.where((item) => item['category']?.toString() == category))
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: InkWell(
                  borderRadius: BorderRadius.circular(16),
                  onTap: () => _open(service),
                  child: Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: ZmColors.base,
                      borderRadius: BorderRadius.circular(16),
                      border: Border.all(color: ZmColors.hairline),
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(service['name']?.toString() ?? '',
                                  style: TextStyle(
                                      color: ZmColors.text,
                                      fontSize: ZmType.body,
                                      fontWeight: FontWeight.w600)),
                              const SizedBox(height: 2),
                              Text(service['description']?.toString() ?? '',
                                  style: TextStyle(
                                      color: ZmColors.faint, fontSize: ZmType.micro)),
                            ],
                          ),
                        ),
                        Icon(Icons.chevron_left, size: 18, color: ZmColors.brand),
                      ],
                    ),
                  ),
                ),
              ),
          ],
        ],
      ),
    );
  }
}

/// One service, one question, one list of answers.
class _ServiceSheet extends StatefulWidget {
  const _ServiceSheet({required this.api, required this.service});

  final ZmApiClient api;
  final Map<String, dynamic> service;

  @override
  State<_ServiceSheet> createState() => _ServiceSheetState();
}

class _ServiceSheetState extends State<_ServiceSheet> {
  late final TextEditingController _query =
      TextEditingController(text: _preset);
  bool _busy = false;
  String? _notice;
  List<Map<String, dynamic>> _items = [];

  String get _preset {
    if (widget.service['id'] == 'currency') return 'USD';
    return '';
  }

  bool get _isBarcode => widget.service['input'] == 'barcode';

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  Future<void> _run() async {
    final text = _query.text.trim();
    if (_busy) return;
    if (text.length < 2) {
      setState(() => _notice = _isBarcode ? 'اكتب الباركود كامل.' : 'اكتب كلمتين على الأقل.');
      return;
    }
    setState(() {
      _busy = true;
      _notice = null;
      _items = [];
    });
    try {
      final answer = await widget.api.serviceQuery(
        id: widget.service['id']?.toString() ?? '',
        query: text,
      );
      final raw = answer['items'];
      final items = <Map<String, dynamic>>[];
      if (raw is List) {
        for (final entry in raw.whereType<Map>()) {
          items.add(Map<String, dynamic>.from(entry));
        }
      }
      if (!mounted) return;
      setState(() {
        _busy = false;
        _items = items;
        _notice = items.isEmpty ? 'مفيش نتايج. جرّب كلام تاني.' : null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _notice = error is ZmApiException ? error.message : 'الخدمة دي مش بترد دلوقتي.';
      });
    }
  }

  Future<void> _open(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null || !uri.hasScheme) return;
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(widget.service['name']?.toString() ?? '',
              style: TextStyle(
                  color: ZmColors.text,
                  fontSize: ZmType.title,
                  fontWeight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text(widget.service['description']?.toString() ?? '',
              style: TextStyle(color: ZmColors.faint, fontSize: ZmType.micro)),
          const SizedBox(height: 12),
          TextField(
            controller: _query,
            autofocus: true,
            keyboardType: _isBarcode ? TextInputType.number : TextInputType.text,
            textInputAction: TextInputAction.search,
            onSubmitted: (_) => _run(),
            style: TextStyle(color: ZmColors.text, fontSize: ZmType.body),
            decoration: InputDecoration(
              hintText: widget.service['placeholder']?.toString() ?? '',
              hintStyle: TextStyle(color: ZmColors.hint, fontSize: ZmType.body),
              filled: true,
              fillColor: ZmColors.base,
              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(24),
                borderSide: BorderSide(color: ZmColors.hairline),
              ),
            ),
          ),
          const SizedBox(height: 10),
          FilledButton(onPressed: _busy ? null : _run, child: const Text('دوّر')),
          if (_busy) ...[
            const SizedBox(height: 16),
            Center(child: CircularProgressIndicator(color: ZmColors.brand)),
          ],
          if (_notice != null) ...[
            const SizedBox(height: 14),
            Text(_notice!, style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
          ],
          if (_items.isNotEmpty) ...[
            const SizedBox(height: 8),
            Flexible(
              child: ListView(
                shrinkWrap: true,
                children: [
                  for (final item in _items)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(item['title']?.toString() ?? '',
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: ZmColors.text, fontSize: ZmType.body)),
                      subtitle: (item['subtitle']?.toString() ?? '').isEmpty
                          ? null
                          : Text(item['subtitle'].toString(),
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: ZmColors.faint, fontSize: ZmType.micro)),
                      trailing: (item['url']?.toString() ?? '').isEmpty
                          ? null
                          : Icon(Icons.open_in_new, size: 16, color: ZmColors.brand),
                      onTap: (item['url']?.toString() ?? '').isEmpty
                          ? null
                          : () => _open(item['url'].toString()),
                    ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}
