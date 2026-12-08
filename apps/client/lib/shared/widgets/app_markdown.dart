import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:markdown/markdown.dart' as md;

import '../design/typography.dart';
import 'fading_text.dart';

/// Selectable GitHub-Flavored Markdown for conversational content.
class AppMarkdown extends StatelessWidget {
  const AppMarkdown({
    super.key,
    required this.data,
    required this.textStyle,
    this.selectable = true,
    this.onTapLink,
    this.codeSpanFilePath,
  });

  final String data;
  final TextStyle textStyle;
  final bool selectable;
  final ValueChanged<String>? onTapLink;

  /// Names the file a code span refers to, or null when it is just code. When
  /// set, a code span that names a file — `docs/features/brd.md` — becomes a
  /// link to it, routed through [onTapLink] like any written link. Only for
  /// surfaces whose link handler opens files.
  final String? Function(String code)? codeSpanFilePath;

  @override
  Widget build(BuildContext context) {
    final filePath = codeSpanFilePath;
    return MarkdownBody(
      data: data,
      selectable: selectable,
      inlineSyntaxes: filePath != null && onTapLink != null
          ? [_FileCodeSpanSyntax(filePath)]
          : null,
      styleSheet: _messageStyleSheet(context, textStyle),
      onTapLink: onTapLink == null
          ? null
          : (_, href, _) {
              if (href != null && href.trim().isNotEmpty) {
                onTapLink!(href);
              }
            },
    );
  }
}

/// Agents name a file in backticks far more often than they link it. This
/// claims a single-backtick code span whose text names a file and emits a link
/// around the same code span, so it keeps its look and goes through exactly
/// the routing a written link does. Anything else is left to the default code
/// syntax, which runs after custom ones.
class _FileCodeSpanSyntax extends md.InlineSyntax {
  _FileCodeSpanSyntax(this.filePath)
    : super(r'`([^`\n]+)`', startCharacter: 0x60);

  final String? Function(String code) filePath;

  @override
  bool tryMatch(md.InlineParser parser, [int? startMatchPos]) {
    final start = startMatchPos ?? parser.pos;
    final source = parser.source;
    if (start >= source.length || source.codeUnitAt(start) != 0x60) {
      return false;
    }
    // Part of a longer backtick run: the default syntax owns it.
    if (start > 0 && source.codeUnitAt(start - 1) == 0x60) return false;
    final match = pattern.matchAsPrefix(source, start);
    if (match == null) return false;
    final end = match.end;
    if (end < source.length && source.codeUnitAt(end) == 0x60) return false;
    if (filePath(match[1]!) == null) return false;
    if (_insideLinkLabel(source, start, end)) return false;
    return super.tryMatch(parser, startMatchPos);
  }

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    final code = match[1]!;
    parser.addNode(
      md.Element('a', [md.Element.text('code', code)])
        ..attributes['href'] = code.trim(),
    );
    return true;
  }

  // A code span already inside [label](href) stays code: the link it sits in
  // is the one the operator means.
  static bool _insideLinkLabel(String source, int start, int end) {
    final before = source.substring(0, start);
    if (before.lastIndexOf('[') <= before.lastIndexOf(']')) return false;
    final close = source.indexOf(']', end);
    if (close < 0) return false;
    final next = close + 1 < source.length ? source[close + 1] : '';
    return next == '(' || next == '[';
  }
}

/// A one-line Markdown summary for dense rows.
///
/// Block elements are flattened while inline emphasis remains visible, so a
/// heading or list cannot increase a session row's fixed height.
class AppMarkdownPreview extends StatelessWidget {
  const AppMarkdownPreview({
    super.key,
    required this.data,
    required this.style,
    this.maxLines = 1,
    this.overflow = TextOverflow.fade,
    this.softWrap = false,
  });

  final String data;
  final TextStyle style;
  final int maxLines;

  /// [TextOverflow.fade] renders one line through [FadingText], which only
  /// ever fades horizontally; [maxLines] and [softWrap] are then ignored.
  final TextOverflow overflow;
  final bool softWrap;

  @override
  Widget build(BuildContext context) {
    if (overflow == TextOverflow.fade) {
      return FadingText.rich(_inlineMarkdownSpan(context, data, style));
    }
    return RichText(
      text: _inlineMarkdownSpan(context, data, style),
      maxLines: maxLines,
      overflow: overflow,
      softWrap: softWrap,
      textScaler: MediaQuery.textScalerOf(context),
    );
  }
}

