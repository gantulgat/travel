import 'package:flutter/material.dart';

class Workout {
  const Workout({
    required this.id,
    required this.sourcePlatform,
    required this.sourceApp,
    required this.activityType,
    required this.name,
    required this.startTime,
    required this.endTime,
    required this.durationSeconds,
    this.distanceMeters,
    this.energyKcal,
    this.avgHeartRate,
    this.maxHeartRate,
    this.elevationGainMeters,
  });

  factory Workout.fromJson(Map<String, dynamic> json) => Workout(
    id: json['id'] as String,
    sourcePlatform: json['sourcePlatform'] as String,
    sourceApp: json['sourceApp'] as String?,
    activityType: json['activityType'] as String,
    name: json['name'] as String?,
    startTime: DateTime.parse(json['startTime'] as String),
    endTime: DateTime.parse(json['endTime'] as String),
    durationSeconds: (json['durationSeconds'] as num).toInt(),
    distanceMeters: (json['distanceMeters'] as num?)?.toDouble(),
    energyKcal: (json['energyKcal'] as num?)?.toDouble(),
    avgHeartRate: (json['avgHeartRate'] as num?)?.toDouble(),
    maxHeartRate: (json['maxHeartRate'] as num?)?.toDouble(),
    elevationGainMeters: (json['elevationGainMeters'] as num?)?.toDouble(),
  );

  final String id;
  final String sourcePlatform;
  final String? sourceApp;
  final String activityType;
  final String? name;
  final DateTime startTime;
  final DateTime endTime;
  final int durationSeconds;
  final double? distanceMeters;
  final double? energyKcal;
  final double? avgHeartRate;
  final double? maxHeartRate;
  final double? elevationGainMeters;

  String get title => name?.isNotEmpty == true ? name! : activityLabel(activityType);
  IconData get icon => activityIcon(activityType);
}

class WorkoutsPage {
  const WorkoutsPage(this.items, this.nextBefore);

  final List<Workout> items;
  final DateTime? nextBefore;
}

String activityLabel(String type) => switch (type) {
  'running' => 'Run',
  'walking' => 'Walk',
  'hiking' => 'Hike',
  'cycling' => 'Ride',
  'swimming' => 'Swim',
  'rowing' => 'Row',
  'elliptical' => 'Elliptical',
  'stair_climbing' => 'Stairs',
  'strength_training' => 'Strength training',
  'hiit' => 'HIIT',
  'yoga' => 'Yoga',
  'pilates' => 'Pilates',
  'skiing' => 'Ski',
  'snowboarding' => 'Snowboard',
  'skating' => 'Skate',
  'paddling' => 'Paddle',
  'surfing' => 'Surf',
  'climbing' => 'Climb',
  'racquet_sports' => 'Racquet sports',
  'team_sports' => 'Team sports',
  'golf' => 'Golf',
  'dance' => 'Dance',
  'martial_arts' => 'Martial arts',
  'wheelchair' => 'Wheelchair',
  _ => 'Workout',
};

IconData activityIcon(String type) => switch (type) {
  'running' => Icons.directions_run,
  'walking' => Icons.directions_walk,
  'hiking' => Icons.hiking,
  'cycling' => Icons.directions_bike,
  'swimming' => Icons.pool,
  'rowing' => Icons.rowing,
  'strength_training' => Icons.fitness_center,
  'hiit' => Icons.flash_on,
  'yoga' || 'pilates' => Icons.self_improvement,
  'skiing' => Icons.downhill_skiing,
  'snowboarding' => Icons.snowboarding,
  'skating' => Icons.ice_skating,
  'paddling' => Icons.kayaking,
  'surfing' => Icons.surfing,
  'climbing' => Icons.terrain,
  'racquet_sports' => Icons.sports_tennis,
  'team_sports' => Icons.sports_soccer,
  'golf' => Icons.sports_golf,
  'dance' => Icons.nightlife,
  'martial_arts' => Icons.sports_martial_arts,
  'wheelchair' => Icons.accessible_forward,
  'stair_climbing' => Icons.stairs,
  _ => Icons.sports,
};
