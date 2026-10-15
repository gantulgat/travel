import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/providers.dart';
import '../../dashboard/application/dashboard_providers.dart';
import '../../health/application/sync_controller.dart';
import '../domain/workout.dart';
import 'workout_tile.dart';

class WorkoutsScreen extends ConsumerStatefulWidget {
  const WorkoutsScreen({super.key});

  @override
  ConsumerState<WorkoutsScreen> createState() => _WorkoutsScreenState();
}

class _WorkoutsScreenState extends ConsumerState<WorkoutsScreen> {
  final _items = <Workout>[];
  final _scroll = ScrollController();
  DateTime? _nextBefore;
  bool _loading = false;
  bool _done = false;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_scroll.position.extentAfter < 600) _loadMore();
    });
    _reload();
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _reload() async {
    setState(() {
      _items.clear();
      _nextBefore = null;
      _done = false;
      _error = null;
    });
    await _loadMore();
  }

  Future<void> _loadMore() async {
    if (_loading || _done) return;
    setState(() => _loading = true);
    try {
      final page = await ref.read(workoutsApiProvider).list(before: _nextBefore);
      if (!mounted) return;
      setState(() {
        _items.addAll(page.items);
        _nextBefore = page.nextBefore;
        _done = page.nextBefore == null;
      });
    } catch (error) {
      if (mounted) setState(() => _error = error);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(SyncController.dataVersion, (_, _) => _reload());
    final imperial = ref.watch(imperialUnitsProvider);
    final grouped = <String, List<Workout>>{};
    for (final workout in _items) {
      grouped.putIfAbsent(DateFormat.yMMMM().format(workout.startTime.toLocal()), () => []).add(workout);
    }
    return Scaffold(
      appBar: AppBar(title: const Text('Workouts')),
      body: RefreshIndicator(
        onRefresh: _reload,
        child: ListView(
          controller: _scroll,
          padding: const EdgeInsets.only(bottom: 32),
          children: [
            if (_items.isEmpty && !_loading && _error == null)
              const Padding(
                padding: EdgeInsets.all(48),
                child: Column(
                  children: [
                    Icon(Icons.directions_run, size: 48),
                    SizedBox(height: 12),
                    Text(
                      'No workouts yet. Workouts from Apple Health, Health Connect, Strava and Fitbit appear here.',
                      textAlign: TextAlign.center,
                    ),
                  ],
                ),
              ),
            for (final entry in grouped.entries) ...[
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 16, 20, 4),
                child: Text(entry.key, style: Theme.of(context).textTheme.titleSmall),
              ),
              for (final workout in entry.value) WorkoutTile(workout: workout, imperial: imperial),
            ],
            if (_loading)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Center(child: CircularProgressIndicator()),
              ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  children: [
                    Text(_error.toString(), textAlign: TextAlign.center),
                    TextButton(onPressed: _loadMore, child: const Text('Retry')),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
