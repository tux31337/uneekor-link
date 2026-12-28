// The real chat screen and HTTP client run against a temporary Link server.
// Only the Link identity is real to this local server. No PC is registered.
import assert from 'node:assert/strict';
import test from 'node:test';
import { appClient, clubs, databases, load, mobile, parser, shotChat } from './assistant-app.mjs';
import { localAssistant } from './assistant-local.mjs';
import { mockReports, result, seedReport } from './assistant-report.mjs';
import { cleanup, stop, waitFor } from './processes.mjs';

test.after(cleanup);

const { hookRuntime } = mobile('./scripts/tests/lib/hook-runtime.cjs');
const software = load('src/features/agent/model/software-chat.ts', {});
const pc = load('src/features/agent/model/pc-manage.ts', {});
const errors = load('src/data/client/link-error.ts', {});
const install = load('src/features/agent/model/software-install.ts', { '@/data/client/link-error': errors });
const view = load('src/features/agent/model/pc-view.ts', {});
const words = load('src/features/agent/model/command-message.ts', {});

function elements(node) {
    if (Array.isArray(node)) return node.flatMap(elements);
    return node?.props ? [node, ...elements(node.props.children)] : [];
}

// Keep React's callback identity so the polling hook only starts on a real input change.
function cardRuntime(t) {
    const runtime = hookRuntime();
    t.after(runtime.unmount);
    runtime.react.useCallback = (fn, deps) => {
        const slot = runtime.react.useRef(null);
        if (!slot.current || deps.some((value, i) => value !== slot.current.deps[i])) slot.current = { fn, deps };
        return slot.current.fn;
    };
    const common = {
        react: runtime.react,
        'react/jsx-runtime': mobile('react/jsx-runtime'),
        'react-native': { View: 'view' },
        'react-i18next': { useTranslation: () => ({ t: key => key }) },
        '@/ui/app-button': 'button', '@/ui/app-text': 'text', '@/ui/card': 'card',
        '../../model/command-message': words, './bubble': 'bubble', './said-reply': 'said',
    };
    const render = (component, props) => (name) => {
        let root;
        runtime.render(() => { root = component(props); });
        return elements(root).find(item => item.type === name || item.props.label === name)?.props;
    };
    return { common, render };
}

function installCard(t, props, catalog, { retry = false, fresh = catalog } = {}) {
    const { common, render } = cardRuntime(t);
    const posts = [], jobs = new Map();
    let reads = 0;
    const actions = {
        readLinkInstalls: async () => ++reads === 1 ? catalog : fresh,
        requestLinkInstall: async (device, body, revision) => {
            assert.equal(device, 'pc');
            assert.equal(revision, 'first');
            const item = body.items?.[0] ?? body;
            posts.push(JSON.parse(JSON.stringify(item)));
            jobs.set(item.request_key, { job_id: 'accepted', release_id: item.release_id,
                phase: item.action === 'start' ? 'downloaded' : 'completed' });
            if (retry && posts.length === 1) throw new errors.LinkError('offline');
            return body.items ? { queue: [...jobs.values()] } : { job: jobs.get(item.request_key) };
        },
    };
    const hooks = load('src/features/agent/use-pc-installs.ts', {
        react: common.react, 'expo-crypto': { randomUUID: () => crypto.randomUUID() },
        '@/data/account-scope': { getAccountScope: () => 'local-A', subscribeAccountScope: () => () => {} },
        '@/utils/auth-utils': { getAuthGeneration: () => 1 },
        '@/data/client/link-error': errors, '@/data/link/link-actions': actions, './model/software-install': install,
    });
    const { default: InstallTurn } = load('src/features/agent/components/chat/install-turn.tsx', {
        ...common, '../../model/software-install': install, '../../use-pc-installs': hooks,
        '../install-sheet': 'sheet', '../install-issue': 'issue',
    });
    const find = render(InstallTurn, props);
    const open = async () => {
        const review = await waitFor(() => find('agent.command.review'), 'review');
        review.onPress();
        const sheet = find('sheet');
        assert.equal(sheet.pcName, 'PC');
        assert.equal((sheet.row ?? sheet).version, '1.0');
        if (!sheet.row) assert.equal(sheet.allowDownloadOnly, false);
        assert.equal(posts.length, 0);
        return sheet;
    };
    return { find, open, posts, jobs };
}

