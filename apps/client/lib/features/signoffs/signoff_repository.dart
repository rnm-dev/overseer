import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/ids/request_id.dart';
import 'signoff_models.dart';

class SignoffRepository {
  const SignoffRepository(this._dio);

  final Dio _dio;

  static String _path(String workspaceId, String peonId, String signoffId) =>
      'workspaces/${Uri.encodeComponent(workspaceId)}/peons/'
      '${Uri.encodeComponent(peonId)}/signoffs/'
      '${Uri.encodeComponent(signoffId)}';

  Future<SignoffList> list(String workspaceId) => _guard(() async {
    final response = await _dio.get<Map<String, dynamic>>(
      'workspaces/${Uri.encodeComponent(workspaceId)}/signoffs',
      queryParameters: {'scope': 'all'},
    );
    return SignoffList.fromJson(response.data ?? const {});
  });

  /// One session's sign-offs, newest first, with their summaries.
  Future<List<SignoffSummary>> forSession(
    String workspaceId,
    String peonId,
    String sessionId,
  ) => _guard(() async {
    final response = await _dio.get<Map<String, dynamic>>(
      'workspaces/${Uri.encodeComponent(workspaceId)}/peons/'
      '${Uri.encodeComponent(peonId)}/sessions/'
      '${Uri.encodeComponent(sessionId)}/signoffs',
    );
    return SignoffList.fromJson(response.data ?? const {}).signoffs;
  });

  Future<SignoffView> load(String workspaceId, String peonId, String id) =>
      _guard(() async {
        final response = await _dio.get<Map<String, dynamic>>(
          _path(workspaceId, peonId, id),
        );
        return SignoffView.fromJson(response.data ?? const {});
      });

  /// Decides or comments, bound to the version on screen ([baseSeq]); Peon
  /// refuses with `SIGNOFF_CHANGED` if the agent revised meanwhile.
  Future<void> decide(
    String workspaceId,
    String peonId,
    String id, {
    required String kind,
    required int baseSeq,
    String? optionId,
    String? message,
  }) => _guard(() async {
    await _dio.post<void>(
      '${_path(workspaceId, peonId, id)}/events',
      data: {
        'requestId': newRequestId(),
        'kind': kind,
        'baseSeq': baseSeq,
        'optionId': ?optionId,
        'message': ?message,
      },
    );
  });

  Future<T> _guard<T>(Future<T> Function() run) async {
    try {
      return await run();
    } on DioException catch (error) {
      final data = error.response?.data;
      throw SignoffException(
        data is Map && data['error'] is String
            ? data['error'] as String
            : 'Could not reach Overseer.',
        code: data is Map ? data['code'] as String? : null,
      );
    } on SignoffException {
      rethrow;
    } on Object {
      throw const SignoffException('Overseer returned invalid sign-off data.');
    }
  }
}

final signoffRepositoryProvider = Provider<SignoffRepository>(
  (ref) => throw StateError(
    'SignoffRepository must be supplied by the composition root.',
  ),
);

/// Workspace sign-offs, like the web sidebar (scope=all, filtered locally).
final workspaceSignoffsProvider = FutureProvider.autoDispose
    .family<SignoffList, String>(
      (ref, workspaceId) =>
          ref.watch(signoffRepositoryProvider).list(workspaceId),
      retry: (_, _) => null,
    );

typedef SessionSignoffsKey = ({
  String workspaceId,
  String peonId,
  String sessionId,
});

/// A session's sign-offs, for the cards shown in its chat.
final sessionSignoffsProvider = FutureProvider.autoDispose
    .family<List<SignoffSummary>, SessionSignoffsKey>(
      (ref, key) => ref
          .watch(signoffRepositoryProvider)
          .forSession(key.workspaceId, key.peonId, key.sessionId),
      retry: (_, _) => null,
    );

typedef SignoffKey = ({String workspaceId, String peonId, String signoffId});

final signoffViewProvider = FutureProvider.autoDispose
    .family<SignoffView, SignoffKey>(
      (ref, key) => ref
          .watch(signoffRepositoryProvider)
          .load(key.workspaceId, key.peonId, key.signoffId),
      retry: (_, _) => null,
    );