MarkdownStyleSheet _messageStyleSheet(
  BuildContext context,
  TextStyle textStyle,
) {
  final colors = Theme.of(context).colorScheme;
  final fontSize = textStyle.fontSize ?? 14;
  final headingColor = textStyle.color ?? colors.onSurface;
  return MarkdownStyleSheet(
    a: textStyle.copyWith(
      color: colors.primary,
      decoration: TextDecoration.underline,
    ),
    p: textStyle,
    code: AppTypography.mono(
      fontSize: fontSize * 0.86,
      color: colors.tertiary,
    ).copyWith(backgroundColor: Colors.transparent, shadows: const []),
    h1: AppTypography.display(
      fontSize: fontSize * 1.43,
      fontWeight: FontWeight.w700,
      color: headingColor,
      height: 1.25,
    ),
    h2: AppTypography.display(
      fontSize: fontSize * 1.21,
      fontWeight: FontWeight.w700,
      color: headingColor,
      height: 1.25,
    ),
    h3: AppTypography.display(
      fontSize: fontSize * 1.07,
      fontWeight: FontWeight.w700,
      color: headingColor,
      height: 1.25,
    ),
    h4: AppTypography.display(
      fontSize: fontSize,
      fontWeight: FontWeight.w700,
      color: headingColor,
      height: 1.25,
    ),
    h5: AppTypography.display(
      fontSize: fontSize * 0.93,
      fontWeight: FontWeight.w700,
      color: headingColor,
      height: 1.25,
    ),
    h6: AppTypography.display(
      fontSize: fontSize * 0.93,
      fontWeight: FontWeight.w700,
      color: colors.onSurfaceVariant,
      height: 1.25,
    ),
    em: const TextStyle(fontStyle: FontStyle.italic),
    strong: TextStyle(color: headingColor, fontWeight: FontWeight.w700),
    del: const TextStyle(decoration: TextDecoration.lineThrough),
    blockSpacing: 10,
    listIndent: 22,
    listBullet: textStyle.copyWith(color: colors.onSurfaceVariant),
    blockquote: textStyle.copyWith(color: colors.onSurfaceVariant, height: 1.5),
    blockquotePadding: const EdgeInsets.fromLTRB(12, 4, 8, 4),
    blockquoteDecoration: BoxDecoration(
      border: Border(left: BorderSide(color: colors.primary, width: 3)),
    ),
    codeblockPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
    codeblockDecoration: BoxDecoration(
      color: colors.surfaceContainerHighest,
      border: Border.all(color: colors.outlineVariant),
      borderRadius: BorderRadius.circular(7),
    ),
    tableHead: AppTypography.display(
      fontSize: fontSize * 0.86,
      fontWeight: FontWeight.w600,
      color: headingColor,
    ),
    tableBody: textStyle.copyWith(
      fontSize: fontSize * 0.86,
      color: colors.onSurfaceVariant,
    ),
    tableBorder: TableBorder.all(color: colors.outlineVariant),
    tableCellsPadding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7),
    horizontalRuleDecoration: BoxDecoration(
      border: Border(top: BorderSide(color: colors.outline)),
    ),
  );
}

TextSpan _inlineMarkdownSpan(
  BuildContext context,
  String source,
  TextStyle baseStyle,
) {
  final colors = Theme.of(context).colorScheme;
  final document = md.Document(
    extensionSet: md.ExtensionSet.gitHubFlavored,
    encodeHtml: false,
  );
  final nodes = document.parseLines(const LineSplitter().convert(source));
  final children = <InlineSpan>[];
  for (final node in nodes) {
    if (children.isNotEmpty) children.add(const TextSpan(text: ' '));
    children.add(_inlineNode(node, colors));
  }
  return TextSpan(style: baseStyle, children: children);
}

InlineSpan _inlineNode(md.Node node, ColorScheme colors) {
  if (node is md.Text) {
    return TextSpan(text: node.text.replaceAll(RegExp(r'\s+'), ' '));
  }
  if (node is! md.Element) return const TextSpan();
  if (node.tag == 'br') return const TextSpan(text: ' ');
  if (node.tag == 'input' && node.attributes['type'] == 'checkbox') {
    return TextSpan(text: node.attributes.containsKey('checked') ? '☑ ' : '☐ ');
  }
  if (node.tag == 'ul' || node.tag == 'ol') {
    final ordered = node.tag == 'ol';
    final items = node.children ?? const <md.Node>[];
    return TextSpan(
      children: [
        for (final (index, item) in items.indexed) ...[
          if (index > 0) const TextSpan(text: '  '),
          TextSpan(text: ordered ? '${index + 1}. ' : '• '),
          _inlineNode(item, colors),
        ],
      ],
    );
  }

  final style = switch (node.tag) {
    'strong' => const TextStyle(fontWeight: FontWeight.w700),
    'em' => const TextStyle(fontStyle: FontStyle.italic),
    'del' => const TextStyle(decoration: TextDecoration.lineThrough),
    'code' || 'pre' => AppTypography.mono(color: colors.tertiary),
    'a' => TextStyle(
      color: colors.primary,
      decoration: TextDecoration.underline,
    ),
    'h1' ||
    'h2' ||
    'h3' ||
    'h4' ||
    'h5' ||
    'h6' => const TextStyle(fontWeight: FontWeight.w700),
    _ => null,
  };
  return TextSpan(
    style: style,
    children: [
      for (final child in node.children ?? const <md.Node>[])
        _inlineNode(child, colors),
    ],
  );
}
