import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:overseer_mobile/shared/widgets/app_underline_tabs.dart';

void main() {
  Widget app({ValueChanged<int>? onSelected, int selected = 0}) => MaterialApp(
    home: Scaffold(
      body: AutoHidingHeader(
        header: AppUnderlineTabs<int>(
          selected: selected,
          onSelected: onSelected ?? (_) {},
          tabs: [
            for (final value in [0, 1, 2])
              (value: value, label: 'Tab $value', key: Key('tab-$value')),
          ],
        ),
        child: ListView(
          key: const Key('list'),
          children: [
            for (var i = 0; i < 60; i++)
              SizedBox(height: 48, child: Text('$i')),
          ],
        ),
      ),
    ),
  );

  double headerHeight(WidgetTester tester) =>
      tester.getSize(find.byKey(const Key('auto-hiding-header'))).height;

  testWidgets('selects tabs and slides the underline to the selection', (
    tester,
  ) async {
    int? picked;
    await tester.pumpWidget(app(onSelected: (v) => picked = v, selected: 2));
    await tester.tap(find.byKey(const Key('tab-1')));
    expect(picked, 1);
    final indicator = tester.getRect(
      find.byKey(const Key('app-underline-tabs-indicator')),
    );
    final last = tester.getRect(find.byKey(const Key('tab-2')));
    expect(indicator.left, closeTo(last.left, 0.5));
    expect(indicator.width, closeTo(last.width, 0.5));
  });

  testWidgets('hides on scroll down, returns on scroll up and at the top', (
    tester,
  ) async {
    await tester.pumpWidget(app());
    expect(headerHeight(tester), AppUnderlineTabs.height);

    // A small nudge is ignored.
    await tester.drag(find.byKey(const Key('list')), const Offset(0, -10));
    await tester.pumpAndSettle();
    expect(headerHeight(tester), AppUnderlineTabs.height);

    await tester.drag(find.byKey(const Key('list')), const Offset(0, -400));
    await tester.pumpAndSettle();
    expect(headerHeight(tester), 0);

    await tester.drag(find.byKey(const Key('list')), const Offset(0, 30));
    await tester.pumpAndSettle();
    expect(headerHeight(tester), AppUnderlineTabs.height);

    await tester.drag(find.byKey(const Key('list')), const Offset(0, -400));
    await tester.pumpAndSettle();
    expect(headerHeight(tester), 0);
    await tester.fling(
      find.byKey(const Key('list')),
      const Offset(0, 3000),
      5000,
    );
    await tester.pumpAndSettle();
    expect(headerHeight(tester), AppUnderlineTabs.height);
  });
}