function gameCard(t, props) {
    const { common, render } = cardRuntime(t);
    const commands = [];
    const stop = props.action.endsWith('.stop');
    const status = {
        gate: 'available', clear() {},
        refresh() {
            commands.push('software.status');
            status.products = [{ product: 'gameday', license: 'valid', state: stop ? 'running' : 'ready', reason: null }];
            status.report = { revision: 'r1', expires_at_ms: Date.now() + 30000, occupancy: { state: 'busy', product: 'gameday', stoppable: true } };
        },
    };
    const { default: CommandTurn } = load('src/features/agent/components/chat/command-turn.tsx', {
        ...common, '../../model/pc-manage': pc, '../../model/pc-view': view, '../command-note': 'note',
        '../../use-pc-software': { usePcSoftware: () => status },
        '../../use-link-command': { useLinkCommand: () => ({ busy: false, send: (action, args) => {
            assert.equal(args.revision, 'r1');
            commands.push(action);
        } }) },
    });
    const find = render(CommandTurn, props);
    const check = find('pc.software-check');
    assert.deepEqual(commands, []);
    check.onPress();
    check.onPress();
    const approve = find(stop ? 'pc.software-stop' : 'pc.software-start');
    assert.deepEqual(commands, ['software.status']);
    approve.onPress();
    approve.onPress();
    assert.deepEqual(commands, ['software.status', props.action]);
}

function chat(t, client, restored = [], data) {
    const runtime = hookRuntime();
    t.after(runtime.unmount);
    const account = data?.scope ?? load('src/data/account-scope.ts', {});
    account.setAccountScopeRaw('local-A');
    const device = { id: 'pc', name: 'PC', online: true, role: 'owner', permission_revision: 'first',
        launcher: { state: 'normal', control: { software_revision: 'r1' } }, game_control: { state: 'approved' },
        game_download: true, install_allowed: true, supported_actions: ['software.status', 'view.start', 'gameday.start', 'gameday.stop'] };
    const history = [];
    const auth = client.utils ?? { getAuthGeneration: () => 1 };
    const link = load('src/data/link/link-actions.ts', {
        'expo-crypto': {}, 'expo-device': {}, '@/utils/auth-utils': auth,
        '@/utils/async-storage': {}, '@/utils/query-client': {}, '../client/api-endpoints': {},
        '../client/http-client': {}, '../client/link': client, '../client/link-endpoints': {},
        './controller-token': {}, './link-command-sender': { createCommandSender() {} },
        './link-registration': { createRegistration() {} },
    });
    const components = [
        '@/ui/app-button', '@/ui/app-text', '@/ui/dialog', '@/ui/icon', '@/ui/icon-button',
        '@/ui/layout/screen', '@/ui/layout/top-bar', '@/ui/section-header', '@/features/stats/components/practice-average',
        './components/ask-bar', './components/chat/command-turn', './components/chat/job-reply', './components/chat/occupancy-reply',
        './components/chat/average-reply', './components/chat/clarify-reply', './components/chat/install-turn',
        './components/chat/past-reply', './components/chat/report-turn', './components/chat/said-reply',
        './components/chat/shot-reply',
        './components/pc-picker-sheet', './components/suggestion-row',
    ];
    const { default: Screen } = load('src/features/agent/agent-chat-screen.tsx', {
        ...Object.fromEntries(components.map((name) => [name, name])),
        react: runtime.react,
        'expo-crypto': { randomUUID: () => crypto.randomUUID() },
        'react/jsx-runtime': mobile('react/jsx-runtime'),
        'react-native': { Keyboard: { dismiss() {}, addListener: () => ({ remove() {} }) }, View: 'view', Pressable: 'pressable' },
        'expo-router': { useLocalSearchParams: () => restored.length ? { chat: 'past' } : {}, useFocusEffect: (fn) => runtime.react.useEffect(fn, []) },
        'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
        'react-native-keyboard-controller': {},
        'react-native-reanimated': { ScrollView: 'scroll', useAnimatedRef: () => ({}) },
        '@/data/account-scope': account,
        '@/data/local-db': data?.local ?? {},
        '@/data/user': { useUser: () => ({ data: { settings: { distance: 'meter', speed: 'm/s' } } }) },
        '@/hooks/auth-context': { useAuth: () => ({}) },
        '@/data/link/link-actions': link,
        '@/utils/auth-utils': auth,
        '@/data/client/link': client,
        '@/data/client/link-error': client.errors,
        '@/data/link/link-live': { LINK_ENABLED: true },
        '@/data/live-range-sessions': { useAllLiveRangeSessionsQuery: () => ({}), useBagShotsQuery: () => ({}) },
        '@/hooks/use-poweru-report-quota': { usePowerUReportQuota: () => ({ isLoading: true }) },
        '@/ui/layout/use-layout': { useBottomClearance: () => 0 },
        '@/ui/tokens': {},
        '@/utils/constants': { IS_IOS: false },
        '@/utils/navigate-back': {},
        './agent-chats-store': { useAgentChats: () => [{ id: 'past', turns: restored }], addChatTurn: (_, turn) => history.push(turn),
            setTurnRequest: (_, id, request) => { history.find(item => item.id === id).request = request; },
            setTurnOutcome: (_, id, outcome) => { history.find(item => item.id === id).outcome = outcome; } },
        './chosen-pc-store': { useChosenPcId: () => device.id },
        './components/chat/bubble': { __esModule: true, default: 'reply', UserBubble: 'user' },
        './model/agent-request': parser,
        './model/assistant-request': load('src/features/agent/model/assistant-request.ts', { './agent-request': parser, './software-chat': software }),
        './model/shot-chat': shotChat,
        './model/software-chat': software,
        './model/pc-view': view,
        './model/pc-manage': pc,
        './report-job-store': { useReportJob: () => null },
        './use-day-format': { useDayFormat: () => ({ day: () => '', time: () => '' }) },
        './use-link-screen': { useLinkScreen: () => ({ live: true, snapshot: { devices: [device] }, controllers: { current_id: 'phone' } }) },
    });
    const find = (suffix) => {
        let root;
        runtime.render(() => { root = Screen(); });
        return elements(root).filter((item) => String(item.type).endsWith(suffix)).map((item) => item.props);
    };
    const type = (text) => find('ask-bar')[0].onChangeText(text);
    const ask = (text) => {
        type(text);
        find('ask-bar')[0].onSubmit();
    };
    const send = async (text) => {
        ask(text);
        await waitFor(() => history.at(-1)?.request.kind !== 'reading', text);
        return JSON.parse(JSON.stringify(history.at(-1).request));
    };
    return { ask, type, send, find, history, device, account };
}

