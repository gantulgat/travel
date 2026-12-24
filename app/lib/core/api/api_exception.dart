/// Error returned by the Whole Health API (or a network failure reaching it).
class ApiException implements Exception {
  const ApiException({required this.message, this.statusCode, this.code, this.details});

  final int? statusCode;

  /// Machine-readable code from the server error envelope, e.g. `unauthorized`.
  final String? code;
  final String message;
  final Object? details;

  bool get isNetworkError => statusCode == null;
  bool get isUnauthorized => statusCode == 401;

  @override
  String toString() => 'ApiException($statusCode, $code): $message';
}
