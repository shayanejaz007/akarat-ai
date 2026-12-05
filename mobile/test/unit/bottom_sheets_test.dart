import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

// The tab bar floats over the tab screens. A bottom sheet opened on a tab's
// own navigator slides in underneath it, and the bar hides the sheet's last
// row: the AI permission sheet lost its "Not now" button that way. Every
// sheet goes on the root navigator, above the bar.
void main() {
  test('every bottom sheet opens above the tab bar', () {
    final missing = <String>[];
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>()) {
      if (!f.path.endsWith('.dart')) continue;
      final src = f.readAsStringSync();
      for (final m in RegExp(r'showModalBottomSheet(<[^>]*>)?\(').allMatches(src)) {
        final call = src.substring(m.end, (m.end + 400).clamp(0, src.length));
        if (!call.contains('useRootNavigator: true')) {
          missing.add('${f.path}:${'\n'.allMatches(src.substring(0, m.start)).length + 1}');
        }
      }
    }
    expect(missing, isEmpty, reason: 'pass useRootNavigator: true');
  });
}
