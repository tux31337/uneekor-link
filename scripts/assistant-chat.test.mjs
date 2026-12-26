// The real chat screen and HTTP client run against a temporary Link server.
// Stop at the confirmation / occupancy component. No PC or users are registered.
import assert from 'node:assert/strict';
import test from 'node:test';
import { appClient, load, mobile, parser } from './assistant-app.mjs';
import { localAssistant } from './assistant-local.mjs';
import { cleanup, waitFor } from './processes.mjs';

const { hookRuntime } = mobile('./scripts/tests/lib/hook-runtime.cjs');

function chat(t, client) {
    const runtime = hookRuntime();
    t.after(runtime.unmount);
    const account = load('src/data/account-scope.ts', {});
    account.setAccountScopeRaw('local-A');
    const device = { id: 'pc', online: true, role: 'owner', permission_revision: 'first' };
    const history = [];
    const components = [
        '@/ui/app-button', '@/ui/app-text', '@/ui/dialog', '@/ui/icon', '@/ui/icon-button',
        '@/ui/layout/screen', '@/ui/layout/top-bar', '@/ui/section-header', '@/features/stats/components/practice-average',
        './components/ask-bar', './components/chat/command-turn', './components/chat/job-reply', './components/chat/occupancy-turn',
        './components/chat/past-reply', './components/chat/report-turn', './components/chat/said-reply',
        './components/pc-picker-sheet', './components/suggestion-row',
    ];
    const { default: Screen } = load('src/features/agent/agent-chat-screen.tsx', {
        ...Object.fromEntries(components.map((name) => [name, name])),
        react: runtime.react,
        'expo-crypto': { randomUUID: () => crypto.randomUUID() },
        'react/jsx-runtime': mobile('react/jsx-runtime'),
        'react-native': { Keyboard: { dismiss() {} }, View: 'view', Pressable: 'pressable' },
        'expo-router': { useLocalSearchParams: () => ({}), useFocusEffect: (fn) => runtime.react.useEffect(fn, []) },
        'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
        'react-native-keyboard-controller': {},
        'react-native-reanimated': { ScrollView: 'scroll', useAnimatedRef: () => ({}) },
        '@/data/account-scope': account,
        '@/data/client/link': client,
        '@/data/client/link-error': client.errors,
        '@/data/link/link-live': { LINK_ENABLED: true },
        '@/data/live-range-sessions': { useAllLiveRangeSessionsQuery: () => ({}), useBagShotsQuery: () => ({}) },
        '@/hooks/use-poweru-report-quota': { usePowerUReportQuota: () => ({ isLoading: true }) },
        '@/ui/layout/use-layout': { useBottomClearance: () => 0 },
        '@/ui/tokens': {},
        '@/utils/navigate-back': {},
        './agent-chats-store': { useChatSync: () => ({}), useAgentChats: () => [], addChatTurn: (_, turn) => history.push(turn) },
        './chosen-pc-store': { usePcSelection: () => ({ device }) },
        './components/chat/bubble': { __esModule: true, default: 'reply', UserBubble: 'user' },
        './model/agent-request': parser,
        './model/pc-manage': { startOpen: () => false },
        './report-job-store': { useReportJob: () => null },
        './use-day-format': { useDayFormat: () => ({}) },
        './use-link-screen': { useLinkScreen: () => ({ live: true, snapshot: { devices: [device] }, controllers: { current_id: 'phone' } }) },
    });
    const elements = (node) => {
        if (Array.isArray(node)) return node.flatMap(elements);
        return node?.props ? [node, ...elements(node.props.children)] : [];
    };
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
    return { ask, type, find, history, device, account };
}

test('Agent chat resolves PC phrases through Link once and never submits a command', async (t) => {
    const { origin, mock } = await localAssistant();
    t.after(async () => {
        mock.closeAllConnections();
        mock.close();
        await cleanup();
    });
    const client = appClient(origin);
    const screen = chat(t, client);
    for (const locale of ['ko', 'en', 'de', 'fr', 'ja', 'zh']) {
        const { ask } = mobile('./src/i18n/locales/' + locale + '/translation.json').agent;
        for (const [text, kind] of [[ask.start.replace('{{product}}', 'GameDay'), 'command'], [ask.occupancy, 'occupancy']]) {
            const before = screen.history.length;
            screen.ask(text);
            await waitFor(() => screen.history.length === before + 1, text);
            const card = screen.find(kind + '-turn').at(-1);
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
    assert.equal(screen.history.length, 12);
    assert.equal(client.calls.length, 14);
    for (const call of client.calls) {
        assert.equal(call.url, '/v1/assistant');
        assert.deepEqual(Object.keys(call.data).sort(), ['message', 'time_zone']);
    }
});

for (const event of ['edit', 'account', 'target', 'reselect', 'permission', 'unexpected']) {
    test('Agent discards a pending PC proposal after ' + event, async (t) => {
        const { promise, resolve } = Promise.withResolvers();
        const screen = chat(t, { pcInterpretationEnabled: true, linkClient: { interpret: () => promise } });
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
        assert.equal(screen.history.length, 0);
    });
}
