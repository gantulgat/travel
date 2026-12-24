import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:whole_health/core/api/api_client.dart';
import 'package:whole_health/core/api/api_exception.dart';
import 'package:whole_health/core/auth/token_store.dart';

typedef Handler = FutureOr<(int, Object?)> Function(RequestOptions options);

class FakeAdapter implements HttpClientAdapter {
  FakeAdapter(this.handler);

  final Handler handler;
  final requests = <RequestOptions>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    final (status, body) = await handler(options);
    return ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

AuthTokens tokens(String suffix) =>
    AuthTokens(accessToken: 'access-$suffix', refreshToken: 'refresh-$suffix', expiresAt: DateTime(2030));

Map<String, Object?> pair(String suffix) => {
  'accessToken': 'access-$suffix',
  'refreshToken': 'refresh-$suffix',
  'tokenType': 'Bearer',
  'expiresIn': 900,
};

Map<String, Object?> error(String code, String message) => {
  'error': {'code': code, 'message': message},
};

void main() {
  late InMemoryTokenStore store;
  late FakeAdapter adapter;
  late ApiClient client;
  var sessionExpired = 0;

  ApiClient build(Handler handler) {
    adapter = FakeAdapter(handler);
    final dio = Dio()..httpClientAdapter = adapter;
    sessionExpired = 0;
    return ApiClient(
      baseUrl: 'https://api.test',
      tokenStore: store,
      dio: dio,
      onSessionExpired: () => sessionExpired++,
    );
  }

  setUp(() => store = InMemoryTokenStore(tokens('1')));

  test('sends the access token', () async {
    client = build((o) => (200, {'ok': true}));
    await client.get<Map<String, dynamic>>('/v1/me');
    expect(adapter.requests.single.headers['authorization'], 'Bearer access-1');
  });

  test('refreshes once on 401 and retries every pending request', () async {
    client = build((o) {
      if (o.path == '/v1/auth/refresh') return (200, pair('2'));
      final auth = o.headers['authorization'];
      return auth == 'Bearer access-2' ? (200, {'path': o.path}) : (401, error('unauthorized', 'expired'));
    });
    final results = await Future.wait([client.get<Map<String, dynamic>>('/a'), client.get<Map<String, dynamic>>('/b')]);
    expect(results.map((r) => r['path']), ['/a', '/b']);
    expect(adapter.requests.where((r) => r.path == '/v1/auth/refresh'), hasLength(1));
    expect((await store.read())!.refreshToken, 'refresh-2');
  });

  test('adopts tokens rotated by another isolate', () async {
    client = build((o) {
      if (o.path == '/v1/auth/refresh') {
        // Simulate the background isolate having refreshed first.
        store.write(tokens('bg'));
        return (401, error('refresh_token_rotated', 'rotated'));
      }
      return o.headers['authorization'] == 'Bearer access-bg'
          ? (200, {'ok': true})
          : (401, error('unauthorized', 'expired'));
    });
    expect(await client.get<Map<String, dynamic>>('/v1/me'), {'ok': true});
    expect(sessionExpired, 0);
  });

  test('signs out when the refresh token is rejected', () async {
    client = build((o) => (401, error('unauthorized', 'nope')));
    await expectLater(
      client.get<Map<String, dynamic>>('/v1/me'),
      throwsA(isA<ApiException>().having((e) => e.statusCode, 'statusCode', 401)),
    );
    expect(sessionExpired, 1);
    expect(await store.read(), isNull);
  });

  test('maps the server error envelope', () async {
    client = build((o) => (400, error('validation_error', 'Request validation failed')));
    await expectLater(
      client.post<Map<String, dynamic>>('/v1/health/samples/batch', data: {}),
      throwsA(
        isA<ApiException>()
            .having((e) => e.code, 'code', 'validation_error')
            .having((e) => e.message, 'message', 'Request validation failed'),
      ),
    );
    expect(adapter.requests.where((r) => r.path == '/v1/auth/refresh'), isEmpty);
  });

  test('does not attach tokens to unauthenticated calls', () async {
    client = build((o) => (200, pair('3')));
    await client.post<Map<String, dynamic>>('/v1/auth/sign-in', data: {'provider': 'google'}, authenticated: false);
    expect(adapter.requests.single.headers.containsKey('authorization'), isFalse);
  });
}