test('Agent handles local shot follow-ups without uploading results or issuing commands', { skip: !shotChat }, async t => {
    const reports = mockReports();
    const { origin, mock, server } = await localAssistant({ relay: reports.relay });
    const data = databases();
    t.after(async () => {
        await data.local.setLocalDbAccount(null);
        mock.closeAllConnections();
        mock.close();
        await stop(server.child);
    });
    await data.local.setLocalDbAccount('local-A');
    const db = await data.local.getDb();
    const at = Date.now() - 1;
    await db.runAsync("INSERT INTO live_range_sessions(id, started_at, mode) VALUES(1, ?, 'range')", at);
    await db.runAsync(`INSERT INTO live_range_shots(id, session_id, created_at, club_id, carry, total, ball_speed, back_spin, ball_flight_type)
        VALUES(53, 1, ?, 'DRIVER', 213.75, 225.25, 72.5, 2576, 'SLICE')`, at);
    const client = appClient(origin);
    const screen = chat(t, client, [], data);
    const last = () => screen.find('shot-reply').at(-1);
    const send = async text => {
        assert.deepEqual(await screen.send(text), { kind: 'shots' }, text);
        return last().answer;
    };
    assert.equal((await screen.send('최근 30일 드라이버 평균 캐리 알려줘')).kind, 'average');
    assert.equal((await send('볼스피드 65m/s 이상인 샷의 평균 캐리 알려줘')).kind, 'period');
    const prompt = last();
    prompt.onChoice('Last 30 days', '30일');
    await waitFor(() => screen.history.at(-1).request.kind === 'shots', 'local period');
    assert.equal(last().answer.result.groups[0].values[0].value, 213.75);
    prompt.onChoice('Yesterday', '어제');
    assert.equal(screen.history.length, 3);
    assert.equal((await send('최근 7일 가장 멀리 간 샷 5개 보여줘')).kind, 'distance');
    const ranked = (await send('총거리')).result;
    assert.equal(ranked.args.list.limit, 5);
    assert.equal(ranked.args.list.order_by, 'total');
    assert.equal(ranked.shots[0].shot_id, 53);
    assert.equal((await send('오늘 슬라이스 비율 알려줘')).result.ratios[0].percentage, 100);
    assert.equal((await send('클럽별 평균 백스핀 비교해줘')).kind, 'period');
    assert.equal((await send('최근 7일')).result.groups[0].values[0].value, 2576);
    assert.equal((await send('7번 아이언으로 150m 넘긴 샷 몇 개야?')).kind, 'distance');
    assert.equal((await send('캐리')).kind, 'period');
    assert.equal((await send('최근 30일')).result.groups[0].values[0].count, 0);
    assert.equal((await send('가장 멀리 친 샷 10개 보여줘')).kind, 'distance');
    assert.equal((await send('캐리')).kind, 'period');
    assert.equal((await send('오늘')).result.args.list.order_by, 'carry');
    assert.equal((await screen.send('Power U 리포트 만들어줘')).kind, 'report');
    assert.equal((await screen.send('게임데이 켜줘')).kind, 'command');
    assert.equal(client.calls.length, 12);
    for (const call of client.calls) {
        assert.equal(call.url, '/v1/assistant');
        assert.deepEqual(Object.keys(call.data).sort(), ['message', 'time_zone']);
        assert.equal(call.headers['Link-Software-Intent'], '1');
        assert.equal(call.headers['Link-Shot-Query'], '2');
    }
    assert.doesNotMatch(JSON.stringify([screen.history, client.calls.map(c => c.data)]), /213\.75|2576|shot_id|session_id|225\.25|72\.5/);
    assert.equal(reports.calls.length, 0);
    await t.test('separately confirmed Power-U uses the current app serializer and loopback relay', async () => {
        const upload = load('src/features/agent/model/report-upload.ts', {
            '@/data/live-range/settings/launcher-club-type': load('src/data/live-range/settings/launcher-club-type.ts', {}),
            '@/constant/report-club-catalog': load('src/constant/report-club-catalog.ts', {}),
            '@/theme/clubs': clubs,
        });
        await seedReport(db, 2);
        const shots = await data.local.getSessionShots(3);
        const { body } = upload.reportUploadOf(crypto.randomUUID(), 'Synthetic', [{ id: 3, startedAt: at, shots }], ['IRON7']);
        const { job_id } = await client.linkClient.createReportJob(body);
        const done = await waitFor(async () => {
            const job = await client.linkClient.reportJob(job_id);
            assert.ok(!['failed', 'unknown'].includes(job.state), job.state);
            return job.state === 'done' && job;
        }, 'synthetic Power-U');
        assert.equal(done.sent, 2);
        assert.equal(reports.shots.length, 2);
        assert.equal(done.result.report_id, result.report_id);
    });
    const answer = last();
    data.scope.setAccountScopeRaw('local-B');
    assert.equal(answer.owned(), false);
    assert.equal(screen.find('shot-reply').length, 0);
});

