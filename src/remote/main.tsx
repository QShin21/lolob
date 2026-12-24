import ReactDOM from 'react-dom/client';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-sans-condensed/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
import '@fontsource-variable/noto-serif-sc/wght.css';
import '../ui/index.css';
import './remote.css';
import { UiThemeProvider } from '../ui-theme';
import { RemoteApp } from './RemoteApp';
import { RemoteSession } from './session';

// The part after "#" never reaches a server log. It stays in the address so that a refresh works.
const session = new RemoteSession(decodeURIComponent(location.hash.slice(1)));
// Another link pasted into the same tab only changes the part after "#".
addEventListener('hashchange', () => location.reload());
ReactDOM.createRoot(document.getElementById('root')!).render(<UiThemeProvider><RemoteApp session={session}/></UiThemeProvider>);
