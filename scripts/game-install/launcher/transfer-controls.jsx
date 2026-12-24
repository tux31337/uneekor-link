import { createRoot } from 'react-dom/client';
import { QueryProvider } from '@/components/providers/query-provider';
import { HomeTile } from '@/features/home/components/home-tile';
import { HOME_TILES, getTileKey } from '@/features/home/lib/home-tiles';
import { DownloadEvents } from '@/features/software';
import { UneekorSoftwareRow } from '@/features/software/components/uneekor-software-row';
import { useDownloadProgressStore } from '@/features/software/store/download-progress-store';
import { sessionStore } from '@/lib/auth/session-store';
import { apiInstance } from '@/lib/http';
import { setLauncherLanguage } from '@/lib/locale/locale-store';
import '@/app/globals.css';
import './style.css';

// Only the isolated WebView supplies the account and release. The production
// subscription, progress store and buttons must use the real WebView2 bridge.
if (location.href !== 'https://app.local/launcher/' || !window.chrome?.webview) throw Error('Expected VerifyWpf');
const tile = HOME_TILES.find(entry => getTileKey(entry) === 'Gameday');
function Transfer() {
    const task = useDownloadProgressStore(state => state.link);
    return <main className="trial-home bg-home-gradient" style={{ minHeight: '100vh', gap: 40 }}
        data-job={task?.jobId} data-seq={task?.seq} data-link-phase={task?.phase}
        data-received={task?.received} data-total={task?.total} data-view={task?.viewId}>
        <DownloadEvents />
        <section data-native-home><HomeTile tile={tile} deviceReadiness="unknown" onResolveSetup={() => {}} /></section>
        <div data-native-settings style={{ width: 730 }}><UneekorSoftwareRow software="Gameday" /></div>
    </main>;
}

apiInstance.defaults.adapter = async config => ({ config, status: 200, headers: {}, data: [] });
setLauncherLanguage('ko');
sessionStore.setState({ status: 'signedIn', ownerUid: 'one' });
window.chrome.webview.postMessage({ action: 'gameTrialReady' });
createRoot(document.getElementById('root')).render(
    <QueryProvider showDevtools={false}><Transfer /></QueryProvider>,
);