test('Agent chat resolves PC phrases through Link once and never submits a command', async (t) => {
    const { origin, mock, server } = await localAssistant();
    t.after(async () => {
        mock.closeAllConnections();
        mock.close();
        await stop(server.child);
    });
    const client = appClient(origin);
    const screen = chat(t, client);
    for (const locale of ['ko', 'en', 'de', 'fr', 'ja', 'zh']) {
        const { ask } = mobile('./src/i18n/locales/' + locale + '/translation.json').agent;
        for (const [text, kind] of [[ask.start.replace('{{product}}', 'GameDay'), 'command'], [ask.occupancy, 'occupancy']]) {
            await screen.send(text);
            const card = screen.find(kind === 'command' ? 'command-turn' : 'occupancy-reply').at(-1);
            assert.equal(card.device.id, 'pc');
            if (kind === 'command') assert.equal(card.action, 'gameday.start');
            assert.equal(screen.history.at(-1).request.kind, kind);
        }
    }
    for (const text of ['런처 열지마', 'Start GameDay and open VIEW']) {
        const before = screen.find('suggestion-row').length;
        screen.ask(text);
        await waitFor(() => screen.find('suggestion-row').length > before, text);
    }
    assert.equal(screen.history.length, 14);
    assert.equal(client.calls.length, 14);
    for (const call of client.calls) {
        assert.equal(call.url, '/v1/assistant');
        assert.equal(call.headers['Link-Software-Intent'], '1');
        if (shotChat) assert.equal(call.headers['Link-Shot-Query'], '2');
        assert.deepEqual(Object.keys(call.data).sort(), ['message', 'time_zone']);
    }

    await t.test('Software chat asks before acting and never submits a job during interpretation', async (t) => {
        const before = client.calls.length;
        const screen = chat(t, client);
        assert.deepEqual(await screen.send('게임데이 설치해줘'), { kind: 'software', action: 'install', product: 'gameday' });
        assert.equal(screen.find('install-turn').length, 1);
        assert.deepEqual(await screen.send('켜줘'), { kind: 'choose-product', action: 'start' });
        assert.deepEqual(await screen.send('리파인 플러스 최신 걸로 맞춰줘'),
            { kind: 'choose-action', product: 'refine_plus', actions: ['install', 'update'] });
        assert.deepEqual(await screen.send('업데이트해줘'), { kind: 'software', action: 'update', product: 'refine_plus' });
        for (const text of ['설치하고 바로 켜줘', '설치하지 마', '게임데이 켜지 마']) {
            assert.equal((await screen.send(text)).kind, 'unknown');
            assert.equal(screen.find('install-turn').length + screen.find('command-turn').length, 0);
        }
        assert.equal(client.calls.length - before, 7);
        assert.ok(client.calls.every(call => call.url === '/v1/assistant'));
    });

    await t.test('Only the reviewed release is submitted. A follow-up still requires confirmation', async (t) => {
        const screen = chat(t, client);
        for (const [text, product, action, operation, proposal] of [
            ['게임데이 설치해줘', 'gameday', 'install', 'setup', 'gameday_setup_release'],
            ['Refine+ 업데이트', 'refine_plus', 'update', 'update', 'update_release'],
            ['VIEW 파일만 다운로드해줘', 'view', 'download', 'start', 'setup_release'],
        ]) {
            await screen.send(text);
            const entry = { product, state: operation === 'update' ? 'update' : 'setup', release_id: product + '-1', version: '1.0' };
            const catalog = { [proposal]: entry.release_id, catalog: { products: [entry] }, ...(action === 'update' ? {} : { queue: [] }) };
            const card = installCard(t, screen.find('install-turn').at(-1), catalog);
            const sheet = await card.open();
            assert.equal(sheet.offer, action);
            // The newer sheet can offer download-only as an explicit second choice.
            const invalid = action === 'download' ? 'install' : action === 'install' ? 'update' : 'install';
            await sheet.onConfirm(sheet.row ? invalid : action === 'download' ? 'install' : 'download');
            assert.equal(card.posts.length, 0);
            await Promise.all([sheet.onConfirm(action), sheet.onConfirm(action)]);
            assert.equal(card.posts.length, 1);
            assert.equal(card.posts[0].action, operation);
            assert.equal(card.posts[0].release_id, entry.release_id);
            assert.equal(card.jobs.size, 1);
            assert.equal(card.find('bubble').text, action === 'download' ? 'agent.install.downloaded' : 'agent.install.completed');
            assert.equal(screen.history.at(-1).outcome.ok, true);
            if (product === 'gameday') {
                for (const [input, verb] of [['켜줘', 'start'], ['종료해줘', 'stop']]) {
                    assert.deepEqual(await screen.send(input), { kind: 'command', action: 'gameday.' + verb });
                    gameCard(t, screen.find('command-turn').at(-1));
                }
            }
        }
        assert.deepEqual(await screen.send('게임데이 켜줘'), { kind: 'command', action: 'gameday.start' });
        screen.find('command-turn').at(-1).onCancel();
        assert.deepEqual(await screen.send('켜줘'), { kind: 'choose-product', action: 'start' });
        const calls = client.calls.length;
        screen.find('app-button').find(button => button.label === 'VIEW').onPress();
        assert.equal(screen.find('command-turn').at(-1).action, 'view.start');
        assert.equal(client.calls.length, calls);
    });
});

