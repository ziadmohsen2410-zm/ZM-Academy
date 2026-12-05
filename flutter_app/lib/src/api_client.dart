import 'dart:convert';
import 'package:http/http.dart' as http;
class ApiClient {
  ApiClient({http.Client? client}) : _client = client ?? http.Client();
  static const baseUrl = String.fromEnvironment('ZM_API_BASE_URL', defaultValue: 'https://zm-academy-api.ziadmohsen4567.workers.dev');
  final http.Client _client;
  Map<String,String> _headers(String? token) { final h=<String,String>{'Content-Type':'application/json'}; if(token!=null&&token.isNotEmpty)h['Authorization']='Bearer '+token; return h; }
  Future<Map<String,dynamic>> health() async { final r=await _client.get(Uri.parse(baseUrl+'/api/health')).timeout(const Duration(seconds:15)); return _decode(r); }
  Future<Map<String,dynamic>> get(String path,{String? token}) async { final r=await _client.get(Uri.parse(baseUrl+path),headers:_headers(token)).timeout(const Duration(seconds:25)); return _decode(r); }
  Future<Map<String,dynamic>> post(String path,Map<String,dynamic> body,{String? token}) async { final r=await _client.post(Uri.parse(baseUrl+path),headers:_headers(token),body:jsonEncode(body)).timeout(const Duration(seconds:30)); return _decode(r); }
  Future<Map<String,dynamic>> put(String path,Map<String,dynamic> body,{String? token}) async { final r=await _client.put(Uri.parse(baseUrl+path),headers:_headers(token),body:jsonEncode(body)).timeout(const Duration(seconds:30)); return _decode(r); }
  Future<Map<String,dynamic>> delete(String path,{String? token}) async { final r=await _client.delete(Uri.parse(baseUrl+path),headers:_headers(token)).timeout(const Duration(seconds:30)); return _decode(r); }
  Map<String,dynamic> _decode(http.Response r) {
    Map<String,dynamic> d={}; try { final v=jsonDecode(r.body); if(v is Map<String,dynamic>)d=v; } on FormatException { throw Exception('استجابة غير مفهومة من الخادم.'); }
    if(r.statusCode<200||r.statusCode>=300||d['success']==false) throw Exception(d['error']??'تعذر إتمام الطلب.'); return d;
  }
  void close()=>_client.close();
}
