import { createRoot } from 'react-dom/client';
import { usePathname } from 'next/navigation';
import { BridgeAction, BridgeStatus } from '@/bridge';
import { QueryProvider } from '@/components/providers/query-provider';
import { HomeTile } from '@/features/home/components/home-tile';
import { HOME_TILES, getTileKey } from '@/features/home/lib/home-tiles';
import { DownloadEvents } from '@/features/software';
import { UneekorSoftwareRow } from '@/features/software/components/uneekor-software-row';
import { LinkQueueControls, SoftwareProgressControl } from '@/features/software/components/software-task-control';
import { SoftwareDetails } from '@/features/software/components/software-details';
import { useDownloadProgressStore } from '@/features/software/store/download-progress-store';
import { setLaunchMonitorScanData, markLaunchMonitorDisconnected } from '@/queries/device';
import { apiInstance } from '@/lib/http';
import { sessionStore } from '@/lib/auth/session-store';
import { setLauncherLanguage } from '@/lib/locale/locale-store';
import '@/app/globals.css';
import './style.css';

// The test owns the entire WebView stand-in. No real login, network, or install action.
if (location.origin !== 'https://launcher.test' || window.chrome?.webview) throw Error('Test host only');
const host = new EventTarget();
(window.chrome ??= {}).webview = host;
const query = new URLSearchParams(location.search);
const game = query.has('gameday');
const aimy = query.has('aimy');
const manual = query.has('manual');
const sync = query.has('sync');
const trial = sync && query.has('trial');
const standalone = query.has('refine') && !trial;
// The unified release installs RefinePlus even when the lower grant owns the job.
// A separate pre-2.4 Refine entry remains intact while the unified card refreshes.
const setup = trial ? query.get('trial') !== 'old' : game || query.has('view') || (aimy && query.has('setup'));
const online = manual || sync;
const connected = { status: 'activated', serialNumber: 'fixture', model: 'EYEMINI' };
const product = game ? 'Gameday' : aimy ? 'Aimy' : query.has('view') ? 'View' : standalone ? 'Refine' : 'RefinePlus';
const [previous, target] = {
    Gameday: ['2026.11.9', trial ? '2026.11.10' : '2026.11.9'],
    Aimy: trial ? ['1.0.0', '1.0.1'] : ['0.1.21', '0.1.22'],
    View: ['2026.7.29', '2026.7.30'],
    Refine: ['2.3.8', '2.3.9'],
    RefinePlus: ['2.4.2', '2.4.3'],
}[product];
const tile = HOME_TILES.find(entry => getTileKey(entry) === (standalone ? 'RefinePlus' : product));
const legacy = trial && query.get('trial') === 'standalone' ? [{
    name: 'Refine', isInstalled: true, updateStatus: 'required', additionalSoftware: '', withView: null, display: null,
    version: { installed: { label: 'current', version: '2.3.9', stage: 'release', url: null }, release: null, beta: null },
}] : [];
let software = {
    name: product, isInstalled: !setup, updateStatus: setup ? 'none' : 'required',
    additionalSoftware: '', withView: null, display: game ? { hasDualMonitor: sync } : null,
    version: {
        installed: setup ? null : { label: 'current', version: previous,
            stage: 'release', url: manual ? 'mock:current' : null },
        release: { label: 'latest', version: target, stage: 'release', url: 'mock:' + target },
        beta: null,
    },
};
const job = {
    jobId: 'ccdb80e2-dfb2-470c-9551-7af5fdf87032',
    releaseId: setup ? product.toLowerCase() + '-release-setup-' + target :
        (standalone ? 'refine' : 'refine_plus') + '-release-update-' + target,
    received: game ? 3840944707 : setup ? 690356712 : 9830400000,
    total: game ? 7681889413 : setup ? 1380713424 : 16572093511, seq: 12,
    phase: sync || setup || manual || standalone ? null : 'downloading',
    ...(trial && { simulated: true }),
};
function publish(phase, notify = true) {
    job.phase = phase;
    if (!sync) job.seq++;
    if (!sync && ['verifying', 'downloaded', 'installing', 'checking'].includes(phase)) job.received = job.total;
    if (phase === 'completed') {
        if (!sync) job.version = target;
        if (job.version !== target) throw Error('Unexpected installed version');
        software = { ...software, isInstalled: true, updateStatus: 'none', version: {
            ...software.version, installed: { ...software.version.release, url: null },
        } };
    }
    if (!notify) return;
    host.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
        status: 'notification', message: 'gameDayDownloadNotification', requestId: '', data: job,
    }) }));
}

// Use exactly the loopback Agent's counters. A PC click is only a request until
// the fixture delivers another snapshot, just like a WebView2 notification.
if (sync) window.transfer = {
    requests: [],
    current: () => useDownloadProgressStore.getState().link,
    receive({ job_id, release_id, seq, phase, received, total, version, reason, job_action }, notify) {
        Object.assign(job, { jobId: job_id, releaseId: release_id, seq, received, total, version, reason, jobAction: job_action });
        publish(phase, notify);
    },
};

