import React from 'react';
import ReactDOM from 'react-dom/client';
import './fonts.css';
// The console foundation loads before any component stylesheet, so a page can override a shared
// class with a single class. The frozen broadcast defaults keep their historical place after them.
import './ui/index.css';
import App from './App';
import './broadcast-base.css';
import { UiThemeProvider } from './ui-theme';

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><UiThemeProvider><App/></UiThemeProvider></React.StrictMode>);