test('A lost reply never creates a second job or an unconfirmed new request', async t => {
    const proposal = { status: 'ready', intent: 'manage_software', args: { product: 'view', action: 'install' } };
    const screen = chat(t, { linkClient: { interpret: async () => proposal } });
    await screen.send('VIEW 설치해줘');
    const catalog = { setup_release: 'v1', queue: [], catalog: { products: [{ product: 'view', state: 'setup', release_id: 'v1', version: '1.0' }] } };
    const card = installCard(t, screen.find('install-turn')[0], catalog, { retry: true });
    const sheet = await card.open();
    await sheet.onConfirm('install');
    if (sheet.row) {
        // Newer clients refresh after a lost response and wait for another confirmation.
        await waitFor(() => card.find('issue'), 'install error');
        assert.equal(card.posts.length, 1);
    } else {
        assert.equal(card.posts.length, 2);
        assert.deepEqual(card.posts[0], card.posts[1]);
    }
    assert.equal(card.jobs.size, 1);
});

for (const event of ['release', 'version', 'permission', 'account', 'pc', 'cancel', 'mismatched offer']) {
    test('Install confirmation never submits after ' + event, async (t) => {
        const proposal = { status: 'ready', intent: 'manage_software', args: { product: 'view', action: 'install' } };
        const screen = chat(t, { linkClient: { interpret: async () => proposal } });
        await screen.send('VIEW 설치해줘');
        const catalog = { setup_release: 'v1', queue: [], catalog: { products: [{ product: 'view', state: 'setup', release_id: 'v1', version: '1.0' }] } };
        const fresh = structuredClone(catalog);
        const card = installCard(t, screen.find('install-turn')[0], catalog, { fresh });
        const sheet = await card.open();
        if (event === 'release') fresh.setup_release = fresh.catalog.products[0].release_id = 'v2';
        if (event === 'version') fresh.catalog.products[0].version = '1.1';
        if (event === 'mismatched offer') fresh.setup_release = null;
        if (event === 'permission') screen.device.permission_revision = 'new';
        if (event === 'account') screen.account.setAccountScopeRaw('local-B');
        if (event === 'pc') screen.device.id = 'other';
        if (event === 'cancel') sheet.onDismiss();
        screen.find('ask-bar');
        await sheet.onConfirm('install');
        assert.equal(card.posts.length, 0);
    });
}

