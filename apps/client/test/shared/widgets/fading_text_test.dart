import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:overseer_mobile/shared/widgets/fading_text.dart';

void main() {
  Future<void> pump(WidgetTester tester, Widget child) {
    return tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.topLeft,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 120),
              child: child,
            ),
          ),
        ),
      ),
    );
  }

  testWidgets('keeps a multi-line title on one clipped, unfaded-by-Flutter '
      'line', (tester) async {
    await pump(
      tester,
      const FadingText('First line of the title\nsecond line that wraps'),
    );

    final text = tester.widget<Text>(find.byType(Text));
    expect(text.maxLines, 1);
    expect(text.softWrap, isFalse);
    expect(text.overflow, TextOverflow.clip);
    expect(
      text.textSpan!.toPlainText(),
      'First line of the title second line that wraps',
    );
    expect(find.byType(ShaderMask), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a short title stays on one line at its natural height', (
    tester,
  ) async {
    await pump(
      tester,
      const FadingText('Short', style: TextStyle(fontSize: 14, height: 1)),
    );
    final size = tester.getSize(find.byType(FadingText));
    expect(size.width, lessThan(120));
    expect(size.height, 14);

    await pump(
      tester,
      const FadingText(
        'A much longer title that cannot possibly fit\nin one hundred and twenty',
        style: TextStyle(fontSize: 14, height: 1),
      ),
    );
    final longSize = tester.getSize(find.byType(FadingText));
    expect(longSize.width, 120);
    expect(longSize.height, 14);
  });
}
