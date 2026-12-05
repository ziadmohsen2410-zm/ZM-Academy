import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:zm_academy/src/api_client.dart';

void main() {
  test('DELETE sends the bearer token and decodes a successful response', () async {
    var called = false;
    final client = MockClient((request) async {
      called = true;
      expect(request.method, 'DELETE');
      expect(request.headers['authorization'], 'Bearer test-token');
      expect(request.url.path, '/api/admin/platform/notifications/42');
      return http.Response('{"success":true,"deleted_id":42}', 200,
          headers: {'content-type': 'application/json'});
    });
    final api = ApiClient(client: client);
    try {
      final result = await api.delete(
        '/api/admin/platform/notifications/42',
        token: 'test-token',
      );
      expect(called, isTrue);
      expect(result['deleted_id'], 42);
    } finally {
      api.close();
    }
  });
}
