import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import HomePage from '@/app/(signed-in)/home/page';
import { AppHeader } from '@/components/layout/app-header';
import { QueryProvider } from '@/components/providers/query-provider';
import { DownloadEvents } from '@/features/software';
import { LAUNCHER_ENDPOINTS } from '@/api/launcher';
import { apiInstance } from '@/lib/http';
import { setLauncherLanguage } from '@/lib/locale/locale-store';
import { RemoteJob, label } from './wpf-action.jsx';
import '@/app/globals.css';
import './wpf.css';

function Home() {
    const [{ job, signedTrial, installed }, setState] = useState({ installed: '1.0.0' });
    const [download, setDownload] = useState();
    useEffect(() => {
        const native = window.chrome.webview;
        const receive = event => {
            const { message, data, resumed, signedTrial, installed } = JSON.parse(event.data);
            if (message === 'gameTrial') setState({ job: data && { ...data, resumed }, signedTrial, installed });
            if (message === 'gameDayDownloadNotification') setDownload(data);
        };
        native.addEventListener('message', receive);
        native.postMessage({ action: 'gameTrialReady' });
        return () => native.removeEventListener('message', receive);
    }, []);
    const fixture = job?.release_id?.startsWith('fixture-gameday-');
    return <div className="trial-home bg-home-gradient" data-phase={job?.phase ?? 'idle'} data-version={job?.version}
        data-job={download?.jobId ?? job?.job_id} data-seq={download?.seq ?? job?.seq}
        data-link-phase={download?.phase} data-received={download?.received ?? job?.received} data-total={download?.total ?? job?.total}>
        <DownloadEvents />
        <AppHeader>
            <span className="trial-tag">LINK · {fixture ? '서명 패키지 시험' : download ? '다운로드 표시 검증' : signedTrial ? '설치 서비스 시험' : '개발용 모의 업데이트'}</span>
        </AppHeader>
        <main inert>
            <RemoteJob.Provider value={job}><HomePage /></RemoteJob.Provider>
        </main>
        {download ? <footer>
            <strong>GameDay</strong>
            <span>{download.phase} · {Math.floor(100 * download.received / download.total)}%</span>
            <span>{download.received} / {download.total} B</span>
            <span>검증용 프로필 · 실제 설치 및 실행 없음</span>
        </footer> : <footer>
            <strong>GameDay</strong>
            <span role="status">{label(job)}</span>
            {(!signedTrial || job) && <span>{job?.received ?? 0} / {job?.total ?? 76} B</span>}
            <span>버전 {installed}</span>
            <span>{signedTrial || fixture ? '임시 프로필 · 로컬 시험 파일만 사용' : '요청 도구에서 제어 · 실제 설치 및 실행 없음'}</span>
        </footer>}
    </div>;
}

if (location.href === 'https://app.local/launcher/' && window.chrome?.webview) {
    setLauncherLanguage('ko');
    apiInstance.defaults.adapter = async config => {
        if (config.url !== LAUNCHER_ENDPOINTS.featureBadges) throw Error('External API disabled');
        return { config, status: 200, headers: {}, data: [] };
    };
    createRoot(document.getElementById('root')).render(
        <QueryProvider showDevtools={false}><Home /></QueryProvider>,
    );
}
