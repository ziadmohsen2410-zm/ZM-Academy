// Flutter's latest stable channel currently flags the standard Material import as deprecated.
// Keep the standard Flutter Material API for Android compatibility while the SDK transition settles.
// ignore_for_file: deprecated_member_use

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'account_page.dart';
import 'assistant_page.dart';
import 'video_studio_page.dart';
import 'zm_theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Firebase.initializeApp();
  runApp(const ZmControlRoomApp());
}

class ZmControlRoomApp extends StatelessWidget {
  const ZmControlRoomApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'ZM AI Control Room',
      debugShowCheckedModeBanner: false,
      theme: zmTheme(),
      // Paints the space backdrop behind every route; layout is untouched.
      builder: zmBackdrop,
      home: const ControlShell(),
    );
  }
}

class ControlShell extends StatefulWidget {
  const ControlShell({super.key});
  @override
  State<ControlShell> createState() => _ControlShellState();
}

class _ControlShellState extends State<ControlShell> {
  static const _historyStorageKey = 'zm_control_room.task_history';
  static const _historySchemaVersion = 1;
  bool historyLoading = true;
  String? historyStorageError;

  @override
  void initState() {
    super.initState();
    _loadHistory();
  }

  Future<void> _loadHistory() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_historyStorageKey);
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map<String, dynamic>) {
          final version = decoded['schemaVersion'];
          final records = decoded['tasks'];
          if (version == _historySchemaVersion && records is List) {
            history
              ..clear()
              ..addAll(records.whereType<Map<String, dynamic>>().map(TaskRecord.fromJson));
          } else {
            historyStorageError = 'صيغة سجل قديمة أو غير معروفة؛ لم نحذف الملف المحفوظ.';
          }
        }
      }
    } catch (_) {
      historyStorageError = 'تعذر قراءة السجل المحفوظ؛ احتفظنا بالبيانات ولم نستبدلها.';
    }
    if (mounted) setState(() => historyLoading = false);
  }

  Future<void> _persistHistory() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final payload = jsonEncode({
        'schemaVersion': _historySchemaVersion,
        'tasks': history.map((task) => task.toJson()).toList(),
      });
      final saved = await prefs.setString(_historyStorageKey, payload);
      if (!saved) throw StateError('SharedPreferences did not confirm the write');
      if (mounted) setState(() => historyStorageError = null);
    } catch (_) {
      if (mounted) setState(() => historyStorageError = 'تعذر حفظ آخر تغيير. لا تحذف التطبيق قبل أخذ نسخة احتياطية.');
    }
  }
  int selected = 0;
  final taskController = TextEditingController();
  final List<TaskRecord> history = [];

  @override
  void dispose() {
    taskController.dispose();
    super.dispose();
  }

  void notify(String message) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message), behavior: SnackBarBehavior.floating));
  }

  Future<void> openLink(String value) async {
    final uri = Uri.parse(value);
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && mounted) {
      notify('تعذر فتح الرابط الآن');
    }
  }

  Future<void> copyTask() async {
    final value = taskController.text.trim();
    if (value.isEmpty) {
      notify('اكتب المهمة أولًا');
      return;
    }
    await Clipboard.setData(ClipboardData(text: value));
    if (mounted) notify('تم نسخ المهمة');
  }

  void saveTask() {
    final value = taskController.text.trim();
    if (value.isEmpty) {
      notify('اكتب المهمة أولًا');
      return;
    }
    setState(() {
      history.insert(0, TaskRecord(title: value));
      taskController.clear();
      selected = 3;
    });
    _persistHistory();
    notify('تم حفظ المهمة على هذا الجهاز');
  }

  @override
  Widget build(BuildContext context) {
    final pages = [
      Dashboard(onOpen: openLink, onNavigate: (i) => setState(() => selected = i)),
      TaskPage(controller: taskController, onCopy: copyTask, onSave: saveTask),
      ConnectionsPage(onOpen: openLink),
      HistoryPage(items: history, onAdvance: (index) {
        setState(() => history[index].advance());
        _persistHistory();
      }),
      const AccountPage(),
      const AssistantPage(),
      const VideoStudioPage(),
    ];
    return Directionality(
      textDirection: TextDirection.rtl,
      child: Scaffold(
        appBar: AppBar(
          titleSpacing: 18,
          title: const Row(children: [
            _BrandMark(),
            SizedBox(width: 11),
            Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('ZM AI', style: TextStyle(fontSize: ZmType.title, fontWeight: FontWeight.w900, letterSpacing: 1.2)),
              Text('CONTROL ROOM', style: TextStyle(fontSize: ZmType.micro, color: ZmColors.brand, letterSpacing: 1.5)),
            ]),
          ]),
          actions: [Padding(padding: const EdgeInsetsDirectional.only(end: 16), child: Center(child: _FreePill()))],
        ),
        body: SafeArea(child: historyLoading
          ? const Center(child: CircularProgressIndicator(color: ZmColors.brand))
          : Column(children: [
              if (historyStorageError != null)
                MaterialBanner(
                  content: Text(historyStorageError!, textDirection: TextDirection.rtl),
                  leading: const Icon(Icons.warning_amber_rounded, color: ZmColors.run),
                  actions: [TextButton(onPressed: () => setState(() => historyStorageError = null), child: const Text('إغلاق'))],
                ),
              Expanded(child: IndexedStack(index: selected, children: pages)),
            ])),
        bottomNavigationBar: NavigationBar(
          selectedIndex: selected,
          onDestinationSelected: (value) => setState(() => selected = value),
          backgroundColor: ZmColors.surfaceHi,
          indicatorColor: ZmColors.brand.withValues(alpha: .18),
          destinations: const [
            NavigationDestination(icon: Icon(Icons.dashboard_rounded), label: 'الرئيسية'),
            NavigationDestination(icon: Icon(Icons.add_task_rounded), label: 'مهمة جديدة'),
            NavigationDestination(icon: Icon(Icons.hub_rounded), label: 'الاتصالات'),
            NavigationDestination(icon: Icon(Icons.history_rounded), label: 'السجل'),
            NavigationDestination(icon: Icon(Icons.person_outline_rounded), label: 'الحساب'),
            NavigationDestination(icon: Icon(Icons.chat_bubble_outline_rounded), label: 'مساعد AI'),
            NavigationDestination(icon: Icon(Icons.movie_creation_outlined), label: 'استوديو الفيديو'),
          ],
        ),
      ),
    );
  }
}

