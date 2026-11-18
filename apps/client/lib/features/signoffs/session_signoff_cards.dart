import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../shared/design/colors.dart';
import '../../shared/design/typography.dart';
import 'signoff_detail_page.dart';
import 'signoff_models.dart';
import 'signoff_repository.dart';

/// A session's sign-offs waiting for a decision, shown in its chat just above
/// the composer — where the agent stopped — so a person reading the chat sees
/// why it is waiting. Tapping one opens it to decide. Mirrors the web's
/// `SessionSignoffCard`: refreshed every 20 seconds and whenever a turn
/// starts or ends.
class SessionSignoffCards extends ConsumerStatefulWidget {
  const SessionSignoffCards({
    super.key,
    required this.workspaceId,
    required this.peonId,
    required this.sessionId,
    required this.running,
  });

  final String workspaceId;
  final String peonId;
  final String sessionId;

  /// A turn starting or ending is when sign-offs appear or change.
  final bool running;

  @override
  ConsumerState<SessionSignoffCards> createState() =>
      _SessionSignoffCardsState();
}

class _SessionSignoffCardsState extends ConsumerState<SessionSignoffCards> {
  Timer? _timer;

  SessionSignoffsKey get _key => (
    workspaceId: widget.workspaceId,
    peonId: widget.peonId,
    sessionId: widget.sessionId,
  );

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 20), (_) => _reload());
  }

  @override
  void didUpdateWidget(SessionSignoffCards oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.running != widget.running) {
      // Not during build: invalidating notifies the provider scope above.
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _reload();
      });
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  void _reload() => ref.invalidate(sessionSignoffsProvider(_key));

  Future<void> _open(SignoffSummary signoff) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => SignoffDetailPage(
          workspaceId: widget.workspaceId,
          peonId: signoff.peonId,
          signoffId: signoff.id,
        ),
      ),
    );
    if (!mounted) return;
    _reload();
    ref.invalidate(workspaceSignoffsProvider(widget.workspaceId));
  }

  @override
  Widget build(BuildContext context) {
    final waiting = (ref.watch(sessionSignoffsProvider(_key)).value ?? const [])
        .where((row) => row.isWaiting)
        .toList();
    if (waiting.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final signoff in waiting)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: _Card(signoff: signoff, onTap: () => _open(signoff)),
            ),
        ],
      ),
    );
  }
}

class _Card extends StatelessWidget {
  const _Card({required this.signoff, required this.onTap});

  final SignoffSummary signoff;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final palette = AppThemePalette.of(context);
    final decide = signoff.canDecide && signoff.status != 'changes_requested';
    const radius = BorderRadius.all(Radius.circular(12));
    return Material(
      key: Key('session-signoff-${signoff.id}'),
      color: colors.surfaceContainerHighest,
      shape: RoundedRectangleBorder(
        borderRadius: radius,
        side: BorderSide(color: colors.outlineVariant),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // The accent edge, as on the web card.
              Container(width: 3, color: colors.tertiary),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text.rich(
                              TextSpan(
                                children: [
                                  TextSpan(
                                    text: '${signoff.displayNumber}  ',
                                    style: TextStyle(color: palette.inkFaint),
                                  ),
                                  TextSpan(text: signoff.title),
                                ],
                              ),
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: AppTypography.body(
                                fontSize: 14,
                                fontWeight: FontWeight.w600,
                                color: colors.onSurface,
                              ),
                            ),
                            if (signoff.summary?.isNotEmpty == true) ...[
                              const SizedBox(height: 2),
                              Text(
                                signoff.summary!,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: AppTypography.body(
                                  fontSize: 12,
                                  height: 1.4,
                                  color: palette.inkMuted,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        decide ? 'Decide' : 'Open',
                        style: AppTypography.body(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: decide ? colors.tertiary : palette.inkMuted,
                        ),
                      ),
                      Icon(
                        LucideIcons.chevronRight,
                        size: 16,
                        color: decide ? colors.tertiary : palette.inkMuted,
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
