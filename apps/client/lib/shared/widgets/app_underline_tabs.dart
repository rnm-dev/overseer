import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import '../design/typography.dart';

typedef AppUnderlineTab<T> = ({T value, String label, Key? key});

/// Equal-width text tabs with an underline that slides to the selection —
/// the section switcher used by Peon Settings and Stats.
class AppUnderlineTabs<T> extends StatelessWidget {
  const AppUnderlineTabs({
    super.key,
    required this.tabs,
    required this.selected,
    required this.onSelected,
  });

  final List<AppUnderlineTab<T>> tabs;
  final T selected;
  final ValueChanged<T> onSelected;

  static const height = 48.0;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final index = tabs.indexWhere((tab) => tab.value == selected);
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    return Container(
      height: height,
      decoration: BoxDecoration(
        color: Theme.of(context).scaffoldBackgroundColor,
        border: Border(bottom: BorderSide(color: colors.outlineVariant)),
      ),
      child: Stack(
        children: [
          Row(
            children: [
              for (final tab in tabs)
                Expanded(
                  child: Semantics(
                    selected: tab.value == selected,
                    button: true,
                    child: InkWell(
                      key: tab.key,
                      onTap: () => onSelected(tab.value),
                      child: Center(
                        child: AnimatedDefaultTextStyle(
                          duration: reduceMotion
                              ? Duration.zero
                              : const Duration(milliseconds: 180),
                          style: AppTypography.display(
                            fontSize: 13,
                            fontWeight: FontWeight.w700,
                            color: tab.value == selected
                                ? colors.primary
                                : colors.onSurfaceVariant,
                          ),
                          child: Text(tab.label, maxLines: 1),
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
          if (index >= 0)
            AnimatedAlign(
              duration: reduceMotion
                  ? Duration.zero
                  : const Duration(milliseconds: 240),
              curve: Curves.easeOutCubic,
              alignment: Alignment(
                tabs.length == 1 ? 0 : -1 + 2 * index / (tabs.length - 1),
                1,
              ),
              child: FractionallySizedBox(
                widthFactor: 1 / tabs.length,
                child: Container(
                  key: const Key('app-underline-tabs-indicator'),
                  height: 2,
                  color: colors.primary,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Puts [header] above a scrolling [child] and gets it out of the way while
/// reading: scrolling down slides the header up and away, any scroll up (or
/// reaching the top) brings it straight back. Only the primary vertical
/// scrollable directly inside [child] drives it.
class AutoHidingHeader extends StatefulWidget {
  const AutoHidingHeader({
    super.key,
    required this.header,
    required this.child,
    this.headerHeight = AppUnderlineTabs.height,
  });

  final Widget header;
  final Widget child;
  final double headerHeight;

  @override
  State<AutoHidingHeader> createState() => _AutoHidingHeaderState();
}

class _AutoHidingHeaderState extends State<AutoHidingHeader>
    with SingleTickerProviderStateMixin {
  late final AnimationController _visible = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 220),
    value: 1,
  );

  // Ignore jitter: only a deliberate drag of this many pixels hides it.
  static const _hideAfter = 24.0;
  double _downDistance = 0;

  @override
  void dispose() {
    _visible.dispose();
    super.dispose();
  }

  void _show() {
    _downDistance = 0;
    if (_visible.status != AnimationStatus.forward && _visible.value < 1) {
      _visible.forward();
    }
  }

  void _hide() {
    if (_visible.status != AnimationStatus.reverse && _visible.value > 0) {
      _visible.reverse();
    }
  }

  bool _onScroll(ScrollNotification notification) {
    if (notification.depth != 0 || notification.metrics.axis != Axis.vertical) {
      return false;
    }
    final metrics = notification.metrics;
    if (metrics.pixels <= metrics.minScrollExtent + widget.headerHeight) {
      _show();
      return false;
    }
    if (notification is UserScrollNotification) {
      if (notification.direction == ScrollDirection.forward) _show();
      return false;
    }
    if (notification is ScrollUpdateNotification) {
      final delta = notification.scrollDelta ?? 0;
      if (delta > 0) {
        _downDistance += delta;
        if (_downDistance > _hideAfter) _hide();
      } else if (delta < 0) {
        _show();
      }
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    _visible.duration = reduceMotion
        ? Duration.zero
        : const Duration(milliseconds: 220);
    final curved = CurvedAnimation(
      parent: _visible,
      curve: Curves.easeOutCubic,
      reverseCurve: Curves.easeInCubic,
    );
    return Column(
      children: [
        ClipRect(
          child: SizeTransition(
            key: const Key('auto-hiding-header'),
            sizeFactor: curved,
            alignment: Alignment.bottomCenter,
            child: FadeTransition(opacity: curved, child: widget.header),
          ),
        ),
        Expanded(
          child: NotificationListener<ScrollNotification>(
            onNotification: _onScroll,
            child: widget.child,
          ),
        ),
      ],
    );
  }
}
