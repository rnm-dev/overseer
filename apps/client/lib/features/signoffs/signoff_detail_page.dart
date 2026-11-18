import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../shared/design/colors.dart';
import '../../shared/design/typography.dart';
import '../../shared/widgets/app_button.dart';
import '../../shared/widgets/app_navigation_bar.dart';
import '../../shared/widgets/app_text_field.dart';
import '../../shared/widgets/app_underline_tabs.dart';
import 'signoff_list.dart';
import 'signoff_models.dart';
import 'signoff_repository.dart';

sealed class _Choice {
  const _Choice();
}

class _Approve extends _Choice {
  const _Approve(this.optionId);
  final String optionId;
}

class _Reject extends _Choice {
  const _Reject();
}

class _Comment extends _Choice {
  const _Comment();
}

/// The page's whole type scale: one title, one section label, body and
/// muted body, and a small meta line. Nothing else.
class _Type {
  _Type(BuildContext context)
    : title = AppTypography.display(
        fontSize: 20,
        fontWeight: FontWeight.w700,
        color: Theme.of(context).colorScheme.onSurface,
      ),
      label = AppTypography.display(
        fontSize: 11,
        fontWeight: FontWeight.w700,
        letterSpacing: 1.6,
        color: AppThemePalette.of(context).inkMuted,
      ),
      body = AppTypography.body(
        fontSize: 14,
        height: 1.45,
        color: Theme.of(context).colorScheme.onSurface,
      ),
      muted = AppTypography.body(
        fontSize: 14,
        height: 1.45,
        color: AppThemePalette.of(context).inkMuted,
      ),
      meta = AppTypography.body(
        fontSize: 12,
        color: AppThemePalette.of(context).inkFaint,
      );

  final TextStyle title;
  final TextStyle label;
  final TextStyle body;
  final TextStyle muted;
  final TextStyle meta;
}

/// One sign-off: what the agent wants, its options and the decision. Mirrors
/// the web `SignoffView`; the decision is bound to the version on screen.
class SignoffDetailPage extends ConsumerStatefulWidget {
  const SignoffDetailPage({
    super.key,
    required this.workspaceId,
    required this.peonId,
    required this.signoffId,
  });

  final String workspaceId;
  final String peonId;
  final String signoffId;

  @override
  ConsumerState<SignoffDetailPage> createState() => _SignoffDetailPageState();
}

