'use strict';

const byId = id => document.getElementById(id);
const scenario = byId('scenario');
const primary = byId('primary');
const cancel = byId('cancel');
const reset = byId('reset');
const connection = byId('connection');
const hints = {
    normal: '다운로드 중에 일시 정지하거나 앱 연결을 끊어 보세요.',
    interrupted: '40 B에서 멈춥니다. 이어받기를 눌러 계속하세요.',
    corrupt: '두 번째 파일이 손상됩니다. 설치 횟수를 확인하세요.',
    failed: '첫 설치에 실패합니다. 다시 시도하면 정상 진행됩니다.',
    delayed: '응답이 늦어집니다. 같은 작업의 결과를 다시 조회하세요.',
};
let current;
let disconnected = false;
let sending = false;
let revision = 0;
let timer;

function message(stage, job) {
    switch (stage) {
        case 'idle':
            return ['업데이트 가능', '두 파일을 받은 뒤 자동으로 설치합니다. 앱을 닫아도 PC에서 계속 진행됩니다.', '업데이트', 'start'];
        case 'downloading':
            return ['다운로드 중', job.received + ' / ' + job.total + ' B', '일시 정지', 'pause'];
        case 'paused':
            return ['일시 정지됨', job.received + ' B까지 받았습니다.', '이어받기', 'resume'];
        case 'interrupted':
            return ['다운로드 중단', job.received + ' B까지 저장했습니다.', '이어받기', 'resume', 'warning'];
        case 'verifying':
            return ['파일 확인 중', '두 파일이 올바른지 확인하고 있습니다.'];
        case 'permitted':
            return ['설치 준비 중', '설치가 승인되었습니다. 이제 취소할 수 없습니다.'];
        case 'installing':
            return ['설치 중', '연습실 PC에 새 버전을 적용하고 있습니다.'];
        case 'checking':
            return ['설치 결과 확인 중', '설치된 버전과 런처 등록 정보를 확인합니다.'];
        case 'completed':
            return ['업데이트 완료', 'GameDay ' + job.version + ' 버전이 설치되었습니다.', '처음으로', 'reset', 'success'];
        case 'failed':
            return ['설치 실패', '설치 중 오류가 발생했습니다. 기존 버전은 그대로입니다.', '다시 시도', 'retry', 'error'];
        case 'stopped':
            if (job.reason === 'canceled')
                return ['업데이트 취소됨', '설치를 시작하지 않았습니다.', '다시 시도', 'retry'];
            return ['설치 전 중단', job.reason === 'file_corrupt' ?
                '파일이 손상되어 설치하지 않았습니다. 다시 시도하면 처음부터 받습니다.' :
                '설치 조건을 확인할 수 없습니다.', '다시 시도', 'retry', 'error'];
        case 'unknown':
            return ['결과 미확인', 'PC 응답이 늦어지고 있습니다. 같은 작업의 결과를 다시 확인하세요.', '결과 다시 조회', 'lookup', 'warning'];
        case 'offline':
            return ['앱 연결 끊김', '마지막 확인 상태입니다. 다시 연결하면 PC의 최신 상태를 불러옵니다.', '다시 연결', 'connect', 'offline'];
        default:
            return ['PC 확인 필요', '연습실 PC에서 설치 상태를 확인하세요.', null, null, 'warning'];
    }
}

function render() {
    const job = current?.job;
    const stage = disconnected ? 'offline' : current.stage;
    const [title, info, label, action, tone] = message(stage, job);
    const receiving = ['downloading', 'paused', 'interrupted'].includes(stage);
    const waiting = ['verifying', 'permitted', 'installing', 'checking'].includes(stage);
    const progress = byId('progress');
    document.querySelector('.phone').dataset.tone = tone ?? '';
    if (byId('status').textContent !== title) byId('status').textContent = title;
    byId('info').textContent = info;
    byId('from').textContent = job?.version ? '이전 버전' : '현재 버전';
    byId('to').textContent = job?.version ? '현재 버전' : '최신 버전';
    progress.hidden = !receiving && !waiting;
    byId('percent').textContent = receiving ? Math.floor(100 * job.received / job.total) + '%' : '';
    if (receiving) {
        progress.max = job.total;
        progress.value = job.received;
    } else {
        progress.removeAttribute('value');
    }
    progress.setAttribute('aria-label', title);
    primary.hidden = !action;
    primary.textContent = label ?? '';
    primary.dataset.action = action ?? '';
    cancel.hidden = !receiving && stage !== 'verifying';
    if (job) scenario.value = current.scenario;
    byId('hint').textContent = hints[scenario.value];
    byId('job').textContent = job?.job_id.slice(0, 8) ?? '—';
    byId('job').title = job?.job_id ?? '';
    byId('bytes').textContent = (job?.received ?? 0) + ' / ' + (job?.total ?? 76) + ' B';
    byId('starts').textContent = (current?.starts ?? 0) + '회';
    connection.textContent = disconnected ? '앱 다시 연결' : '앱 연결 끊기';
    scenario.disabled = sending || stage !== 'idle';
    reset.disabled = sending || !['stopped', 'failed', 'completed'].includes(stage);
    primary.disabled = cancel.disabled = connection.disabled = sending;
}

// A reply from before disconnect or a phone action must not overwrite the new view.
async function sync(action) {
    if (sending || document.hidden && !action) return;
    clearTimeout(timer);
    const serial = ++revision;
    if (action === 'disconnect') {
        disconnected = true;
        render();
        return;
    }
    const post = action && action !== 'connect';
    if (action) {
        sending = true;
        render();
    }
    try {
        const response = await fetch('/state', {
            signal: AbortSignal.timeout(4000),
            ...(post && {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, token: current.token, job_id: current.job?.job_id, scenario: scenario.value }),
            }),
        });
        if (!response.ok) throw Error('unavailable');
        const data = await response.json();
        if (serial !== revision) return;
        current = data;
        disconnected = false;
        if (action === 'reset') scenario.value = 'normal';
    } catch {
        if (serial === revision) disconnected = true;
    } finally {
        if (serial === revision) {
            sending = false;
            render();
            if (!disconnected && !document.hidden) {
                const moving = ['downloading', 'verifying', 'permitted'].includes(current.job?.phase);
                timer = setTimeout(sync, moving ? 350 : 2000);
            }
        }
    }
}

primary.onclick = event => {
    if (event.detail < 2) sync(primary.dataset.action);
};
cancel.onclick = () => sync('cancel');
reset.onclick = () => sync('reset');
scenario.onchange = render;
connection.onclick = () => sync(disconnected ? 'connect' : 'disconnect');
document.addEventListener('visibilitychange', () => {
    clearTimeout(timer);
    if (!document.hidden && !disconnected) sync();
});
sync();