class _BrandMark extends StatelessWidget {
  const _BrandMark();
  @override
  Widget build(BuildContext context) => Container(
    width: 42, height: 42, alignment: Alignment.center,
    decoration: BoxDecoration(border: Border.all(color: ZmColors.brand), borderRadius: BorderRadius.circular(12)),
    child: const Text('ZM', style: TextStyle(color: ZmColors.brand, fontWeight: FontWeight.w900, fontSize: ZmType.title)),
  );
}

class _FreePill extends StatelessWidget {
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
    decoration: BoxDecoration(color: ZmColors.doneTint, borderRadius: BorderRadius.circular(30)),
    child: const Row(children: [Icon(Icons.circle, size: 7, color: ZmColors.done), SizedBox(width: 6), Text('مجاني فقط', style: TextStyle(fontSize: ZmType.meta, color: ZmColors.doneSoft))]),
  );
}

class PageHeading extends StatelessWidget {
  const PageHeading({required this.eyebrow, required this.title, this.subtitle, super.key});
  final String eyebrow, title;
  final String? subtitle;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 18),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(eyebrow, style: const TextStyle(color: ZmColors.brand, fontSize: ZmType.meta, fontWeight: FontWeight.bold, letterSpacing: 1.2)),
      const SizedBox(height: 4),
      Text(title, style: const TextStyle(fontSize: ZmType.display, fontWeight: FontWeight.w800)),
      if (subtitle != null) ...[const SizedBox(height: 5), Text(subtitle!, style: const TextStyle(color: ZmColors.muted, fontSize: ZmType.body))],
    ]),
  );
}

class Surface extends StatelessWidget {
  const Surface({required this.child, this.padding = const EdgeInsets.all(16), super.key});
  final Widget child;
  final EdgeInsets padding;
  @override
  Widget build(BuildContext context) => Card(child: Padding(padding: padding, child: child));
}

