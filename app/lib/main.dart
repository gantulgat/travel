import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app.dart';
import 'features/health/application/background_sync.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  try {
    await BackgroundSync.initialize();
  } catch (error) {
    debugPrint('Background sync unavailable: $error');
  }
  runApp(
    ProviderScope(
      // Network errors surface in the UI with a retry button; don't retry silently.
      retry: (retryCount, error) => null,
      child: const WholeHealthApp(),
    ),
  );
}
