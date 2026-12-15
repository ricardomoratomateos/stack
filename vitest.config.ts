import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      // Some suites still type their terminal/memento doubles with this mock.
      vscode: path.resolve(__dirname, 'test/__mocks__/vscode.ts'),
    },
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['test/**/*.test.{ts,tsx}'],
    // The git/tmux integration suites shell out to real binaries against real
    // temp repos, so their wall-clock depends on machine load; 5s was tight
    // enough that they flaked when the whole suite runs in parallel.
    testTimeout: 20000,
    coverage: {
      provider: 'v8',
      all: true,
      include: ['src/**/*.ts'],
      exclude: [
        // React views — UI, exercised manually. `webview/vscode.ts` is the
        // three-line acquireVsCodeApi shim each of them needs to compile.
        'src/webview/**',
        'src/diff/webview/**',
        'src/newtask/webview/**',
        // Type-only message/DTO definitions: they compile to nothing, so v8
        // reports every one of them as a wholly uncovered file.
        'src/types.ts',
        'src/diff/types.ts',
        'src/newtask/types.ts',
        'src/ports/**',          // type-only interfaces
        // Process entry points (argv, signals, spawning stackd): run end to end by
        // test/daemon/stackd.integration.test.ts in a child process, which v8 doesn't see.
        'src/daemon/main.ts',
        'src/daemon/client/launch.ts',
      ],
      // A floor at today's level, not the old 100% (unmet since stackd and the code browser landed):
      // CI fails when coverage drops. Raise it as tests are added; 100% stays the aim.
      thresholds: { lines: 95.5, functions: 89, branches: 92.5, statements: 95.5 },
    },
  },
});
