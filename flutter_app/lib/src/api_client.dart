import 'dart:convert';
import 'package:http/http.dart' as http;
class ApiClient {
 ApiClient({http.Client? client}):_client=client??http.Client();
 static const baseUrl=String.fromEnvironment('ZM_API_BASE_URL',defaultValue:'https://zm-academy-api.ziadmohsen4567.workers.dev');
 final http.Client _client;
 Future<Map<String,dynamic>> health() async {
  final r=await _client.get(Uri.parse('$baseUrl/api/health')).timeout(const Duration(seconds:15));
  Map<String,dynamic> body={};
  try { final d=jsonDecode(r.body); if(d is Map<String,dynamic>) body=d; } on FormatException {}
  if(r.statusCode<200||r.statusCode>=300) throw Exception(body['error']??'تعذر الاتصال بالخادم.');
  return body;
 }
 void close()=>_client.close();
}
