import React from 'react';
import { createRoot } from 'react-dom/client';
import '../theme/vscode-theme.css';
import '../theme/darcula.css';
import './tray.css';
import { StackdProvider } from '../stackd/useStackd';
import { Popover } from './Popover';

document.documentElement.classList.add('fm-aside');

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <StackdProvider>
      <Popover />
    </StackdProvider>
  </React.StrictMode>,
);
