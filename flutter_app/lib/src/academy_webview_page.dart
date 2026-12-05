import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:url_launcher/url_launcher.dart';

class AcademyWebViewPage extends StatefulWidget {
  const AcademyWebViewPage({super.key, required this.url, required this.title});
  final String url;
  final String title;

  @override
  State<AcademyWebViewPage> createState() => _AcademyWebViewPageState();
}

class _AcademyWebViewPageState extends State<AcademyWebViewPage> {
  InAppWebViewController? _controller;
  double _progress = 0;
  String? _error;

  @override
  Widget build(BuildContext context) {
    const gold = Color(0xFFD9A441);
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, result) async {
        if (didPop) return;
        final controller = _controller;
        if (controller != null && await controller.canGoBack()) {
          await controller.goBack();
        } else {
          await SystemNavigator.pop();
        }
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(widget.title),
          actions: [
            IconButton(
              tooltip: 'تحديث',
              onPressed: () => _controller?.reload(),
              icon: const Icon(Icons.refresh),
            ),
          ],
          bottom: PreferredSize(
            preferredSize: const Size.fromHeight(2),
            child: _progress < 1
                ? LinearProgressIndicator(value: _progress, color: gold, backgroundColor: Colors.transparent)
                : const SizedBox(height: 2),
          ),
        ),
        body: Stack(
          children: [
            InAppWebView(
              initialUrlRequest: URLRequest(url: WebUri(widget.url)),
              initialSettings: InAppWebViewSettings(
                javaScriptEnabled: true,
                domStorageEnabled: true,
                databaseEnabled: true,
                allowFileAccess: true,
                allowContentAccess: true,
                thirdPartyCookiesEnabled: true,
                supportZoom: true,
                builtInZoomControls: true,
                displayZoomControls: false,
                mediaPlaybackRequiresUserGesture: false,
                useShouldOverrideUrlLoading: true,
                useOnDownloadStart: true,
                cacheEnabled: true,
              ),
              onWebViewCreated: (controller) => _controller = controller,
              onProgressChanged: (controller, progress) {
                if (mounted) setState(() => _progress = progress / 100);
              },
              onReceivedError: (controller, request, error) {
                if (request.isForMainFrame == true && mounted) {
                  setState(() => _error = 'تعذر تحميل المنصة. تحقق من الإنترنت ثم أعد المحاولة.');
                }
              },
              onLoadStop: (controller, url) {
                if (mounted) setState(() => _error = null);
              },
              shouldOverrideUrlLoading: (controller, action) async {
                final uri = action.request.url;
                if (uri == null) return NavigationActionPolicy.CANCEL;
                if (uri.scheme == 'http' || uri.scheme == 'https') {
                  return NavigationActionPolicy.ALLOW;
                }
                final external = Uri.tryParse(uri.toString());
                if (external != null) {
                  await launchUrl(external, mode: LaunchMode.externalApplication);
                }
                return NavigationActionPolicy.CANCEL;
              },
              onDownloadStartRequest: (controller, request) async {
                final uri = Uri.tryParse(request.url.toString());
                if (uri != null) await launchUrl(uri, mode: LaunchMode.externalApplication);
              },
            ),
            if (_error != null)
              Center(
                child: Card(
                  margin: const EdgeInsets.all(24),
                  child: Padding(
                    padding: const EdgeInsets.all(20),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(Icons.wifi_off, size: 42, color: gold),
                        const SizedBox(height: 12),
                        Text(_error!, textAlign: TextAlign.center),
                        const SizedBox(height: 12),
                        FilledButton(onPressed: () { setState(() => _error = null); _controller?.reload(); }, child: const Text('إعادة المحاولة')),
                      ],
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