const multiple = query.has('queue');
const queue = [
    { ...job, jobAction: 'update' },
    { ...job, jobId: crypto.randomUUID(), releaseId: 'view-release-setup-2026.7.30', total: 1380713424, received: 1380713424, phase: 'install_wait', jobAction: 'setup' },
    { ...job, jobId: crypto.randomUUID(), releaseId: 'aimy-release-setup-0.1.22', total: 3529745647, received: 0, phase: 'queued', jobAction: 'start' },
];
let subscriptions = 0;
host.postMessage = ({ action, requestId, param }) => {
    if (action === BridgeAction.LinkDownload) {
        if (param.operation === 'subscribe') {
            if (!param.snapshot || param.ownerUid !== 'test-owner') throw Error('Missing subscription');
            if (job.viewId && param.viewId !== job.viewId) throw Error('Unexpected subscription change');
            document.body.dataset.subscriptions = String(++subscriptions);
            if (setup && !sync && subscriptions === 1) return; // Simulate a WebView starting before login.
            job.viewId = param.viewId;
            if (multiple) for (const row of queue) row.viewId = job.viewId;
            host.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
                requestId, status: BridgeStatus.OK, message: action,
                data: { viewId: param.viewId, job: job.phase ? job : null, ...(multiple && { queue, filePicker: true }) },
            }) }));
            return;
        }
        if (multiple && ['listFiles', 'stageFile'].includes(param.operation)) {
            const releaseId = 'gameday-release-setup-2026.11.9';
            if (param.viewId !== job.viewId || param.ownerUid !== 'test-owner' || !param.snapshot ||
                (param.operation === 'stageFile' && param.releaseId !== releaseId))
                throw Error('Wrong local file selection');
            document.body.dataset.fileAction = param.operation;
            host.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
                requestId, status: BridgeStatus.OK, message: action,
                data: { viewId: param.viewId, offers: [releaseId], error: null },
            }) }));
            return;
        }
        if (multiple) {
            const current = queue.find(row => row.jobId === param.jobId && row.seq === param.seq && row.viewId === param.viewId);
            if (!current) throw Error('Wrong queue entry');
            current.phase = { pause: 'paused', resume: 'downloading', cancel: 'stopped' }[param.operation];
            current.seq++;
            host.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
                status: 'notification', message: 'gameDayDownloadNotification', requestId: '', data: { viewId: job.viewId, queue },
            }) }));
            return;
        }
        if (param.jobId !== job.jobId || param.viewId !== job.viewId || param.seq !== job.seq) throw Error('Wrong job');
        if (sync) return window.transfer.requests.push(param);
        if (setup) throw Error('Unexpected control while navigating');
        publish({ pause: 'paused', resume: 'downloading', cancel: 'stopped' }[param.operation]);
        return;
    }
    if (['cancelDownload','installSoftware','updateSoftware','startSoftware'].includes(action)) {
        document.body.dataset.mutation = action;
        throw Error('Unexpected command');
    }
    const data = {
        [BridgeAction.GetHomeAdvancedSettings]: { settings: [] },
        [BridgeAction.CommonSettings]: { software: [] },
        [BridgeAction.GetSoftwareSettings]: { settings: { softwareList: [software, ...legacy] } },
        [BridgeAction.RefreshLaunchMonitor]: { launchMonitorInfo: online ? [connected] : [] },
    }[action];
    queueMicrotask(() => host.dispatchEvent(new MessageEvent('message', {
        data: { requestId, status: data ? BridgeStatus.OK : BridgeStatus.Error, message: action, data: data ?? null },
    })));
};
apiInstance.defaults.adapter = async config => ({ config, status: 200, headers: {}, data: [] });
setLauncherLanguage('ko');
sessionStore.setState({ status: 'signedIn', ownerUid: 'test-owner' });
if (online) setLaunchMonitorScanData({ launchMonitorInfo: connected });
function Screens() {
    const path = usePathname();
    if (multiple) return <main className="bg-home-gradient" style={{ minHeight: '100vh', flexDirection: 'column' }}>
        <section style={{ width: 960 }}><LinkQueueControls />
        {['RefinePlus','View','Aimy'].map(name => <div id={name} key={name} className="mb-4 flex items-center justify-between rounded-xl bg-white/5 p-6 text-xl text-white">
            {name}<SoftwareProgressControl software={name} action={{type:'downloading'}} />
        </div>)}</section>
    </main>;
    return <main className="bg-home-gradient" style={{ minHeight: '100vh', gap: 40 }}>
        {(!(setup || sync) || path === '/home') &&
            <section id="tile"><HomeTile tile={tile} deviceReadiness={online ? 'ready' : 'notFound'} onResolveSetup={() => {}} /></section>}
        {(!(setup || sync) || path === '/settings/software') &&
            <div id="settings" style={{ width: 730 }}><UneekorSoftwareRow software={product} /></div>}
        {setup && path === '/settings' && <h1>Settings</h1>}
        {manual && <div id="details" style={{ width: 730 }}><SoftwareDetails /></div>}
    </main>;
}
createRoot(document.getElementById('root')).render(
    <QueryProvider showDevtools={false}>
        <DownloadEvents />
        <Screens />
        <div hidden>
            <button id="start" onClick={() => publish('downloading')}>start</button>
            <button id="disconnect" onClick={() => markLaunchMonitorDisconnected()}>disconnect</button>
            <button id="connect" onClick={() => setLaunchMonitorScanData({ launchMonitorInfo: connected })}>connect</button>
            <button id="miss-install" onClick={() => publish('installing', false)}>install</button>
            <button id="miss-completion" onClick={() => publish('completed', false)}>complete</button>
            <button id="interrupt" onClick={() => publish('interrupted')}>interrupt</button>
            <button id="verify" onClick={() => publish('verifying')}>verify</button>
            <button id="finish" onClick={() => publish('downloaded')}>finish</button>
            {['installing', 'checking', 'completed'].map(phase =>
                <button key={phase} id={phase} onClick={() => publish(phase)}>{phase}</button>)}
        </div>
    </QueryProvider>,
);
