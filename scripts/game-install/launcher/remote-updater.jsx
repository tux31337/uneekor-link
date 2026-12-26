import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import HomePage from '@/app/(signed-in)/home/page';
import { AppHeader } from '@/components/layout/app-header';
import { QueryProvider } from '@/components/providers/query-provider';
import { DownloadEvents } from '@/features/software';
import { UneekorSoftwareRow } from '@/features/software/components/uneekor-software-row';
import { LAUNCHER_ENDPOINTS } from '@/api/launcher';
import { apiInstance } from '@/lib/http';
import { setLauncherLanguage } from '@/lib/locale/locale-store';
import { setLaunchMonitorScanData } from '@/queries/device';
import '@/app/globals.css';
import './wpf.css';

// No action/label overrides. The two original components observe the same
// native DownloadEvents store. Only the test harness switches visible panels.
function Launcher() {
    useEffect(() => {
        const web = window.chrome.webview;
        const observe = event => {
            const { message, data } = JSON.parse(event.data);
            if (message !== 'gameTrial' || !data) return;
            // Keep correlation metadata outside the React tree. It cannot set
            // progress or supply the install status rendered by the launcher.
            Object.assign(document.querySelector('.trial-home').dataset, {
                job: data.job_id, phase: data.phase, seq: data.seq,
                received: data.received, total: data.total, version: data.version ?? '',
            });
        };
        web.addEventListener('message', observe);
        web.postMessage({ action: 'gameTrialReady' });
        return () => web.removeEventListener('message', observe);
    }, []);
    return <div className="trial-home native-updater bg-home-gradient">
        <DownloadEvents />
        <AppHeader><span className="trial-tag">LINK · 로컬 업데이트 검증</span></AppHeader>
        <main inert>
            <div data-native-home><HomePage /></div>
            <div data-native-settings hidden className="mx-auto w-full max-w-4xl px-10">
                <UneekorSoftwareRow software="Gameday" />
            </div>
        </main>
    </div>;
}

if (location.href === 'https://app.local/launcher/' && window.chrome?.webview) {
    setLauncherLanguage('ko');
    setLaunchMonitorScanData({ launchMonitorInfo: { status: 'activated', serialNumber: 'fixture', model: 'EYEMINI' } });
    apiInstance.defaults.adapter = async config => {
        if (config.url !== LAUNCHER_ENDPOINTS.featureBadges) throw Error('External API disabled');
        return { config, status: 200, headers: {}, data: [] };
    };
    createRoot(document.getElementById('root')).render(
        <QueryProvider showDevtools={false}><Launcher /></QueryProvider>,
    );
}
