import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../shared/design/colors.dart';
import '../../shared/design/typography.dart';
import '../../shared/formatters/activity_timestamp.dart';
import '../../shared/widgets/sidebar_status_edge.dart';
import 'signoff_detail_page.dart';
import 'signoff_models.dart';
import 'signoff_repository.dart';

Color signoffStatusColor(BuildContext context, String status) {
  final colors = Theme.of(context).colorScheme;
  final palette = AppThemePalette.of(context);
  return switch (status) {
    'pending' || 'changes_requested' => colors.tertiary,
    'approved' || 'executing' => palette.inkMuted,
    'failed' || 'interrupted' || 'partly_done' => colors.error,
    _ => palette.inkFaint,
  };
}

/// The Peon page's Sign-offs tab: every sign-off in the workspace, those
/// waiting on you first. It reloads whenever the tab is opened, every 20
/// seconds while it is shown, on pull-down and after a decision.
class SignoffListView extends ConsumerStatefulWidget {
  const SignoffListView({
    super.key,
    required this.workspaceId,
    this.projectFilter = const {},
  });

  final String workspaceId;

  /// Only sign-offs of these project keys; empty shows all.
  final Set<String> projectFilter;

  @override
  ConsumerState<SignoffListView> createState() => _SignoffListViewState();
}

class _SignoffListViewState extends ConsumerState<SignoffListView> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    // The list stays cached for the tab badge, so opening the tab would show
    // the old copy: fetch a fresh one now, keeping the old rows meanwhile.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _reload();
    });
    _timer = Timer.periodic(const Duration(seconds: 20), (_) => _reload());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  void _reload() =>
      ref.invalidate(workspaceSignoffsProvider(widget.workspaceId));

  @override
  Widget build(BuildContext context) {
    final palette = AppThemePalette.of(context);
    final async = ref.watch(workspaceSignoffsProvider(widget.workspaceId));
    final list = async.value;
    int rank(SignoffSummary row) =>
        row.awaitingViewer ? 0 : (row.isOpen ? 1 : 2);
    final rows =
        [
          ...?list?.signoffs.where(
            (row) =>
                widget.projectFilter.isEmpty ||
                (row.projectKey != null &&
                    widget.projectFilter.contains(row.projectKey)),
          ),
        ]..sort((a, b) {
          final byRank = rank(a).compareTo(rank(b));
          return byRank != 0 ? byRank : b.updatedAt.compareTo(a.updatedAt);
        });

    Widget body;
    if (list == null && async.isLoading) {
      body = const Center(child: CircularProgressIndicator(strokeWidth: 2));
    } else if (list == null && async.hasError) {
      body = _Message(text: async.error.toString(), onRetry: _reload);
    } else if (rows.isEmpty) {
      body = const _Message(text: 'No sign-offs.');
    } else {
      body = ListView.builder(
        key: const Key('signoff-list'),
        // The navbar already clears the status bar; without an explicit
        // padding the list would add that inset again at its top.
        padding: const EdgeInsets.only(top: 4, bottom: 24),
        physics: const AlwaysScrollableScrollPhysics(),
        itemCount: rows.length,
        itemBuilder: (context, index) => _SignoffRow(
          signoff: rows[index],
          onTap: () async {
            final row = rows[index];
            await Navigator.of(context).push(
              MaterialPageRoute<void>(
                builder: (_) => SignoffDetailPage(
                  workspaceId: widget.workspaceId,
                  peonId: row.peonId,
                  signoffId: row.id,
                ),
              ),
            );
            if (mounted) _reload();
          },
        ),
      );
    }

    return Column(
      children: [
        Expanded(
          child: RefreshIndicator(
            onRefresh: () => ref.refresh(
              workspaceSignoffsProvider(widget.workspaceId).future,
            ),
            child: body,
          ),
        ),
        if (list != null && list.unreachable.isNotEmpty)
          Padding(
            padding: const EdgeInsets.all(12),
            child: Text(
              'Not reachable now: ${list.unreachable.join(', ')}',
              style: AppTypography.body(fontSize: 12, color: palette.inkFaint),
            ),
          ),
      ],
    );
  }
}

/// Laid out like a session row: a status edge on the left (lit while the
/// sign-off waits on you), the title, then project, status and time.
class _SignoffRow extends StatelessWidget {
  const _SignoffRow({required this.signoff, required this.onTap});

  final SignoffSummary signoff;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = AppThemePalette.of(context);
    final meta = AppTypography.body(fontSize: 10.6, color: palette.inkFaint);
    final updated = formatActivityTimestamp(signoff.updatedAt.toDouble());
    return Stack(
      children: [
        Positioned.fill(
          child: Material(
            type: MaterialType.transparency,
            child: InkWell(
              key: Key('signoff-row-${signoff.peonId}-${signoff.id}'),
              onTap: onTap,
            ),
          ),
        ),
        IgnorePointer(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 8, 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text.rich(
                  TextSpan(
                    children: [
                      TextSpan(
                        text: '${signoff.displayNumber}  ',
                        style: AppTypography.chatMessage(
                          fontWeight: FontWeight.w500,
                          color: palette.inkFaint,
                        ),
                      ),
                      TextSpan(text: signoff.title),
                    ],
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTypography.chatMessage(fontWeight: FontWeight.w500),
                ),
                Row(
                  children: [
                    if (signoff.projectKey?.isNotEmpty == true) ...[
                      Text(
                        signoff.projectKey!,
                        style: meta.copyWith(
                          color: palette.warning.withValues(alpha: 0.8),
                        ),
                      ),
                      const SizedBox(width: 7),
                    ],
                    Expanded(
                      child: Text(
                        signoffStatusLabel(signoff.status),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: meta.copyWith(
                          color: signoffStatusColor(context, signoff.status),
                        ),
                      ),
                    ),
                    if (updated != null) Text(updated, style: meta),
                  ],
                ),
              ],
            ),
          ),
        ),
        Positioned(
          top: 4,
          bottom: 4,
          left: 0,
          child: SidebarStatusEdge(
            key: Key('signoff-status-${signoff.id}'),
            style: signoff.awaitingViewer
                ? SidebarStatusEdgeStyle.attention
                : signoff.isOpen
                ? SidebarStatusEdgeStyle.running
                : SidebarStatusEdgeStyle.idle,
            semanticLabel: signoff.awaitingViewer
                ? 'Waiting on you'
                : signoffStatusLabel(signoff.status),
          ),
        ),
      ],
    );
  }
}

class _Message extends StatelessWidget {
  const _Message({required this.text, this.onRetry});

  final String text;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    final palette = AppThemePalette.of(context);
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(24),
      children: [
        Text(
          text,
          textAlign: TextAlign.center,
          maxLines: 4,
          overflow: TextOverflow.ellipsis,
          style: AppTypography.body(fontSize: 14, color: palette.inkFaint),
        ),
        if (onRetry != null)
          Center(
            child: TextButton(onPressed: onRetry, child: const Text('Retry')),
          ),
      ],
    );
  }
}
