import React from 'react';
import { createRoot } from 'react-dom/client';
import './theme/vscode-theme.css';
import './styles.css';
// The skin: './theme/darcula.css' (dark) or './theme/niebla.css' (light). With the light one, webviewStyles.ts must say 'vscode-light'.
import './theme/darcula.css';
import './sidebar/webviewStyles';
import { App } from './App';
import { DevSidebar } from './sidebar/DevSidebar';
import { StackdProvider } from './stackd/useStackd';
import { BootGate, DevBoot } from './boot/BootGate';
import { graphOf } from './boot/bootModel';
import { sampleState } from './sidebar/fixtures';
import { TerminalsProvider } from './terminals';
import { installLogging } from './log';

installLogging();
// The palette class the chrome and the skin (theme/niebla.css) hang from: set before the first paint, on every page (the dev ones too).
document.documentElement.classList.add('fm-aside');

// `/?dev=sidebar`: the sidebar alone on a fixed sample state (see sidebar/DevSidebar.tsx).
const devMode = new URLSearchParams(location.search).get('dev');
const dev = devMode === 'sidebar';
// `/?dev=code`: the code-browser spike (docs/spikes/code-browser.md). Loaded on demand: Monaco stays out of the app's bundle.
const DevCode = React.lazy(() => import('./code/DevCode'));

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {devMode === 'code' ? (
      <React.Suspense fallback={null}><DevCode /></React.Suspense>
    ) : devMode === 'boot' ? (
      <DevBoot graph={graphOf({ seq: 0, tmux: {}, repos: [{ repoRoot: '/r/big-app', state: sampleState() }] })} />
    ) : dev ? (
      <DevSidebar />
    ) : (
      <StackdProvider>
        <TerminalsProvider>
          <App />
        </TerminalsProvider>
        <BootGate />
      </StackdProvider>
    )}
  </React.StrictMode>,
);