for (const event of ['edit', 'account', 'target', 'reselect', 'permission', 'unexpected']) {
    test('Agent discards a pending PC proposal after ' + event, async (t) => {
        const { promise, resolve } = Promise.withResolvers();
        const screen = chat(t, { linkClient: { interpret: () => promise } });
        screen.ask('게임데이 켜줘');
        if (event === 'edit') screen.type('취소');
        if (event === 'account') screen.account.setAccountScopeRaw('local-B');
        if (event === 'target') screen.device.id = 'another';
        if (event === 'reselect') {
            screen.device.id = 'another';
            screen.find('ask-bar');
            screen.device.id = 'pc';
        }
        if (event === 'permission') screen.device.permission_revision = 'changed';
        screen.find('ask-bar');
        const args = { action: 'gameday.start' };
        if (event === 'unexpected') args.device_id = 'untrusted';
        resolve({ status: 'ready', intent: 'pc_command', args });
        await promise;
        assert.equal(screen.find('command-turn').length, 0);
        assert.ok(!screen.history.some(turn => turn.request.kind === 'command'));
    });
}

test('Restored history, text cancellation and expired login never revive a proposal', async t => {
    let generation = 1;
    const calls = [];
    const install = { kind: 'software', product: 'gameday', action: 'install' };
    const client = {
        utils: { getAuthGeneration: () => generation },
        linkClient: { interpret: async message => {
            calls.push(message);
            return message === '켜줘' ? { status: 'clarify', missing: ['software_product'], args: { action: 'start' } }
                : { status: 'ready', intent: 'manage_software', args: { product: 'gameday', action: 'install' } };
        } },
    };
    const screen = chat(t, client, [{ id: 1, at: 1, text: '게임데이 설치', request: install, deviceId: 'pc' }]);
    assert.equal(screen.find('past-reply').length, 1);
    assert.equal(screen.find('install-turn').length, 0);
    assert.deepEqual(await screen.send('켜줘'), { kind: 'choose-product', action: 'start' });
    await screen.send('게임데이 설치');
    const stale = screen.find('install-turn')[0];
    assert.equal((await screen.send('취소')).kind, 'cancelled');
    assert.equal(stale.onConfirm(), false);
    assert.equal(calls.length, 2);
    await screen.send('게임데이 설치');
    const oldLogin = screen.find('install-turn')[0];
    generation++;
    assert.equal(oldLogin.onConfirm(), false);
});
