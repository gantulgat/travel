class IntegrationConnection {
  const IntegrationConnection({required this.status, required this.connectedAt, this.lastSyncAt, this.lastError});

  factory IntegrationConnection.fromJson(Map<String, dynamic> json) => IntegrationConnection(
    status: json['status'] as String,
    connectedAt: DateTime.parse(json['connectedAt'] as String),
    lastSyncAt: json['lastSyncAt'] == null ? null : DateTime.parse(json['lastSyncAt'] as String),
    lastError: json['lastError'] as String?,
  );

  /// `active`, `reauth_required` or `error`.
  final String status;
  final DateTime connectedAt;
  final DateTime? lastSyncAt;
  final String? lastError;

  bool get needsReconnect => status == 'reauth_required';
}

/// A server-side integration (Strava, Withings, Google Health API).
class CloudIntegration {
  const CloudIntegration({
    required this.id,
    required this.displayName,
    required this.description,
    required this.dataTypes,
    required this.configured,
    this.connection,
  });

  factory CloudIntegration.fromJson(Map<String, dynamic> json) => CloudIntegration(
    id: json['id'] as String,
    displayName: json['displayName'] as String,
    description: json['description'] as String,
    dataTypes: [for (final t in json['dataTypes'] as List<dynamic>) t as String],
    configured: json['configured'] as bool,
    connection: json['connection'] == null
        ? null
        : IntegrationConnection.fromJson(json['connection'] as Map<String, dynamic>),
  );

  final String id;
  final String displayName;
  final String description;
  final List<String> dataTypes;

  /// False when the server operator has not set this provider's API credentials.
  final bool configured;
  final IntegrationConnection? connection;

  bool get connected => connection != null;
}
