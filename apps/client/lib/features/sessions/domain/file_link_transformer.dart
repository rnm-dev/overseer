class ProjectFileLinkContext {
  const ProjectFileLinkContext({
    required this.peonId,
    required this.projectId,
    required this.projectRoot,
    this.currentOrigin,
  });

  final String peonId;
  final String projectId;
  final String projectRoot;
  final String? currentOrigin;
}

class ProjectFileLink {
  const ProjectFileLink({required this.relativePath, required this.viewerHref});

  final String relativePath;
  final String viewerHref;
}

class FileLinkTransformer {
  const FileLinkTransformer();

  ProjectFileLink? projectFile(String href, ProjectFileLinkContext context) {
    final decoded = _decodedPath(href, context.currentOrigin);
    if (decoded == null) return null;
    final root = context.projectRoot
        .replaceAll('\\', '/')
        .replaceFirst(RegExp(r'/+$'), '');
    // An agent cites a line as file.ts:312 or :312:4; the position is not part
    // of the name on disk.
    final candidate = decoded.path
        .replaceAll('\\', '/')
        .replaceFirst(_sourcePosition, '');
    if (root.isEmpty) return null;
    final String relative;
    if (decoded.relative) {
      // Written the way the project names it — docs/spec.md — a relative path
      // can only mean the project root.
      relative = candidate.replaceFirst(RegExp(r'^\./'), '');
    } else {
      if (candidate == root || !candidate.startsWith('$root/')) return null;
      relative = candidate.substring(root.length + 1);
    }
    final segments = relative.split('/');
    if (segments.isEmpty ||
        segments.any(
          (segment) => segment.isEmpty || segment == '.' || segment == '..',
        )) {
      return null;
    }
    final encoded = segments.map(Uri.encodeComponent).join('/');
    return ProjectFileLink(
      relativePath: relative,
      viewerHref:
          '/view/${Uri.encodeComponent(context.peonId)}/'
          '${Uri.encodeComponent(context.projectId)}/$encoded${decoded.suffix}',
    );
  }

  String? localFilePath(String href) {
    if (href.isEmpty) return null;
    var path = href;
    try {
      path = Uri.decodeFull(path);
    } on FormatException {
      // Keep malformed escapes intact, matching the web fallback.
    }
    if (path.startsWith('file://')) {
      final uri = Uri.tryParse(path);
      if (uri == null) return null;
      path = uri.path;
    }
    final absolutePosix = path.startsWith('/') && !path.startsWith('//');
    final absoluteWindows = RegExp(r'^[a-zA-Z]:[\\/]').hasMatch(path);
    if (!absolutePosix && !absoluteWindows) return null;
    return path
        .replaceFirst(RegExp(r'#L\d+(?:-L?\d+)?$'), '')
        .replaceFirst(_sourcePosition, '');
  }

  /// The file a relative link names — docs/spec.md, report.md:12 — without its
  /// query, fragment or position. Peon resolves it against the session's
  /// directory. Mirrors `relativeFilePath` in the web client.
  String? relativeFilePath(String href) {
    if (href.isEmpty) return null;
    final path = href.split(RegExp(r'[?#]')).first;
    if (!isRelativeFilePath(path)) return null;
    var decoded = path;
    try {
      decoded = Uri.decodeFull(path);
    } on FormatException {
      // Keep malformed escapes intact, matching the web fallback.
    }
    final relative = decoded
        .replaceFirst(RegExp(r'^\./'), '')
        .replaceFirst(_sourcePosition, '');
    final segments = relative.split('/');
    return segments.any(
          (segment) => segment.isEmpty || segment == '.' || segment == '..',
        )
        ? null
        : relative;
  }