class Dashboard extends StatelessWidget {
  const Dashboard({required this.onOpen, required this.onNavigate, super.key});
  final Future<void> Function(String) onOpen;
  final ValueChanged<int> onNavigate;
  @override
  Widget build(BuildContext context) => ListView(padding: const EdgeInsets.fromLTRB(16, 18, 16, 24), children: [
    const PageHeading(eyebrow: 'مساحة العمل الموحدة', title: 'أهلًا بك في غرفة التحكم', subtitle: 'تابع مشروعك من مكان واحد، وبكل وضوح.'),
    Surface(child: Row(children: [
      Container(width: 54, height: 54, decoration: BoxDecoration(color: ZmColors.brand.withValues(alpha: .13), borderRadius: BorderRadius.circular(16)), child: const Icon(Icons.auto_awesome, color: ZmColors.brand, size: 28)),
      const SizedBox(width: 14),
      const Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('ZM Control Room', style: TextStyle(fontWeight: FontWeight.bold, fontSize: ZmType.title)),
        SizedBox(height: 3), Text('مركز قيادة الذكاء الاصطناعي', style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
      ])),
    ])),
    const SizedBox(height: 18),
    const Text('حالة الأدوات', style: TextStyle(fontSize: ZmType.title, fontWeight: FontWeight.bold)),
    const SizedBox(height: 10),
    const _StatusTile(icon: Icons.code, title: 'GitHub', detail: 'الربط متاح في جلسة ChatGPT، وليس داخل التطبيق بعد', status: 'خارجي', color: ZmColors.label),
    const _StatusTile(icon: Icons.play_circle_outline, title: 'GitHub Actions', detail: 'تشغيل الفحوصات عند إعداد Workflow', status: 'حسب الإعداد', color: ZmColors.label),
    const _StatusTile(icon: Icons.smart_toy_outlined, title: 'OpenCode', detail: 'غير متصل — يحتاج مشغّل ونقطة نموذج فعلية', status: 'غير متصل', color: ZmColors.fail),
    const _StatusTile(icon: Icons.psychology_outlined, title: 'Claude / Codex', detail: 'لا يوجد ربط فعلي أو استخدام API مفعّل', status: 'غير متصل', color: ZmColors.fail),
    const SizedBox(height: 14),
    const Text('اختصارات', style: TextStyle(fontSize: ZmType.title, fontWeight: FontWeight.bold)),
    const SizedBox(height: 10),
    Row(children: [
      Expanded(child: _ActionCard(icon: Icons.add_task, label: 'اكتب مهمة', onTap: () => onNavigate(1))),
      const SizedBox(width: 10),
      Expanded(child: _ActionCard(icon: Icons.account_tree_outlined, label: 'حالة الاتصالات', onTap: () => onNavigate(2))),
    ]),
    const SizedBox(height: 18),
    Surface(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const Text('طلبات المشروع', style: TextStyle(fontWeight: FontWeight.bold, fontSize: ZmType.title)),
      const SizedBox(height: 12),
      _LinkRow(title: 'PR #144 — واجهة غرفة التحكم', onTap: () => onOpen('https://github.com/ziadmohsen2410-zm/ZM-Academy/pull/144')),
      const Divider(color: ZmColors.hairline),
      _LinkRow(title: 'PR #143 — بوابات Flutter', onTap: () => onOpen('https://github.com/ziadmohsen2410-zm/ZM-Academy/pull/143')),
    ])),
  ]);
}

class _StatusTile extends StatelessWidget {
  const _StatusTile({required this.icon, required this.title, required this.detail, required this.status, required this.color});
  final IconData icon;
  final String title, detail, status;
  final Color color;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 9),
    child: Surface(padding: const EdgeInsets.all(13), child: Row(children: [
      Icon(icon, color: ZmColors.brand, size: 23), const SizedBox(width: 12),
      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title, style: const TextStyle(fontWeight: FontWeight.bold)),
        const SizedBox(height: 3), Text(detail, style: const TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
      ])),
      const SizedBox(width: 7),
      Container(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4), decoration: BoxDecoration(color: color.withValues(alpha: .13), borderRadius: BorderRadius.circular(20)), child: Text(status, style: TextStyle(color: color, fontSize: ZmType.micro))),
    ])),
  );
}

class _ActionCard extends StatelessWidget {
  const _ActionCard({required this.icon, required this.label, required this.onTap});
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => InkWell(
    onTap: onTap, borderRadius: BorderRadius.circular(16),
    child: Surface(child: Column(children: [Icon(icon, color: ZmColors.brand, size: 27), const SizedBox(height: 8), Text(label, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: ZmType.meta))])),
  );
}

class _LinkRow extends StatelessWidget {
  const _LinkRow({required this.title, required this.onTap});
  final String title;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => InkWell(onTap: onTap, child: Padding(padding: const EdgeInsets.symmetric(vertical: 5), child: Row(children: [Expanded(child: Text(title, style: const TextStyle(fontSize: ZmType.meta))), const Icon(Icons.open_in_new, size: 16, color: ZmColors.brand)])));
}

