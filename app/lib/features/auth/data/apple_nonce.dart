import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';

/// One-time value that binds an Apple ID token to a single sign-in attempt.
///
/// Apple embeds [hashed] in the token's `nonce` claim; the app sends [raw] to the server, which
/// hashes it and compares. A token captured elsewhere cannot be replayed without the raw value.
class AppleNonce {
  AppleNonce(this.raw) : hashed = sha256Hex(raw);

  /// 32 random bytes, base64url-encoded without padding (43 characters).
  factory AppleNonce.generate([Random? random]) {
    final rng = random ?? Random.secure();
    final bytes = List<int>.generate(32, (_) => rng.nextInt(256));
    return AppleNonce(base64Url.encode(bytes).replaceAll('=', ''));
  }

  final String raw;

  /// Lowercase hex SHA-256 of [raw]: what Apple receives and puts in the ID token.
  final String hashed;
}

String sha256Hex(String value) => sha256.convert(utf8.encode(value)).toString();
