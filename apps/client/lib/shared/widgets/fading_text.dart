import 'package:flutter/widgets.dart';

/// Single-line text that fades out at its trailing edge when it does not fit.
///
/// Use this instead of `TextOverflow.fade`. Flutter's fade turns vertical
/// whenever the paragraph exceeds its line limit — a title containing a line
/// break is enough — so a row title would fade top-to-bottom. This widget
/// flattens line breaks to spaces, always lays the text out on one clipped
/// line, and masks only the trailing [fadeWidth] logical pixels, and only when
/// the text is actually wider than the space it was given.
class FadingText extends StatelessWidget {
  const FadingText(
    String this.data, {
    super.key,
    this.style,
    this.textAlign = TextAlign.start,
    this.fadeWidth = defaultFadeWidth,
  }) : span = null;

  const FadingText.rich(
    InlineSpan this.span, {
    super.key,
    this.style,
    this.textAlign = TextAlign.start,
    this.fadeWidth = defaultFadeWidth,
  }) : data = null;

  static const double defaultFadeWidth = 28;

  final String? data;
  final InlineSpan? span;
  final TextStyle? style;
  final TextAlign textAlign;
  final double fadeWidth;

  /// The plain text this widget shows, after line breaks are flattened.
  String get plainText => (span ?? TextSpan(text: data)).toPlainText();

  @override
  Widget build(BuildContext context) {
    final defaultStyle = DefaultTextStyle.of(context);
    final effectiveStyle = style == null || style!.inherit
        ? defaultStyle.style.merge(style)
        : style!;
    final textDirection = Directionality.of(context);
    final textScaler = MediaQuery.textScalerOf(context);
    final content = TextSpan(
      style: effectiveStyle,
      children: [_singleLine(span ?? TextSpan(text: data))],
    );

    // The natural width does not depend on the incoming constraints, so it is
    // measured once here and compared with the painted bounds in the mask.
    final painter = TextPainter(
      text: content,
      textDirection: textDirection,
      textScaler: textScaler,
      maxLines: 1,
    )..layout();
    final naturalWidth = painter.width;
    painter.dispose();

    return ShaderMask(
      blendMode: BlendMode.dstIn,
      shaderCallback: (bounds) {
        final overflows = naturalWidth > bounds.width + 0.5;
        final solidEnd = overflows && bounds.width > 0
            ? (1 - fadeWidth / bounds.width).clamp(0.0, 1.0)
            : 1.0;
        return LinearGradient(
          begin: AlignmentDirectional.centerStart,
          end: AlignmentDirectional.centerEnd,
          colors: [
            const Color(0xFFFFFFFF),
            const Color(0xFFFFFFFF),
            overflows ? const Color(0x00FFFFFF) : const Color(0xFFFFFFFF),
          ],
          stops: [0, solidEnd, 1],
        ).createShader(bounds, textDirection: textDirection);
      },
      child: Text.rich(
        content,
        textAlign: textAlign,
        textDirection: textDirection,
        textScaler: textScaler,
        maxLines: 1,
        softWrap: false,
        overflow: TextOverflow.clip,
      ),
    );
  }
}

final RegExp _lineBreaks = RegExp(r'[\r\n  ]+');

InlineSpan _singleLine(InlineSpan span) {
  if (span is! TextSpan) return span;
  final text = span.text;
  return TextSpan(
    text: text?.replaceAll(_lineBreaks, ' '),
    style: span.style,
    recognizer: span.recognizer,
    mouseCursor: span.mouseCursor,
    onEnter: span.onEnter,
    onExit: span.onExit,
    semanticsLabel: span.semanticsLabel,
    locale: span.locale,
    spellOut: span.spellOut,
    children: span.children?.map(_singleLine).toList(growable: false),
  );
}
