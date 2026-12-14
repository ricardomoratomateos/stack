import '@codicons/codicon.css';
import { WEBVIEW_CSS } from '@core/webview/css';

// The same stylesheet index.tsx of the extension's webview injects.
const style = document.createElement('style');
style.id = 'stack-webview-css';
style.textContent = WEBVIEW_CSS;
document.head.appendChild(style);
// The app's skin (theme/darcula.css) is dark; with the light one (theme/niebla.css) these two say 'vscode-light', so the shared styles pick their light variants.
document.body.classList.add('vscode-dark');
document.body.dataset.vscodeThemeKind = 'vscode-dark';
