import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryProvider } from '@/components/providers/query-provider';
import { UneekorLogo } from '@/components/shared/icons';
import { HomeTile } from '@/features/home/components/home-tile';
import { HOME_TILES, getTileKey } from '@/features/home/lib/home-tiles';
import { DownloadEvents } from '@/features/software';
import { setLauncherLanguage } from '@/lib/locale/locale-store';
import { setLaunchMonitorScanData } from '@/queries/device';
import '@/app/globals.css';
import './style.css';
import { Preview } from './action.jsx';
import { connect } from './pc.js';
import { scenarios } from './state.mjs';

const tile = HOME_TILES.find(entry => getTileKey(entry) === 'Gameday');
const hints = {
    normal: '카드에서 업데이트를 시작하세요. 다운로드 중에 일시 정지하거나 취소할 수 있습니다.',
    interrupted: '40 B에서 다운로드가 멈춥니다. 이어받으면 남은 부분만 받습니다.',
    corrupt: '보조 파일을 손상시킵니다. 파일 확인 단계에서 설치를 중단합니다.',
    failed: '설치에 실패해도 기존 버전을 유지합니다. 다시 시도하면 정상 파일로 업데이트합니다.',
    delayed: '설치 결과가 늦게 도착합니다. 같은 작업의 결과를 다시 조회하세요.',
};

function hint({ stage, job }, scenario, clicked) {
    switch (stage) {
        case 'idle': return hints[scenario];
        case 'paused': return '이어받기를 누르면 저장된 위치에서 계속합니다.';
        case 'verifying': return '두 파일의 크기와 내용이 일치하는지 확인합니다. 아직 취소할 수 있습니다.';
        case 'permitted':
        case 'installing': return '설치가 승인되어 취소할 수 없습니다. 별도의 창을 열지 않고 진행합니다.';
        case 'checking': return '설치된 버전과 런처 등록 정보를 확인합니다.';
        case 'stopped':
            if (job.reason === 'canceled') return '업데이트를 취소했습니다. 기존 버전을 유지합니다.';
            if (job.reason === 'file_corrupt') return '파일이 손상되어 설치하지 않았습니다. 다시 시도하면 처음부터 받습니다.';
            return '설치 조건을 확인할 수 없어 업데이트를 중단했습니다.';
        case 'failed': return '설치에 실패했습니다. 기존 버전은 그대로입니다. 다시 시도하면 새 작업을 시작합니다.';
        case 'unknown': return '설치 결과를 받지 못했습니다. 같은 작업의 결과만 다시 조회할 수 있습니다.';
        case 'completed': return clicked ? '로컬 시험에서는 게임을 실행하지 않습니다.' : 'GameDay 1.1.0으로 업데이트했습니다. 카드에서 ‘지금 시작’을 확인하세요.';
        default: return scenario === 'normal' ? '모바일 화면에서도 같은 작업의 진행 상황을 확인할 수 있습니다.' : hints[scenario];
    }
}

function Card({ view }) {
    const { current, scenario, sending, select, sync } = view;
    const { stage, job, label, starts, installed } = current;
    const [clickedJob, setClickedJob] = useState(null);
    useEffect(() => {
        const intercept = () => setClickedJob(job?.job_id);
        window.addEventListener('preview-start', intercept);
        return () => window.removeEventListener('preview-start', intercept);
    }, [job?.job_id]);
    return <main>
        <Preview.Provider value={view}>
            <section aria-label="GameDay" inert={sending}>
                <HomeTile tile={tile} deviceReadiness="ready"
                    onResolveSetup={() => {}} />
            </section>
        </Preview.Provider>
        <aside>
            <h1>GameDay 업데이트</h1>
            <p>모의 버전 1.0.0 → 1.1.0<br />실제 게임은 설치하거나 실행하지 않습니다.</p>
            <label htmlFor="scenario">시험 상황</label>
            <select id="scenario" value={scenario} disabled={sending || stage !== 'idle'}
                onChange={event => select(event.target.value)}>
                {Object.entries(scenarios).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select>
            <p id="hint">{hint(current, scenario, clickedJob === job?.job_id)}</p>
            <dl>
                <div><dt>진행 상태</dt><dd role="status" id="status">{label}</dd></div>
                <div><dt>마지막 확인 버전</dt><dd id="version">{installed}</dd></div>
                <div><dt>수신량</dt><dd id="bytes">{job?.received ?? 0} / {job?.total ?? 76} B</dd></div>
                <div><dt>모의 설치 시작</dt><dd id="starts">{starts}회</dd></div>
                <div><dt>작업 ID</dt><dd id="job" title={job?.job_id}>{job?.job_id.slice(0, 8) ?? '—'}</dd></div>
            </dl>
            <button className="trial-button" disabled={sending || !['stopped', 'failed', 'completed'].includes(stage)}
                onClick={() => sync('reset')}>초기화</button>
        </aside>
    </main>;
}

function App({ view }) {
    // The launcher's listener must already be mounted when a restored job is reported.
    useEffect(() => { view.sync(); }, [view.sync]);
    return <>
        <DownloadEvents />
        <header>
            <UneekorLogo width="132" />
            <span>런처 로컬 시험</span>
            <a href="/" target="_blank" rel="noopener">모바일 화면 열기 ↗</a>
        </header>
        {view.offline ? <main role="alert">
            모의 PC 상태를 확인할 수 없습니다.
            <button className="trial-button" onClick={() => view.sync()}>다시 연결</button>
        </main> : view.current && <Card view={view} />}
    </>;
}

setLauncherLanguage('ko');
setLaunchMonitorScanData({ launchMonitorInfo: { status: 'activated', serialNumber: 'fixture', model: 'EYEMINI' } });
const root = createRoot(document.getElementById('root'));
connect(view => root.render(view.blocked ? <main>이 PC의 일반 브라우저에서 로컬 시험 주소를 열어 주세요.</main>
    : <QueryProvider showDevtools={false}><App view={view} /></QueryProvider>));
