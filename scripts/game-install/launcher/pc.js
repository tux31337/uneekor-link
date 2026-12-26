import { BridgeAction, BridgeModule, BridgeStatus } from '@/bridge';
import { LAUNCHER_ENDPOINTS } from '@/api/launcher';
import { apiInstance } from '@/lib/http';
import { invalidateSoftwareSettings } from '@/queries/software';
import { useDownloadProgressStore } from '@/features/software/store/download-progress-store';
import { cardState } from './state.mjs';

// A private WebView stand-in for this document only. No native or HTTP fallback.
const device = new EventTarget();
function reply(requestId, status, message, data) {
    device.dispatchEvent(new MessageEvent('message', {
        data: { requestId, status, message, data, timestamp: new Date().toISOString() },
    }));
}

export function connect(render) {
    if (location.hostname !== '127.0.0.1' || window.chrome?.webview) {
        render({ blocked: true });
        return;
    }
    let current;
    let scenario = 'normal';
    let timer;
    let sending = false;
    let reading;
    let offline = false;
    const update = () => render({ current, scenario, sending, offline, sync, select });
    function select(value) {
        scenario = value;
        update();
    }

    async function sync(action) {
        if (sending || (action && (offline || !current))) return;
        clearTimeout(timer);
        reading?.abort();
        const controller = new AbortController();
        reading = controller;
        let changed = true;
        if (action) {
            sending = true;
            update();
        }
        try {
            const response = await fetch('/state', {
                redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
                ...(action && {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action, token: current.token, job_id: current.job?.job_id, scenario }),
                }),
            });
            if (!response.ok) throw Error('Local state unavailable');
            const next = cardState(await response.json());
            if (controller.signal.aborted) return;
            changed = offline || !!action || current?.token !== next.token || current?.job?.seq !== next.job?.seq;
            if (!changed) return;
            offline = false;
            current = next;
            scenario = next.scenario;
            if (next.progress) {
                reply('', BridgeStatus.Notification, BridgeAction.DownloadNotification, next.progress);
            } else {
                // A phone can cancel and reset between polls while the card is hidden.
                useDownloadProgressStore.getState().clear('Gameday');
                await invalidateSoftwareSettings();
            }
        } catch {
            if (!controller.signal.aborted) offline = true;
        } finally {
            if (!controller.signal.aborted) {
                sending = false;
                if (changed) update();
                if (!offline && !document.hidden) timer = setTimeout(sync, 350);
            }
        }
    }

    async function request({ module, action, param }) {
        if (action === BridgeAction.GetHomeAdvancedSettings) return { settings: [] };
        if (action === BridgeAction.CommonSettings) return { software: [] };
        if (action === BridgeAction.RefreshLaunchMonitor)
            return { launchMonitorInfo: [{ status: 'activated', serialNumber: 'fixture', model: 'EYEMINI' }] };
        if (module === BridgeModule.Software && current && !offline) {
            if (action === BridgeAction.GetSoftwareSettings) return { settings: current.settings };
            if (param?.name === 'Gameday' && param.stage === 'release') {
                if (action === BridgeAction.UpdateSoftware) {
                    if (current.stage === 'idle') return sync('start');
                    if (['stopped', 'failed'].includes(current.stage)) return sync('retry');
                }
                if (action === BridgeAction.CancelDownload) return sync('cancel');
            }
        }
        throw Error('Unsupported preview request');
    }

    device.postMessage = input => request(input).then(
        data => reply(input.requestId, BridgeStatus.OK, input.action, data),
        () => reply(input.requestId, BridgeStatus.Error, input.action, null),
    );
    (window.chrome ??= {}).webview = device;
    apiInstance.defaults.adapter = async config => {
        if (config.url !== LAUNCHER_ENDPOINTS.featureBadges) throw Error('No API in preview');
        return { config, status: 200, headers: {}, data: [] };
    };
    document.addEventListener('visibilitychange', () => {
        clearTimeout(timer);
        if (!document.hidden) sync();
    });
    update();
}