class TaskPage extends StatelessWidget {
  const TaskPage({required this.controller, required this.onCopy, required this.onSave, super.key});
  final TextEditingController controller;
  final VoidCallback onCopy, onSave;
  @override
  Widget build(BuildContext context) => ListView(padding: const EdgeInsets.all(16), children: [
    const PageHeading(eyebrow: 'مركز المهام', title: 'مهمة جديدة', subtitle: 'اكتب المطلوب مرة واحدة، ثم انسخه وأرسله في المحادثة.'),
    Surface(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const Text('تفاصيل المهمة', style: TextStyle(fontWeight: FontWeight.bold)),
      const SizedBox(height: 10),
      TextField(controller: controller, minLines: 7, maxLines: 12, textAlign: TextAlign.right, decoration: InputDecoration(
        hintText: 'مثال: راجع مشكلة تسجيل الدخول، وحدد السبب والحل وخطوات الاختبار...',
        hintStyle: const TextStyle(color: ZmColors.hint, fontSize: ZmType.body),
        filled: true, fillColor: ZmColors.base,
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(13), borderSide: const BorderSide(color: ZmColors.hairline)),
        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(13), borderSide: const BorderSide(color: ZmColors.hairline)),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(13), borderSide: const BorderSide(color: ZmColors.brand)),
      )),
      const SizedBox(height: 14),
      Row(children: [
        Expanded(child: FilledButton.icon(onPressed: onCopy, icon: const Icon(Icons.copy), label: const Text('نسخ المهمة'), style: FilledButton.styleFrom(backgroundColor: ZmColors.brand, foregroundColor: ZmColors.base))),
        const SizedBox(width: 9),
        Expanded(child: OutlinedButton.icon(onPressed: onSave, icon: const Icon(Icons.bookmark_add_outlined), label: const Text('حفظ بالسجل'), style: OutlinedButton.styleFrom(foregroundColor: ZmColors.brand, side: const BorderSide(color: ZmColors.brand)))),
      ]),
    ])),
    const SizedBox(height: 14),
    const Surface(child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(Icons.shield_outlined, color: ZmColors.brand), SizedBox(width: 10),
      Expanded(child: Text('تنبيه: التطبيق حاليًا لا يرسل المهام إلى أي نموذج أو خدمة. لا تضع كلمات مرور أو بيانات طلاب أو مفاتيح سرية هنا.', style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta))),
    ])),
  ]);
}

class ConnectionsPage extends StatelessWidget {
  const ConnectionsPage({required this.onOpen, super.key});
  final Future<void> Function(String) onOpen;
  @override
  Widget build(BuildContext context) => ListView(padding: const EdgeInsets.all(16), children: [
    const PageHeading(eyebrow: 'الربط والتشغيل', title: 'الاتصالات', subtitle: 'نعرض الحالة الحقيقية فقط، دون ادعاء أن وكيلًا يعمل وهو غير متصل.'),
    const Surface(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text('GitHub Connector', style: TextStyle(fontWeight: FontWeight.bold)),
      SizedBox(height: 6), Text('متاح من جلسة ChatGPT الحالية لإدارة المستودع. التطبيق المستقل لا يمتلك هذا الاتصال تلقائيًا.', style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
    ])),
    const SizedBox(height: 10),
    const Surface(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text('توزيع المسؤوليات المقترح', style: TextStyle(fontWeight: FontWeight.bold)),
      SizedBox(height: 9),
      _RoleLine(role: 'المنسّق', duty: 'تقسيم الطلب ومتابعة التسليمات'),
      _RoleLine(role: 'Codex / المنفّذ', duty: 'تنفيذ التغييرات على فرع مستقل'),
      _RoleLine(role: 'Claude / المراجع', duty: 'مراجعة مستقلة للفرق البرمجي'),
      _RoleLine(role: 'GitHub Actions', duty: 'تشغيل التحليل والاختبارات والبناء'),
    ])),
    const SizedBox(height: 10),
    const Surface(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text('OpenCode / Claude / Codex', style: TextStyle(fontWeight: FontWeight.bold)),
      SizedBox(height: 6), Text('الحالة: غير متصلين بالتطبيق. الأدوار أعلاه خطة توزيع وليست اتصالات فعلية.', style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
    ])),
    const SizedBox(height: 10),
    const Surface(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text('FreeLLMAPI — مرشح تجريبي فقط', style: TextStyle(fontWeight: FontWeight.bold)),
      SizedBox(height: 6), Text('غير مثبت وغير متصل. هو موجّه API وليس مصدرًا لنماذج مجانية بلا حدود. يحتاج تشغيلًا آمنًا ومفاتيح مزوّدي النماذج.', style: TextStyle(color: ZmColors.muted, fontSize: ZmType.meta)),
    ])),
    const SizedBox(height: 12),
    FilledButton.tonalIcon(onPressed: () => onOpen('https://github.com/ziadmohsen2410-zm/ZM-Academy/actions'), icon: const Icon(Icons.open_in_new), label: const Text('فتح اختبارات GitHub Actions')),
  ]);
}

