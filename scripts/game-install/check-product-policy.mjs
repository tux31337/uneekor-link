// Compare the actual policy and presenters in two independently built apps.
// Pass a captured web source directory when the adjacent checkout is on a different branch.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobile = fileURLToPath(new URL('../../../uneekor-mobileapp/', import.meta.url));
const web = resolve(process.argv[2] ?? resolve(mobile, '../uneekor-launcher-web'));
const require = createRequire(resolve(mobile, 'package.json'));
const { load } = require('./scripts/tests/lib/connection-test-harness.cjs');
const front = (path, deps = {}) => load(resolve(web, 'src', path + '.ts'), deps);
const versions = front('lib/version');
const policy = front('features/software/lib/software-policy');
const appPolicy = load('src/data/link/software-policy.ts', {});
const { resolveSoftwareState } = front('features/software/lib/software-state', {
    '@/lib/version': versions,
    '@/lib/version-stage': front('lib/version-stage', { './version': versions }),
    './software-policy': policy,
});
const { linkProducts, showLinkDownloadAmount } = front('features/software/lib/link-download', {
    './software-policy': policy,
});
const { gameButtonOf, START_ACTION } = load('src/features/agent/model/pc-manage.ts', {});
const install = load('src/data/link/game-install.ts', {
    '@/utils/auth-utils': {}, '../client/link-error': {}, '../client/link': {}, './controller-token': {},
});
const component = defaultExport => ({ __esModule: true, default: defaultExport });
let labels;
const { default: Row } = load('src/features/agent/components/game-install.tsx', {
    'react/jsx-runtime': require('react/jsx-runtime'), react: require('react'), '@/ui/dialog': component('Dialog'),
    'react-native': { View: 'View', ActivityIndicator: 'Indicator' },
    'react-i18next': { useTranslation: () => ({ t: key => labels[key.split('.')[1]] }) },
    '@/data/link/game-install': install,
    '@/data/link/software-policy': appPolicy,
    '@/ui/app-button': component('Button'), '@/ui/app-text': component('Text'), '@/ui/list-row': component('Row'),
    '@/ui/icon-button': component('IconButton'), '@/ui/tokens': load('src/ui/tokens.ts', {}),
    '../model/command-message': load('src/features/agent/model/command-message.ts', {}),
});
const elements = node => Array.isArray(node) ? node.flatMap(elements) :
    node?.props ? [node, ...elements(node.props.trailing), ...elements(node.props.children)] : [];
