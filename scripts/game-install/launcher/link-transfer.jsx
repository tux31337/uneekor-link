import { createRoot } from 'react-dom/client';
import { BridgeAction, BridgeStatus } from '@/bridge';
import { QueryProvider } from '@/components/providers/query-provider';
import { HomeTile } from '@/features/home/components/home-tile';
import { HOME_TILES, getTileKey } from '@/features/home/lib/home-tiles';
import { DownloadEvents } from '@/features/software';
import { UneekorSoftwareRow } from '@/features/software/components/uneekor-software-row';
import { apiInstance } from '@/lib/http';
import { sessionStore } from '@/lib/auth/session-store';
import { setLauncherLanguage } from '@/lib/locale/locale-store';
import '@/app/globals.css';
import './style.css';

// The test owns the entire WebView stand-in. No real login, network, or install action.
if (location.origin !== 'https://launcher.test' || window.chrome?.webview) throw Error('Test host only');
const host = new EventTarget();
(window.chrome ??= {}).webview = host;
const tile = HOME_TILES.find(entry => getTileKey(entry) === 'RefinePlus');
let software = {
    name: 'RefinePlus', isInstalled: true, updateStatus: 'required',
    additionalSoftware: '', withView: null, display: null,
    version: {
        installed: { label: 'current', version: '2.4.2', stage: 'release', url: null },
        release: { label: 'latest', version: '2.4.3', stage: 'release', url: 'mock:2.4.3' },
        beta: null,
    },
};
const job = {
    jobId: 'ccdb80e2-dfb2-470c-9551-7af5fdf87032', releaseId: 'refine_plus-release-update-2.4.3',
    received: 9830400000, total: 16572093511, seq: 12,
};
function publish(phase) {
    job.phase = phase;
    job.seq++;
    if (phase === 'verifying' || phase === 'downloaded') job.received = job.total;
    if (phase === 'completed') {
        job.version = '2.4.3';
        software = { ...software, updateStatus: 'none', version: {
            ...software.version, installed: { ...software.version.installed, label: 'latest', version: job.version },
        } };
    }
    host.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
        status: 'notification', message: 'gameDayDownloadNotification', requestId: '', data: job,
    }) }));
}

host.postMessage = ({ action, requestId, param }) => {
    if (action === BridgeAction.LinkDownload) {
        if (param.operation === 'subscribe') {
            job.viewId = param.viewId;
            publish('downloading');
            return;
        }
        if (param.jobId !== job.jobId || param.viewId !== job.viewId || param.seq !== job.seq) throw Error('Wrong job');
        publish({ pause: 'paused', resume: 'downloading', cancel: 'stopped' }[param.operation]);
        return;
    }
    if (['cancelDownload','installSoftware','updateSoftware'].includes(action)) throw Error('Manual command');
    const data = {
        [BridgeAction.GetHomeAdvancedSettings]: { settings: [] },
        [BridgeAction.CommonSettings]: { software: [] },
        [BridgeAction.GetSoftwareSettings]: { settings: { softwareList: [software] } },
        [BridgeAction.RefreshLaunchMonitor]: { launchMonitorInfo: [] },
    }[action];
    queueMicrotask(() => host.dispatchEvent(new MessageEvent('message', {
        data: { requestId, status: data ? BridgeStatus.OK : BridgeStatus.Error, message: action, data: data ?? null },
    })));
};
apiInstance.defaults.adapter = async config => ({ config, status: 200, headers: {}, data: [] });
setLauncherLanguage('ko');
sessionStore.setState({ status: 'signedIn', ownerUid: 'test-owner' });
createRoot(document.getElementById('root')).render(
    <QueryProvider showDevtools={false}>
        <DownloadEvents />
        <main className="bg-home-gradient" style={{ minHeight: '100vh', gap: 40 }}>
            <section id="tile"><HomeTile tile={tile} deviceReadiness="unknown" onResolveSetup={() => {}} /></section>
            <div id="settings" style={{ width: 730 }}><UneekorSoftwareRow software="RefinePlus" /></div>
        </main>
        <div hidden>
            <button id="interrupt" onClick={() => publish('interrupted')}>interrupt</button>
            <button id="verify" onClick={() => publish('verifying')}>verify</button>
            <button id="finish" onClick={() => publish('downloaded')}>finish</button>
            {['installing', 'checking', 'completed'].map(phase =>
                <button key={phase} id={phase} onClick={() => publish(phase)}>{phase}</button>)}
        </div>
    </QueryProvider>,
);