class _RoleLine extends StatelessWidget {
  const _RoleLine({required this.role, required this.duty});
  final String role, duty;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 7),
    child: Row(children: [
      SizedBox(width: 112, child: Text(role, style: const TextStyle(color: ZmColors.brand, fontWeight: FontWeight.bold, fontSize: ZmType.meta))),
      Expanded(child: Text(duty, style: const TextStyle(color: ZmColors.muted, fontSize: ZmType.meta))),
    ]),
  );
}

class TaskRecord {
  TaskRecord({required this.title, String? id, DateTime? createdAt})
      : id = id ?? DateTime.now().microsecondsSinceEpoch.toString(),
        createdAt = createdAt ?? DateTime.now();

  final String id;
  final String title;
  final DateTime createdAt;
  int stage = 0;

  static const stages = ['مسودة', 'تخطيط', 'توزيع', 'تنفيذ', 'مراجعة مستقلة', 'اختبارات', 'مكتملة'];
  String get status => stages[stage];

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    'createdAt': createdAt.toIso8601String(),
    'stage': stage,
  };

  factory TaskRecord.fromJson(Map<String, dynamic> json) {
    final task = TaskRecord(
      id: json['id'] is String ? json['id'] as String : null,
      title: json['title'] is String ? json['title'] as String : '',
      createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? ''),
    );
    final savedStage = json['stage'];
    if (savedStage is int) task.stage = savedStage.clamp(0, stages.length - 1).toInt();
    return task;
  }

  void advance() {
    if (stage < stages.length - 1) stage++;
  }
}

class HistoryPage extends StatelessWidget {
  const HistoryPage({required this.items, required this.onAdvance, super.key});
  final List<TaskRecord> items;
  final ValueChanged<int> onAdvance;
  @override
  Widget build(BuildContext context) => ListView(padding: const EdgeInsets.all(16), children: [
    const PageHeading(eyebrow: 'متابعة العمل', title: 'سجل المهام', subtitle: 'سجل محفوظ على الجهاز. تحديث المراحل يدوي حاليًا وليس تشغيلًا آليًا للوكلاء.'),
    if (items.isEmpty)
      const Surface(child: Column(children: [Icon(Icons.inbox_outlined, color: ZmColors.brand, size: 38), SizedBox(height: 8), Text('لا توجد مهام محفوظة بعد'), SizedBox(height: 4), Text('لا توجد مهام محفوظة على هذا الجهاز بعد.', style: TextStyle(color: ZmColors.faint, fontSize: ZmType.meta))]))
    else
      ...items.asMap().entries.map((entry) => Surface(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Text('${entry.key + 1}.', style: const TextStyle(color: ZmColors.brand, fontWeight: FontWeight.bold)),
          const SizedBox(width: 8),
          Expanded(child: Text(entry.value.status, style: const TextStyle(color: ZmColors.brand, fontWeight: FontWeight.bold))),
          Text('${entry.value.stage + 1}/${TaskRecord.stages.length}', style: const TextStyle(color: ZmColors.faint, fontSize: ZmType.meta)),
        ]),
        const SizedBox(height: 9),
        SelectableText(entry.value.title, style: const TextStyle(fontSize: ZmType.body)),
        const SizedBox(height: 10),
        ClipRRect(borderRadius: BorderRadius.circular(8), child: LinearProgressIndicator(value: (entry.value.stage + 1) / TaskRecord.stages.length, minHeight: 5, backgroundColor: ZmColors.hairline, color: ZmColors.brand)),
        const SizedBox(height: 8),
        Align(alignment: AlignmentDirectional.centerEnd, child: OutlinedButton(
          onPressed: entry.value.stage == TaskRecord.stages.length - 1 ? null : () => onAdvance(entry.key),
          child: Text(entry.value.stage == TaskRecord.stages.length - 1 ? 'اكتملت المتابعة' : 'تحديث الحالة يدويًا'),
        )),
      ]))),
  ]);
}
