import 'package:flutter_test/flutter_test.dart';
import 'package:overseer_mobile/features/sessions/domain/file_link_transformer.dart';

void main() {
  const transformer = FileLinkTransformer();
  const context = ProjectFileLinkContext(
    peonId: 'peon/id',
    projectId: 'project id',
    projectRoot: '/rnm/websitev2',
    currentOrigin: 'https://overseer.rnm.dev',
  );

  test('maps absolute project paths to canonical viewer links', () {
    expect(
      transformer
          .projectFile('/rnm/websitev2/docs/ivr sales.html#flow', context)
          ?.viewerHref,
      '/view/peon%2Fid/project%20id/docs/ivr%20sales.html#flow',
    );
    expect(
      transformer
          .projectFile('file:///rnm/websitev2/docs/index.html', context)
          ?.relativePath,
      'docs/index.html',
    );
    expect(
      transformer
          .projectFile(
            'https://overseer.rnm.dev/rnm/websitev2/docs/index.html?print=1',
            context,
          )
          ?.viewerHref,
      '/view/peon%2Fid/project%20id/docs/index.html?print=1',
    );
    expect(
      transformer
          .projectFile(
            r'C:\work\site\docs\index.html',
            const ProjectFileLinkContext(
              peonId: 'peon/id',
              projectId: 'project id',
              projectRoot: r'C:\work\site',
            ),
          )
          ?.relativePath,
      'docs/index.html',
    );
  });

  test('does not rewrite external, sibling, relative, or traversing links', () {
    expect(
      transformer.projectFile(
        'https://example.com/rnm/websitev2/docs/index.html',
        context,
      ),
      isNull,
    );
    expect(
      transformer.projectFile('/rnm/websitev20/docs/index.html', context),
      isNull,
    );
    expect(transformer.projectFile('/rnm/websitev2', context), isNull);
    expect(transformer.projectFile('docs/../secret.html', context), isNull);
    expect(transformer.projectFile('example.com/pricing', context), isNull);
    expect(
      transformer.projectFile('/rnm/websitev2/docs/../secret.html', context),
      isNull,
    );
  });

  test('recognizes local files and strips Codex source positions', () {
    expect(
      transformer.localFilePath('/work/lib/main.dart:12:4'),
      '/work/lib/main.dart',
    );
    expect(
      transformer.localFilePath('file:///work/lib/main.dart#L12-L18'),
      '/work/lib/main.dart',
    );
    expect(
      transformer.localFilePath(r'C:\work\lib\main.dart:12'),
      r'C:\work\lib\main.dart',
    );
    expect(transformer.localFilePath('docs/main.dart'), isNull);
    expect(transformer.localFilePath('https://example.com/main.dart'), isNull);
  });

  test('a relative path names a file in the project, at any position', () {
    final link = transformer.projectFile('docs/features/brd.md:12', context);
    expect(link?.relativePath, 'docs/features/brd.md');
    expect(
      link?.viewerHref,
      '/view/peon%2Fid/project%20id/docs/features/brd.md',
    );
    expect(
      transformer.projectFile('./README.md', context)?.relativePath,
      'README.md',
    );
  });

  test('a relative link outside a project names a session file', () {
    expect(transformer.relativeFilePath('docs/spec.md'), 'docs/spec.md');
    expect(
      transformer.relativeFilePath('./report%20final.md#L4'),
      'report final.md',
    );
    expect(transformer.relativeFilePath('report.md:12'), 'report.md');
    expect(transformer.relativeFilePath('docs/../secret.md'), isNull);
    expect(transformer.relativeFilePath('#heading'), isNull);
    expect(transformer.relativeFilePath('example.com/pricing'), isNull);
    expect(transformer.relativeFilePath('javascript:1'), isNull);
    expect(transformer.relativeFilePath('mailto:ops@rnm.dev'), isNull);
  });

  test('a code span that names a file is recognised as one', () {
    for (final (code, path) in [
      ('docs/features/brd.md', 'docs/features/brd.md'),
      (
        'apps/web/src/shared/RichText.tsx:74',
        'apps/web/src/shared/RichText.tsx',
      ),
      ('/rnm/overseer/docs/index.md', '/rnm/overseer/docs/index.md'),
      (r'C:\work\site\index.html', r'C:\work\site\index.html'),
      ('file:///home/peon/out/report.html', '/home/peon/out/report.html'),
    ]) {
      expect(transformer.inlineCodeFilePath(code), path, reason: code);
    }
  });

  test('code that only resembles a path stays code', () {
    for (final code in [
      'npm',
      'RichText.tsx',
      'README.md',
      'item.text',
      'config.auth',
      'foo.bar()',
      'v1.2.3',
      '/api/v1/sessions',
      'react-dom/server',
      'node:fs',
      'https://example.com/a.md',
      'example.com/a.html',
      'docs/../secret.md',
      'my file.md',
      'a/b',
    ]) {
      expect(transformer.inlineCodeFilePath(code), isNull, reason: code);
    }
  });
}
