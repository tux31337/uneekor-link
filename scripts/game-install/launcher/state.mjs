export const scenarios = {
    normal: '정상 업데이트',
    interrupted: '다운로드 중단',
    corrupt: '파일 손상',
    failed: '설치 실패',
    delayed: '결과 응답 지연',
};

// Each row pairs the UI label and launcher notification with the expected
// journal phase and start count. An unknown result must keep the card busy.
const phases = {
    idle: ['업데이트 가능', null, null, 0],
    downloading: ['다운로드 중', 'Downloading', 'downloading', 0],
    paused: ['일시 정지됨', 'Downloading', 'downloading', 0],
    interrupted: ['다운로드 중단', 'Downloading', 'downloading', 0],
    verifying: ['파일 확인 중', 'Initializing', 'verifying', 0],
    permitted: ['설치 준비 중', 'Initializing', 'permitted', 0],
    installing: ['설치 중', 'Installing', 'permitted', 1],
    checking: ['설치 결과 확인 중', 'Installing', 'permitted', 1],
    unknown: ['결과 미확인', 'Installing', 'unknown', 1],
    stopped: ['설치 전 중단', 'Failed', 'stopped', 0],
    failed: ['설치 실패', 'Failed', 'failed', 1],
    completed: ['업데이트 완료', 'Completed', 'completed', 1],
};

function validJob(job, phase) {
    if (!phase) return job === null;
    return typeof job?.job_id === 'string' && job.job_id.length > 0 && job.phase === phase &&
        job.release_id === 'mock-1.1.0' && job.total === 76 &&
        Number.isSafeInteger(job.received) && job.received >= 0 && job.received <= job.total &&
        (phase === 'downloading' || phase === 'stopped' || job.received === job.total) &&
        job.version === (phase === 'completed' ? '1.1.0' : null);
}

export function cardState(snapshot) {
    const { stage, token, scenario, job, starts } = snapshot;
    if (typeof stage !== 'string' || !Object.hasOwn(phases, stage) ||
        typeof scenario !== 'string' || !Object.hasOwn(scenarios, scenario) ||
        typeof token !== 'string' || !token) {
        throw Error('Invalid local GameDay snapshot');
    }
    const [label, status, phase, expectedStarts] = phases[stage];
    if (starts !== expectedStarts || !validJob(job, phase)) throw Error('Invalid local GameDay job');
    const complete = stage === 'completed';
    const canceled = stage === 'stopped' && job.reason === 'canceled';
    const installed = job?.version ?? '1.0.0';
    return {
        ...snapshot, installed,
        label: canceled ? '업데이트 취소됨' : label,
        progress: job && {
            name: 'Gameday', status: canceled ? 'Canceled' : status, text: '',
            percentage: Math.floor(100 * job.received / job.total),
            downloadedData: job.received + ' B', totalData: job.total + ' B',
        },
        settings: { softwareList: [{
            name: 'Gameday', isInstalled: true, updateStatus: complete ? 'none' : 'required',
            additionalSoftware: '', withView: null, display: null,
            version: {
                installed: { label: 'current', version: installed, stage: 'release', url: null },
                // getInstallStage needs a truthy marker. This is never fetched.
                release: { label: 'latest', version: '1.1.0', stage: 'release', url: 'mock:1.1.0' },
                beta: null,
            },
        }] },
    };
}
