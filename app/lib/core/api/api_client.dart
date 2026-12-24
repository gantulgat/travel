import 'dart:async';

import 'package:dio/dio.dart';

import '../auth/token_store.dart';
import 'api_exception.dart';

/// Thin JSON client for the Whole Health API.
///
/// * attaches the access token to every request;
/// * on a 401, refreshes the token pair once (single-flight) and retries;
/// * if another isolate (background sync) already rotated the refresh token,
///   reloads the stored pair instead of signing the user out.
class ApiClient {
  ApiClient({required String baseUrl, required TokenStore tokenStore, Dio? dio, this.onSessionExpired})
    : _tokens = tokenStore,
      _dio = dio ?? Dio() {
    _dio.options
      ..baseUrl = baseUrl
      ..connectTimeout = const Duration(seconds: 15)
      ..receiveTimeout = const Duration(seconds: 60)
      ..sendTimeout = const Duration(seconds: 60)
      ..contentType = Headers.jsonContentType
      ..responseType = ResponseType.json;
    _dio.interceptors.add(InterceptorsWrapper(onRequest: _attachToken, onError: _handleError));
  }

  final Dio _dio;
  final TokenStore _tokens;

  /// Called when the session can no longer be refreshed (user must sign in again).
  void Function()? onSessionExpired;

  Future<bool>? _refreshing;

  static const _skipAuth = 'skipAuth';
  static const _retried = 'retried';

  Future<T> get<T>(String path, {Map<String, dynamic>? query}) =>
      _send(() => _dio.get<T>(path, queryParameters: _clean(query)));

  Future<T> post<T>(String path, {Object? data, bool authenticated = true}) => _send(
    () => _dio.post<T>(
      path,
      data: data,
      options: Options(extra: {_skipAuth: !authenticated}),
    ),
  );

  Future<T> patch<T>(String path, {Object? data}) => _send(() => _dio.patch<T>(path, data: data));

  Future<T> delete<T>(String path, {Object? data, Map<String, dynamic>? query}) =>
      _send(() => _dio.delete<T>(path, data: data, queryParameters: _clean(query)));

  /// Downloads a raw (non-JSON) body, e.g. the NDJSON data export.
  Future<String> getText(String path) =>
      _send(() => _dio.get<String>(path, options: Options(responseType: ResponseType.plain)));

  Future<T> _send<T>(Future<Response<T>> Function() request) async {
    try {
      final response = await request();
      return response.data as T;
    } on DioException catch (error) {
      throw _toApiException(error);
    }
  }

  Future<void> _attachToken(RequestOptions options, RequestInterceptorHandler handler) async {
    if (options.extra[_skipAuth] != true) {
      final tokens = await _tokens.read();
      if (tokens != null) options.headers['authorization'] = 'Bearer ${tokens.accessToken}';
    }
    handler.next(options);
  }

  Future<void> _handleError(DioException error, ErrorInterceptorHandler handler) async {
    final options = error.requestOptions;
    final eligible =
        error.response?.statusCode == 401 && options.extra[_skipAuth] != true && options.extra[_retried] != true;
    if (!eligible) return handler.next(error);

    final refreshed = await _refreshOnce();
    if (!refreshed) return handler.next(error);

    try {
      final tokens = await _tokens.read();
      options.extra[_retried] = true;
      options.headers['authorization'] = 'Bearer ${tokens?.accessToken}';
      handler.resolve(await _dio.fetch<dynamic>(options));
    } on DioException catch (retryError) {
      handler.next(retryError);
    }
  }

  Future<bool> _refreshOnce() {
    return _refreshing ??= _refresh().whenComplete(() => _refreshing = null);
  }

  Future<bool> _refresh() async {
    final current = await _tokens.read();
    if (current == null) return false;
    try {
      final response = await _dio.post<Map<String, dynamic>>(
        '/v1/auth/refresh',
        data: {'refreshToken': current.refreshToken},
        options: Options(extra: {_skipAuth: true}),
      );
      await _tokens.write(AuthTokens.fromResponse(response.data!));
      return true;
    } on DioException catch (error) {
      final code = _errorCode(error.response?.data);
      if (error.response?.statusCode == 401 && code == 'refresh_token_rotated') {
        // Another isolate refreshed concurrently; use the tokens it stored.
        final latest = await _tokens.read();
        return latest != null && latest.refreshToken != current.refreshToken;
      }
      if (error.response?.statusCode == 401) {
        await _tokens.clear();
        onSessionExpired?.call();
      }
      return false;
    }
  }

  static Map<String, dynamic>? _clean(Map<String, dynamic>? query) {
    if (query == null) return null;
    return {
      for (final entry in query.entries)
        if (entry.value != null)
          entry.key: entry.value is DateTime ? (entry.value as DateTime).toUtc().toIso8601String() : entry.value,
    };
  }

  static String? _errorCode(Object? body) {
    if (body is Map && body['error'] is Map) return (body['error'] as Map)['code'] as String?;
    return null;
  }

  static ApiException _toApiException(DioException error) {
    final response = error.response;
    if (response == null) {
      return ApiException(
        message: 'Cannot reach the server. Check your connection and try again.',
        details: error.message,
      );
    }
    final body = response.data;
    if (body is Map && body['error'] is Map) {
      final envelope = body['error'] as Map;
      return ApiException(
        statusCode: response.statusCode,
        code: envelope['code'] as String?,
        message: (envelope['message'] as String?) ?? 'Request failed',
        details: envelope['details'],
      );
    }
    return ApiException(statusCode: response.statusCode, message: 'Request failed (${response.statusCode})');
  }
}