const device = { online: true, role: 'owner', supported_actions: Object.values(START_ACTION) };
const products = { view: 'View', gameday: 'Gameday', refine: 'Refine', refine_plus: 'RefinePlus', aimy: 'Aimy' };
const releases = { view: '2026.7.30', gameday: '2026.11.9', refine: '2.3.0', refine_plus: '2.4.3', aimy: '1.0.1' };
let comparisons = 0;
for (let mask = 0; mask < 16; ++mask) {
    const inputs = [1, 2, 4, 8].map(bit => !!(mask & bit));
    assert.deepEqual({ ...appPolicy.releaseAction(...inputs) }, { ...policy.releaseAction(...inputs) });
}
for (const phase of ['queued', 'install_wait', 'downloading', 'paused', 'interrupted', 'verifying', 'installing', 'checking', 'downloaded',
    'stopped', 'repair_required', 'completed']) {
    assert.equal(appPolicy.transferProgress(phase), policy.transferProgress(phase));
    assert.equal(appPolicy.transferProgress(phase) === 'amount', showLinkDownloadAmount(phase));
}
for (const bytes of [0, 1024, 1380713424, 16572093511]) assert.equal(appPolicy.downloadSize(bytes), policy.downloadSize(bytes));
let sample;
for (const [at, received, phase] of [[0, 0, 'downloading'], [1150, 2048, 'downloading'], [2700, 6112, 'downloading'],
    [3000, 6112, 'paused'], [3700, 6112, 'downloading'], [4000, 8192, 'verifying']]) {
    const job = { job_id: 'one', received, total: 8192, phase };
    const expected = appPolicy.sampleDownload(sample, job, at);
    const pc = policy.sampleDownload(sample, job, at);
    assert.equal(JSON.stringify(pc), JSON.stringify(expected));
    sample = expected;
}
assert.equal(policy.remainingTime(3902), '01:05:02');
assert.equal(appPolicy.remainingTime(3902), '01:05:02');
for (const [id, software] of Object.entries(products)) {
    const base = { software, deviceReadiness: 'ready', license: 'available', hasDualDisplay: true, isInstalled: true,
        version: { installed: { version: '1.0.0' }, release: { version: '1.0.0', url: 'release' } } };
    const report = { product: id, state: 'ready', license: 'valid', reason: null };
    assert.equal(resolveSoftwareState(base).canStart, true);
    assert.equal(gameButtonOf(device, report, true), id === 'refine' ? null : 'start');
    assert.equal(gameButtonOf({ ...device, role: 'member' }, report, true), null);
    assert.equal(gameButtonOf(device, report, false), null);
    for (const license of ['upgrade', 'activatable']) assert.equal(resolveSoftwareState({ ...base, license }).canStart, false);
    for (const license of ['missing', 'unknown', 'refine_only']) assert.equal(gameButtonOf(device, { ...report, license }, true), null);
    for (const downloadStatus of ['Initializing', 'Downloading', 'Installing'])
        assert.equal(resolveSoftwareState({ ...base, downloadStatus }).canStart, false);
    assert.equal(resolveSoftwareState({ ...base, hasDualDisplay: false }).canStart, id !== 'gameday');
    assert.equal(resolveSoftwareState({ ...base, deviceReadiness: 'notFound' }).canStart, false);
    assert.equal(resolveSoftwareState({ ...base, isInstalled: false }).action.type, 'install');
    const version = releases[id];
    for (const locale of ['ko', 'en', 'de', 'fr', 'ja', 'zh']) {
        labels = require('./src/i18n/locales/' + locale + '/translation.json').pc;
        for (const state of ['setup', 'update', 'current', 'downloaded', 'license_required', 'check_failed']) {
            const release_id = ['setup', 'update'].includes(state) ? id + '-release-' + state + '-' + version : null;
            const offer = { product: id, state, release_id, version: release_id || ['downloaded', 'current'].includes(state) ? version : null };
            const data = { operation: 'download', job: null, catalog: { pending: false, products: [offer] }, release_id: null,
                install_supported: false };
            const sent = [];
            const row = () => {
                const entry = Row({ product: id, name: software, transfer: { data, send: (...args) => sent.push(args) }, busy: false });
                assert.equal(entry.type, 'Row');
                return entry.props;
            };
            const action = row().trailing?.props ?? elements(row().children).find(node => node.type === 'Button')?.props;
            if (release_id) {
                const input = { ...base, isInstalled: state !== 'setup', updateStatus: 'required',
                    version: { installed: base.version.installed, release: { version, url: 'release' } } };
                const card = resolveSoftwareState(input);
                for (const deviceReadiness of ['setupRequired', 'notFound', 'unknown', undefined]) {
                    for (const isManaging of [true, false]) {
                        const blocked = resolveSoftwareState({ ...input, deviceReadiness, isManaging });
                        assert.equal(blocked.canStart, false);
                        if (id === 'aimy') {
                            // AIMY has its own PC manual install policy.
                            assert.equal(blocked.manualInstallBlocked, undefined);
                            assert.equal(blocked.action?.type, deviceReadiness === 'setupRequired' ? undefined : state === 'setup' ? 'install' : 'update');
                            continue;
                        }
                        assert.equal(blocked.action, undefined);
                        assert.equal(blocked.manualInstallBlocked, true);
                    }
                }
                assert.equal(card.action.type, state === 'setup' ? 'install' : 'update');
                assert.equal(card.canStart, false);
                assert.ok(linkProducts(release_id).includes(software));
                assert.equal(action.label, labels[state === 'setup' ? 'install-download-only' : 'install-update-files']);
                assert.equal(action.disabled, false);
                const request = () => install.installControl(install.forProduct(data, id), 'start', 'test');
                assert.equal(request().action, 'start');
                const help = () => elements(row().children).find(node => node.type === 'Text')?.props.children;
                assert.equal(help(), labels['install-files-only']);
                if ((['view', 'gameday'].includes(id) && state === 'setup') || (id === 'refine_plus' && state === 'update')) {
                    data.install_supported = true;
                    data[id === 'gameday' ? 'gameday_setup_release' : state + '_release'] = release_id;
                    assert.equal(request().action, state);
                    assert.equal(row().trailing.props.label, labels[state === 'setup' ? 'install-now' : 'install-update']);
                    assert.equal(help(), undefined);
                }
            } else {
                assert.equal(install.forProduct(data, id), undefined);
                if (state === 'check_failed') {
                    assert.equal(action.label, labels['install-refresh']);
                    action.onPress();
                    assert.deepEqual(sent, [[]]);
                } else if (state === 'downloaded') assert.ok(action.disabled && !action.onPress);
                else assert.equal(action, undefined);
                if (state === 'current') assert.ok(row().subtitle.includes(labels['install-current']));
            }
            ++comparisons;
        }
    }
}
console.log('Five products, shared decisions, progress and ' + comparisons + ' localized catalog rows OK');
