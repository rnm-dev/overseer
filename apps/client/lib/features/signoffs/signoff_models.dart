// Session sign-offs (docs/signoffs.md). Peon owns the records; Overseer lists
// them across the workspace's online Peons and forwards decisions. These
// mirror apps/web/src/features/signoffs/signoffApi.ts.

const openSignoffStatuses = {
  'pending',
  'changes_requested',
  'approved',
  'executing',
};

const signoffStatusLabels = {
  'pending': 'Waiting for a decision',
  'changes_requested': 'Agent is revising',
  'approved': 'Approved, queued',
  'executing': 'Running',
  'done': 'Done',
  'partly_done': 'Partly done',
  'failed': 'Failed',
  'rejected': 'Rejected',
  'withdrawn': 'Withdrawn',
  'superseded': 'Merged into another',
  'interrupted': 'Interrupted — check what happened',
};

const signoffEventLabels = {
  'proposed': 'proposed',
  'revised': 'revised',
  'answered': 'answered',
  'commented': 'commented',
  'approved': 'approved',
  'rejected': 'rejected',
  'reassigned': 'reassigned',
  'withdrawn': 'withdrawn',
  'superseded': 'superseded',
  'executing': 'started',
  'executed': 'finished',
  'interrupted': 'interrupted',
};

String signoffStatusLabel(String status) =>
    signoffStatusLabels[status] ?? status;

String _string(Object? value) => value is String ? value : '';
int _int(Object? value) => value is num ? value.toInt() : 0;
List<Map<String, dynamic>> _maps(Object? value) => value is List
    ? value.whereType<Map>().map(Map<String, dynamic>.from).toList()
    : const [];

class SignoffSummary {
  const SignoffSummary({
    required this.id,
    required this.peonId,
    required this.peonName,
    required this.projectKey,
    required this.displayNumber,
    required this.title,
    required this.sessionId,
    required this.headSeq,
    required this.status,
    required this.orphaned,
    required this.canDecide,
    required this.awaitingViewer,
    this.updatedAt = 0,
    this.summary,
  });

  factory SignoffSummary.fromJson(Map<String, dynamic> json) => SignoffSummary(
    id: _string(json['id']),
    peonId: _string(json['peonId']),
    peonName: _string(json['peonName']),
    projectKey: json['projectKey'] as String?,
    displayNumber: _string(json['displayNumber']),
    title: _string(json['title']),
    sessionId: _string(json['sessionId']),
    headSeq: _int(json['headSeq']),
    status: _string(json['status']),
    orphaned: json['orphaned'] == true,
    canDecide: json['canDecide'] == true,
    awaitingViewer: json['awaitingViewer'] == true,
    updatedAt: _int(json['updatedAt']),
    summary: json['summary'] as String?,
  );

  final String id;
  final String peonId;
  final String peonName;
  final String? projectKey;
  final String displayNumber;
  final String title;
  final String sessionId;
  final int headSeq;
  final String status;
  final bool orphaned;
  final bool canDecide;
  final bool awaitingViewer;
  final int updatedAt;

  /// The agent's short summary; only the per-session list carries it.
  final String? summary;

  /// Waiting on a person's decision (not yet approved or being revised).
  bool get isWaiting => status == 'pending' || status == 'changes_requested';

  bool get isOpen => openSignoffStatuses.contains(status);
}

class SignoffList {
  const SignoffList({required this.signoffs, required this.unreachable});

  factory SignoffList.fromJson(Map<String, dynamic> json) => SignoffList(
    signoffs: _maps(json['signoffs']).map(SignoffSummary.fromJson).toList(),
    // A Peon too old for sign-offs has none to miss; only unreachable ones
    // are named.
    unreachable: _maps(json['unavailable'])
        .where((peon) => peon['reason'] != 'unsupported')
        .map((peon) => _string(peon['peonName']))
        .toList(),
  );

  final List<SignoffSummary> signoffs;
  final List<String> unreachable;
}

class SignoffAction {
  const SignoffAction({required this.id, required this.summary, this.detail});

  factory SignoffAction.fromJson(Map<String, dynamic> json) => SignoffAction(
    id: _string(json['id']),
    summary: _string(json['summary']),
    detail: json['detail'] as String?,
  );

  final String id;
  final String summary;
  final String? detail;
}

class SignoffOption {
  const SignoffOption({
    required this.id,
    required this.label,
    required this.recommended,
    required this.actions,
    this.rationale,
  });

  factory SignoffOption.fromJson(Map<String, dynamic> json) => SignoffOption(
    id: _string(json['id']),
    label: _string(json['label']),
    recommended: json['recommended'] == true,
    rationale: json['rationale'] as String?,
    actions: _maps(json['actions']).map(SignoffAction.fromJson).toList(),
  );

  final String id;
  final String label;
  final bool recommended;
  final String? rationale;
  final List<SignoffAction> actions;
}

class SignoffResult {
  const SignoffResult({required this.outcome, this.note});

  final String outcome;
  final String? note;
}

class SignoffEvent {
  const SignoffEvent({
    required this.seq,
    required this.kind,
    required this.author,
    required this.createdAt,
    this.message,
    this.optionId,
    this.results = const {},
  });

  factory SignoffEvent.fromJson(Map<String, dynamic> json) {
    final author = json['author'] is Map
        ? Map<String, dynamic>.from(json['author'] as Map)
        : const <String, dynamic>{};
    final authorName = switch (author['type']) {
      'operator' => _string(author['id']),
      'policy' => 'policy',
      'peon' => 'Peon',
      _ => 'agent',
    };
    return SignoffEvent(
      seq: _int(json['seq']),
      kind: _string(json['kind']),
      author: authorName,
      createdAt: _int(json['createdAt']),
      message: json['message'] as String?,
      optionId: json['optionId'] as String?,
      results: {
        for (final result in _maps(json['results']))
          _string(result['actionId']): SignoffResult(
            outcome: _string(result['outcome']),
            note: result['note'] as String?,
          ),
      },
    );
  }

  final int seq;
  final String kind;
  final String author;
  final int createdAt;
  final String? message;
  final String? optionId;
  final Map<String, SignoffResult> results;

  String get label => signoffEventLabels[kind] ?? kind;
}

class SignoffView {
  const SignoffView({
    required this.signoff,
    required this.title,
    required this.summary,
    required this.context,
    required this.options,
    required this.events,
  });

  factory SignoffView.fromJson(Map<String, dynamic> json) {
    final snapshot = json['snapshot'] is Map
        ? Map<String, dynamic>.from(json['snapshot'] as Map)
        : const <String, dynamic>{};
    return SignoffView(
      signoff: SignoffSummary.fromJson(
        Map<String, dynamic>.from(json['signoff'] as Map),
      ),
      title: _string(snapshot['title']),
      summary: _string(snapshot['summary']),
      context: (snapshot['context'] is List)
          ? (snapshot['context'] as List).whereType<String>().toList()
          : const [],
      options: _maps(snapshot['options']).map(SignoffOption.fromJson).toList(),
      events: _maps(json['events']).map(SignoffEvent.fromJson).toList(),
    );
  }

  final SignoffSummary signoff;
  final String title;
  final String summary;
  final List<String> context;
  final List<SignoffOption> options;
  final List<SignoffEvent> events;
}

class SignoffException implements Exception {
  const SignoffException(this.message, {this.code});

  final String message;
  final String? code;

  @override
  String toString() => message;
}