  /// The file a code span names, or null when it only resembles a path.
  ///
  /// Inline code is not a link, so it is held to a stricter test than one: an
  /// agent writes `docs/features/brd.md` meaning the file, but also
  /// `item.text`, `/api/v1/sessions` and `react-dom/server` meaning anything
  /// but. The name must end in an extension with a letter in it and sit in a
  /// folder: a bare `RichText.tsx` abbreviates a file named in full earlier,
  /// and against the project root it is not there. Mirrors
  /// `inlineCodeFilePath` in the web client.
  String? inlineCodeFilePath(String code) {
    final text = code.trim();
    if (text.isEmpty ||
        text.length > 1024 ||
        !_inlineCodePathChars.hasMatch(text)) {
      return null;
    }
    final path = localFilePath(text) ?? relativeFilePath(text);
    if (path == null) return null;
    final name = path.split(RegExp(r'[/\\]')).last;
    if (!_fileExtension.hasMatch(name)) return null;
    return path.contains(RegExp(r'[/\\]')) ? path : null;
  }
}

/// Whether a scheme-less, rootless path names a file: docs/spec.md,
/// report.md:12. Fragments, queries and web addresses are not files.
bool isRelativeFilePath(String path) {
  if (path.isEmpty || RegExp(r'^[/#?]').hasMatch(path)) return false;
  final withoutPosition = path.replaceFirstMapped(
    _namePosition,
    (match) => match.group(1)!,
  );
  if (RegExp(r'^[a-zA-Z][a-zA-Z0-9+.-]*:').hasMatch(withoutPosition)) {
    return false;
  }
  final segments = path.replaceFirst(RegExp(r'^\./'), '').split('/');
  return segments.length > 1 ? !_bareHost.hasMatch(segments.first) : true;
}

final _sourcePosition = RegExp(r':\d+(?::\d+)?$');
// report.md:12 reads to a URL parser as the scheme `report.md`; the extension
// is what says it is a file, and requiring one keeps javascript:1 a scheme.
final _namePosition = RegExp(r'(\.[a-zA-Z0-9_-]+):\d+(?::\d+)?$');
// A scheme-less path that is really a web address: example.com/pricing.
final _bareHost = RegExp(
  r'^[^/]+\.(?:com|org|net|io|dev|app|ai|co|me|sh|ru|kz)$',
  caseSensitive: false,
);
final _inlineCodePathChars = RegExp(r'''^[^\s`'"()<>{}\[\]|;,*?$!=&^]+$''');
final _fileExtension = RegExp(
  r'[^/\\.]\.([a-zA-Z0-9_-]*[a-zA-Z][a-zA-Z0-9_-]*)$',
);

({String path, String suffix}) _splitSuffix(String value) {
  final index = value.indexOf(RegExp(r'[?#]'));
  return index < 0
      ? (path: value, suffix: '')
      : (path: value.substring(0, index), suffix: value.substring(index));
}

({String path, String suffix, bool relative})? _decodedPath(
  String href,
  String? currentOrigin,
) {
  if (RegExp(r'^https?://', caseSensitive: false).hasMatch(href)) {
    final uri = Uri.tryParse(href);
    final origin = Uri.tryParse(currentOrigin ?? '');
    if (uri == null ||
        origin == null ||
        uri.scheme != origin.scheme ||
        uri.host != origin.host ||
        uri.port != origin.port) {
      return null;
    }
    return (path: uri.path, suffix: _uriSuffix(uri), relative: false);
  }
  if (href.startsWith('file://')) {
    final uri = Uri.tryParse(href);
    if (uri == null) return null;
    return (path: uri.path, suffix: _uriSuffix(uri), relative: false);
  }
  final split = _splitSuffix(href);
  final absoluteWindows = RegExp(r'^[a-zA-Z]:[\\/]').hasMatch(split.path);
  final absolute =
      absoluteWindows ||
      (split.path.startsWith('/') && !split.path.startsWith('//'));
  if (!absolute && !isRelativeFilePath(split.path)) return null;
  try {
    return (
      path: Uri.decodeFull(split.path),
      suffix: split.suffix,
      relative: !absolute,
    );
  } on FormatException {
    return null;
  }
}

String _uriSuffix(Uri uri) {
  final query = uri.hasQuery ? '?${uri.query}' : '';
  final fragment = uri.hasFragment ? '#${uri.fragment}' : '';
  return '$query$fragment';
}
