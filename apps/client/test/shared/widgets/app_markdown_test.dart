import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:overseer_mobile/features/sessions/domain/file_link_transformer.dart';
import 'package:overseer_mobile/shared/widgets/app_markdown.dart';

void main() {
  Future<List<String>> tapEveryLink(
    WidgetTester tester,
    String data, {
    bool linkCodeSpans = true,
  }) async {
    final opened = <String>[];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: AppMarkdown(
            data: data,
            selectable: false,
            textStyle: const TextStyle(fontSize: 14),
            onTapLink: opened.add,
            codeSpanFilePath: linkCodeSpans
                ? const FileLinkTransformer().inlineCodeFilePath
                : null,
          ),
        ),
      ),
    );
    for (final text in tester.widgetList<RichText>(find.byType(RichText))) {
      text.text.visitChildren((span) {
        if (span is TextSpan && span.recognizer is TapGestureRecognizer) {
          (span.recognizer! as TapGestureRecognizer).onTap?.call();
        }
        return true;
      });
    }
    return opened;
  }

  testWidgets('a file named in backticks opens like a written link', (
    tester,
  ) async {
    expect(
      await tapEveryLink(tester, 'I rewrote the BRD: `docs/features/brd.md`'),
      ['docs/features/brd.md'],
    );
  });

  testWidgets('code that only resembles a path stays code', (tester) async {
    expect(
      await tapEveryLink(tester, 'Read `item.text` from `/api/v1/sessions`.'),
      isEmpty,
    );
    expect(await tapEveryLink(tester, '``docs/spec.md``'), isEmpty);
  });

  testWidgets('a code span inside a link keeps the link it sits in', (
    tester,
  ) async {
    expect(
      await tapEveryLink(
        tester,
        'See [the `docs/spec.md` page](https://example.com/spec).',
      ),
      allOf(isNotEmpty, everyElement('https://example.com/spec')),
    );
  });

  testWidgets('without a file resolver a path in backticks is plain code', (
    tester,
  ) async {
    expect(
      await tapEveryLink(tester, '`docs/spec.md`', linkCodeSpans: false),
      isEmpty,
    );
  });
}
