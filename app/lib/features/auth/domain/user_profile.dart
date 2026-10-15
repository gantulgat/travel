class LinkedIdentity {
  const LinkedIdentity({required this.id, required this.provider, required this.email});

  factory LinkedIdentity.fromJson(Map<String, dynamic> json) =>
      LinkedIdentity(id: json['id'] as String, provider: json['provider'] as String, email: json['email'] as String?);

  final String id;
  final String provider;
  final String? email;
}

class UserProfile {
  const UserProfile({
    required this.id,
    required this.email,
    required this.displayName,
    required this.avatarUrl,
    required this.timezone,
    required this.units,
    required this.identities,
  });

  factory UserProfile.fromJson(Map<String, dynamic> json) {
    final preferences = (json['preferences'] as Map<String, dynamic>?) ?? const {};
    return UserProfile(
      id: json['id'] as String,
      email: json['email'] as String?,
      displayName: json['displayName'] as String?,
      avatarUrl: json['avatarUrl'] as String?,
      timezone: preferences['timezone'] as String?,
      units: (preferences['units'] as String?) ?? 'metric',
      identities: [
        for (final identity in (json['identities'] as List<dynamic>? ?? const []))
          LinkedIdentity.fromJson(identity as Map<String, dynamic>),
      ],
    );
  }

  final String id;
  final String? email;
  final String? displayName;
  final String? avatarUrl;
  final String? timezone;

  /// `metric` or `imperial`.
  final String units;
  final List<LinkedIdentity> identities;

  bool get imperial => units == 'imperial';
}