class _SignoffDetailPageState extends ConsumerState<SignoffDetailPage> {
  late final SignoffKey _key = (
    workspaceId: widget.workspaceId,
    peonId: widget.peonId,
    signoffId: widget.signoffId,
  );
  final _message = TextEditingController();
  Timer? _timer;
  _Choice? _choice;
  bool _busy = false;
  bool _history = false;
  String? _notice;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(
      const Duration(seconds: 15),
      (_) => ref.invalidate(signoffViewProvider(_key)),
    );
  }

  @override
  void dispose() {
    _timer?.cancel();
    _message.dispose();
    super.dispose();
  }

  Future<void> _submit(SignoffView view) async {
    final choice = _choice;
    if (choice == null) return;
    setState(() {
      _busy = true;
      _notice = null;
    });
    final text = _message.text.trim();
    try {
      await ref
          .read(signoffRepositoryProvider)
          .decide(
            widget.workspaceId,
            widget.peonId,
            widget.signoffId,
            kind: switch (choice) {
              _Approve() => 'approved',
              _Reject() => 'rejected',
              _Comment() => 'commented',
            },
            baseSeq: view.signoff.headSeq,
            optionId: choice is _Approve ? choice.optionId : null,
            message: text.isEmpty ? null : text,
          );
      _message.clear();
      _choice = null;
      ref.invalidate(workspaceSignoffsProvider(widget.workspaceId));
    } on SignoffException catch (error) {
      _notice = switch (error.code) {
        'SIGNOFF_CHANGED' =>
          '${view.signoff.displayNumber} changed, take another look.',
        'SIGNOFF_SESSION_GONE' => 'Its session no longer exists.',
        _ => error.message,
      };
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        ref.invalidate(signoffViewProvider(_key));
      }
    }
  }

  void _openSession(SignoffSummary signoff) {
    context.pushNamed(
      'session',
      queryParameters: {
        'workspaceId': widget.workspaceId,
        'peonId': signoff.peonId,
        'sessionId': signoff.sessionId,
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(signoffViewProvider(_key));
    final view = async.value;
    final type = _Type(context);
    Widget body;
    if (view == null) {
      body = async.hasError
          ? Padding(
              padding: const EdgeInsets.all(24),
              child: Text(
                async.error is SignoffException &&
                        (async.error! as SignoffException).code ==
                            'PEON_OFFLINE'
                    ? 'The Peon is offline; this sign-off can be read and '
                          'decided once it is back.'
                    : async.error.toString(),
                style: type.muted,
              ),
            )
          : const Center(child: CircularProgressIndicator(strokeWidth: 2));
    } else {
      body = _content(context, view, type);
    }
    return Scaffold(
      key: const Key('signoff-detail-page'),
      body: SafeArea(
        top: false,
        child: Column(
          children: [
            AppNavigationBar(
              showBackButton: true,
              left: Text(
                view?.signoff.displayNumber ?? 'Sign-off',
                style: type.title,
              ),
            ),
            if (view != null)
              AppUnderlineTabs<bool>(
                selected: _history,
                onSelected: (value) => setState(() => _history = value),
                tabs: const [
                  (
                    value: false,
                    label: 'Decision',
                    key: Key('signoff-tab-decision'),
                  ),
                  (
                    value: true,
                    label: 'History',
                    key: Key('signoff-tab-history'),
                  ),
                ],
              ),
            Expanded(child: body),
          ],
        ),
      ),
    );
  }

  Widget _content(BuildContext context, SignoffView view, _Type type) {
    final colors = Theme.of(context).colorScheme;
    final signoff = view.signoff;
    final deciding = signoff.canDecide;
    final commentable =
        !signoff.orphaned &&
        (signoff.status == 'pending' || signoff.status == 'changes_requested');
    final approval = view.events.lastWhereOrNull((e) => e.kind == 'approved');
    final executed = view.events.lastWhereOrNull(
      (e) => e.kind == 'executed' || e.kind == 'interrupted',
    );
    final results = executed?.results ?? const <String, SignoffResult>{};
    final options = approval != null && !deciding
        ? view.options.where((o) => o.id == approval.optionId).toList()
        : view.options;

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
      children: [
        // Where it comes from, and a way into its session.
        Row(
          children: [
            Expanded(
              child: Text(
                [
                  signoff.peonName,
                  if (signoff.projectKey != null) signoff.projectKey!,
                ].join(' · '),
                style: type.meta,
              ),
            ),
            InkWell(
              key: const Key('signoff-open-session'),
              onTap: () => _openSession(signoff),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Text(
                  'Open session',
                  style: type.meta.copyWith(color: colors.tertiary),
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: 8),
        Text(view.title, style: type.title),
        const SizedBox(height: 4),
        Text(
          [
            signoffStatusLabel(signoff.status),
            if (deciding) 'your decision',
            if (signoff.orphaned) 'its session no longer exists',
          ].join(' — '),
          style: type.body.copyWith(
            color: signoffStatusColor(context, signoff.status),
          ),
        ),
        const SizedBox(height: 20),
        if (_history)
          ..._historyItems(view, type)
        else ...[
          _Folded(text: view.summary, lines: 4, style: type.muted),
          for (final excerpt in view.context) ...[
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.only(left: 12),
              decoration: BoxDecoration(
                border: Border(
                  left: BorderSide(color: colors.outlineVariant, width: 2),
                ),
              ),
              child: Text(excerpt, style: type.muted),
            ),
          ],
          const SizedBox(height: 24),
          Text(deciding ? 'OPTIONS — PICK ONE' : 'OPTION', style: type.label),
          const SizedBox(height: 8),
          for (final option in options) ...[
            _optionCard(context, view, option, deciding, results, type),
            const SizedBox(height: 8),
          ],
          if (deciding || commentable) ..._otherChoices(context, view, type),
          if (_notice != null) ...[
            const SizedBox(height: 12),
            Text(_notice!, style: type.body.copyWith(color: colors.error)),
          ],
          if (const {'done', 'partly_done', 'failed'}.contains(signoff.status))
            Padding(
              padding: const EdgeInsets.only(top: 16),
              child: Text(
                'Results are reported by the agent.',
                style: type.meta,
              ),
            ),
        ],
      ],
    );
  }

  List<Widget> _historyItems(SignoffView view, _Type type) {
    String when(int ms) {
      final t = DateTime.fromMillisecondsSinceEpoch(ms).toLocal();
      String two(int v) => v.toString().padLeft(2, '0');
      return '${two(t.day)}.${two(t.month)} ${two(t.hour)}:${two(t.minute)}';
    }

    return [
      for (final event in view.events)
        Padding(
          key: Key('signoff-event-${event.seq}'),
          padding: const EdgeInsets.only(bottom: 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '${event.label} · ${event.author} · ${when(event.createdAt)}',
                style: type.meta,
              ),
              if (event.message != null) ...[
                const SizedBox(height: 4),
                Text(event.message!, style: type.body),
              ],
            ],
          ),
        ),
    ];
  }

  Widget _optionCard(
    BuildContext context,
    SignoffView view,
    SignoffOption option,
    bool deciding,
    Map<String, SignoffResult> results,
    _Type type,
  ) {
    final colors = Theme.of(context).colorScheme;
    final selected =
        _choice is _Approve && (_choice! as _Approve).optionId == option.id;
    const radius = BorderRadius.all(Radius.circular(12));
    return Material(
      color: colors.surfaceContainerHighest,
      shape: RoundedRectangleBorder(
        borderRadius: radius,
        side: BorderSide(
          color: selected ? colors.tertiary : colors.outlineVariant,
          width: selected ? 1.5 : 1,
        ),
      ),
      child: InkWell(
        key: Key('signoff-option-${option.id}'),
        borderRadius: radius,
        onTap: deciding
            ? () => setState(() => _choice = _Approve(option.id))
            : null,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  if (deciding) ...[
                    Icon(
                      selected ? LucideIcons.circleCheck : LucideIcons.circle,
                      size: 18,
                      color: selected ? colors.tertiary : colors.outline,
                    ),
                    const SizedBox(width: 10),
                  ],
                  Expanded(
                    child: Text(
                      option.label,
                      style: type.body.copyWith(fontWeight: FontWeight.w600),
                    ),
                  ),
                  if (option.recommended)
                    Text(
                      'RECOMMENDED',
                      style: type.label.copyWith(color: colors.tertiary),
                    ),
                ],
              ),
              if (option.rationale != null) ...[
                const SizedBox(height: 4),
                Text(option.rationale!, style: type.muted),
              ],
              for (final (index, action) in option.actions.indexed)
                _actionRow(
                  context,
                  action,
                  results[action.id],
                  option.actions.length > 1 ? '${index + 1}.' : '→',
                  type,
                ),
              if (selected) ...[
                const SizedBox(height: 12),
                Align(
                  alignment: Alignment.centerRight,
                  child: AppButton(
                    key: const Key('signoff-go-ahead'),
                    size: AppButtonSize.sm,
                    loading: _busy,
                    onPressed: () => _submit(view),
                    child: const Text('Go ahead'),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _actionRow(
    BuildContext context,
    SignoffAction action,
    SignoffResult? result,
    String marker,
    _Type type,
  ) {
    final colors = Theme.of(context).colorScheme;
    final mark = result == null
        ? marker
        : result.outcome == 'done'
        ? '✓'
        : result.outcome == 'failed'
        ? '!'
        : '·';
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 20,
            child: Text(
              mark,
              style: type.body.copyWith(
                color: result?.outcome == 'failed'
                    ? colors.error
                    : AppThemePalette.of(context).inkMuted,
              ),
            ),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(action.summary, style: type.body),
                if (action.detail != null) ...[
                  const SizedBox(height: 4),
                  _Folded(text: action.detail!, lines: 4, style: type.muted),
                ],
                if (result?.note != null) ...[
                  const SizedBox(height: 4),
                  Text(result!.note!, style: type.meta),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  List<Widget> _otherChoices(
    BuildContext context,
    SignoffView view,
    _Type type,
  ) {
    final choice = _choice;
    final writing = choice is _Reject || choice is _Comment;
    return [
      const SizedBox(height: 8),
      Row(
        children: [
          AppButton(
            key: const Key('signoff-comment'),
            size: AppButtonSize.sm,
            variant: AppButtonVariant.ghost,
            onPressed: () => setState(() => _choice = const _Comment()),
            child: const Text('Suggest something else'),
          ),
          const Spacer(),
          if (view.signoff.canDecide)
            AppButton(
              key: const Key('signoff-reject'),
              size: AppButtonSize.sm,
              variant: AppButtonVariant.dangerGhost,
              onPressed: () => setState(() => _choice = const _Reject()),
              child: const Text('Reject'),
            ),
        ],
      ),
      if (writing) ...[
        const SizedBox(height: 8),
        AppTextField(
          key: const Key('signoff-message'),
          controller: _message,
          hint: choice is _Reject
              ? 'Why (optional)'
              : 'What should the agent do instead?',
          minLines: 3,
          maxLines: 8,
          maxLength: 8000,
          keyboardType: TextInputType.multiline,
          textInputAction: TextInputAction.newline,
          onChanged: (_) => setState(() {}),
        ),
        const SizedBox(height: 8),
        Align(
          alignment: Alignment.centerRight,
          child: AppButton(
            key: const Key('signoff-submit'),
            size: AppButtonSize.sm,
            variant: choice is _Reject
                ? AppButtonVariant.danger
                : AppButtonVariant.primary,
            loading: _busy,
            disabled: choice is _Comment && _message.text.trim().isEmpty,
            onPressed: () => _submit(view),
            child: Text(choice is _Reject ? 'Reject' : 'Send'),
          ),
        ),
      ],
    ];
  }
}

/// Long agent text is folded to a few lines; one tap shows the rest.
class _Folded extends StatefulWidget {
  const _Folded({required this.text, required this.lines, required this.style});

  final String text;
  final int lines;
  final TextStyle style;

  @override
  State<_Folded> createState() => _FoldedState();
}

class _FoldedState extends State<_Folded> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final long =
        widget.text.length > widget.lines * 80 ||
        '\n'.allMatches(widget.text).length >= widget.lines;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          widget.text,
          style: widget.style,
          maxLines: long && !_open ? widget.lines : null,
          overflow: long && !_open ? TextOverflow.ellipsis : null,
        ),
        if (long)
          GestureDetector(
            onTap: () => setState(() => _open = !_open),
            child: Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                _open ? 'Show less' : 'Show more',
                style: widget.style.copyWith(
                  color: Theme.of(context).colorScheme.tertiary,
                ),
              ),
            ),
          ),
      ],
    );
  }
}

extension<T> on List<T> {
  T? lastWhereOrNull(bool Function(T) test) {
    for (var i = length - 1; i >= 0; i--) {
      if (test(this[i])) return this[i];
    }
    return null;
  }
}
