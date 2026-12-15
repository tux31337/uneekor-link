export const el = id => document.getElementById(id);

async function post(path, data = {}) {
    const response = await fetch('./' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data), signal: AbortSignal.timeout(12000),
    });
    const result = await response.json();
    if (!response.ok) {
        if (result.paused) throw new Error('PC에서 전송을 차단했습니다. 복구 후 다시 눌러 주세요.');
        if (result.offline) throw new Error('PC가 오프라인입니다.');
        throw new Error({
            400: '요청이 변경됐습니다. 최신 상태를 확인하세요.',
            403: 'PC에서 새 연결을 시작하세요.',
            409: '처리 중입니다. 잠시 후 다시 확인하세요.',
            410: 'PC 등록이 해제됐습니다.',
            429: '요청이 많습니다. 잠시 후 다시 확인하세요.',
        }[response.status] ?? '응답을 확인할 수 없습니다.');
    }
    return result;
}

// Poll only for display. A timeout or reconnect must never submit a command.
export function screen(render) {
    let version = 0;
    let timer;
    async function update(action = 'status', data) {
        clearTimeout(timer);
        const id = ++version;
        try {
            if (action !== 'status') {
                el('error').textContent = '';
                await post(action, data);
            }
            const result = await post('status');
            if (id !== version) return;
            el('problem').textContent = '';
            render(result);
        } catch (error) {
            if (id !== version) return;
            const message = error.name === 'Error' ? error.message : '연결을 확인하세요.';
            if (action === 'status') {
                render(null);
                el('problem').textContent = message;
            } else el('error').textContent = message;
        } finally {
            if (id === version && !document.hidden) timer = setTimeout(update, 1500);
        }
    }
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) clearTimeout(timer);
        else update();
    });
    return update;
}
