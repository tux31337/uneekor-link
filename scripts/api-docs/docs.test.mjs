import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { after, test } from 'node:test';
import Ajv from 'ajv';
import SwaggerParser from '@apidevtools/swagger-parser';
import { parse } from 'yaml';
import { assets, build } from './build.mjs';
import { docsServer } from './serve.mjs';

const root = resolve(import.meta.dirname, '../..');
const read = file => readFile(resolve(root, file), 'utf8');
const output = await mkdtemp(join(tmpdir(), 'link-docs-'));
after(() => rm(output, { recursive: true, force: true }));
await build(output);
const file = name => readFile(join(output, name), 'utf8');
const spec = JSON.parse(await file('openapi.json'));
const api = await SwaggerParser.validate(structuredClone(spec), { resolve: { external: false } });
const requests = Object.entries(api.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => ({ path, method, op })));
const blocks = (md, lang) => [...md.matchAll(/```(\w+)\s+([\s\S]*?)```/g)]
    .filter(m => m[1] === lang).map(m => m[2].trim());

test('HTTP operations and both sockets match the shared router exposed by the Seoul proxy', async () => {
    const proxy = await read('deploy/shared/routes.caddy');
    const prefix = proxy.match(/handle_path (\/shared)\/\*/)[1];
    const publicPaths = proxy.match(/@shared path ([^\r\n]+)/)[1].trim().split(/\s+/);
    const [, assistantMethod, assistantPath] = proxy.match(/@assistant \{\s*method (\w+)\s*path (\S+)\s*\}/);
    assert.equal(assistantMethod, 'POST');
    assert.equal(assistantPath, '/v1/assistant');
    assert.match(proxy, /handle @assistant \{\s*reverse_proxy 127\.0\.0\.1:8789\s*\}/);
    assert.ok(!publicPaths.includes(assistantPath));
    assert.doesNotMatch(proxy, /8791|shared\/027/);
    const unlink = new RegExp(proxy.match(/@unlink \{\s*method POST\s*path_regexp (\S+)/)[1]);
    const devicePath = '/v1/devices/00000000-0000-4000-8000-000000000002';
    assert.ok(!publicPaths.some(p => p.startsWith('/v1/devices/')));
    assert.ok(!unlink.test('/v1/devices/bad/unlink'));
    for (const extra of ['', '/other', '/unlink/more', '/other/unlink', '/unlink/preview/more']) {
        assert.ok(!unlink.test(devicePath + extra));
    }
    const controllerPaths = [...proxy.matchAll(/@controller\w+ \{\s*method (\w+)\s*path_regexp (\S+)/g)]
        .map(([, method, path]) => ({ method: method.toLowerCase(), pattern: new RegExp(path) }));
    const uuid = '00000000-0000-4000-8000-000000000008';
    const exposed = (method, path) => controllerPaths.some(r => r.method === method && r.pattern.test(path));
    for (const method of ['get', 'post', 'delete', 'put']) {
        for (const tail of ['', '/challenges', '/challenges/bad', '/challenges/' + uuid,
            '/challenges/' + uuid + '/confirm', '/challenges/' + uuid + '/extra']) {
            const path = '/v1/controllers' + tail;
            assert.equal(exposed(method, path), !!api.paths[path.replace(uuid, '{id}')]?.[method]);
        }
    }
    const rust = await read('crates/server/src/main.rs') + await read('crates/server/src/shared_pc.rs')
        + await read('crates/server/src/controllers.rs');
    const routes = [...rust.matchAll(/\.route\(\s*"([^"]+)",\s*(?:limits.route\(Group::\w+,\s*)?(get|post|put|delete)\(/g)]
        .filter(([, path, method]) => publicPaths.some(p => p.endsWith('*') ? path.startsWith(p.slice(0, -1)) : p === path)
            || (method === assistantMethod.toLowerCase() && path === assistantPath)
            || (method === 'post' && unlink.test(path.replace('/v1/devices/{id}', devicePath)))
            || exposed(method, path.replace('{id}', uuid)))
        .map(([, path, method]) => method + ' ' + path);
    const ws = await read('docs/api/websocket.md');
    const sockets = [...ws.matchAll(/`WSS (\/[^`]+)`/g)].map(([, path]) => {
        assert.ok(path.startsWith(prefix + '/v1/'));
        assert.ok(ws.includes(spec.servers[0].url.replace('https:', 'wss:') + path.slice(prefix.length)));
        return 'get ' + path.slice(prefix.length);
    });
    assert.equal(sockets.length, 2);
    assert.equal(requests.length, 25);
    const management = api.paths['/v1/pc/management'].post;
    assert.deepEqual(management.security, [{ Agent: [] }]);
    const body = management.requestBody.content['application/json'].schema;
    assert.equal(body.additionalProperties, false);
    assert.deepEqual(Object.keys(body.properties).sort(), ['approve', 'device_id', 'login', 'scope']);
    assert.deepEqual(body.properties.scope.enum, ['management', 'game_control', 'member_management', 'member_download', 'member_install', 'member_exit']);
    assert.equal(body.properties.scope.default, 'management');
    assert.deepEqual([...requests.map(r => r.method + ' ' + r.path), ...sockets].sort(), routes.sort());
    assert.equal(new Set(requests.map(r => r.op.operationId)).size, requests.length);
    for (const path of ['/v1/commands', '/v1/access/{id}', '/v1/devices/{id}/unlink/preview', '/v1/devices/{id}/unlink']) {
        assert.deepEqual(api.paths[path].post.security, [{ Login: [], ClientId: [], ControllerToken: [] }]);
    }
    assert.deepEqual(api.paths['/v1/access/{id}/permissions'].put.security,[{Login:[],ClientId:[],ControllerToken:[]}]);
    assert.deepEqual(api.security, [{ Login: [], ClientId: [] }]);
    assert.ok(!api.paths['/v1/pc/enroll']);
    assert.equal(api.components.securitySchemes.Setup.scheme, 'LinkSetup');
    const pending = requests.filter(({ op }) => op.security?.some(rule => rule.Setup));
    assert.deepEqual(pending.map(({ path }) => path).sort(), ['/v1/pc', '/v1/pc/cancel', '/v1/pc/confirm', '/v1/pc/qr']);
    for (const { op } of pending) assert.deepEqual(op.security, [{ Agent: [] }, { Setup: [] }]);
    assert.equal(api.components.securitySchemes.ControllerToken.name, 'Link-Controller-Token');
});

test('public docs and the single-file Agent use the same Seoul server', async () => {
    const base = spec.servers[0].url;
    assert.match(base, /^https:\/\/[^/]+\/shared$/);
    assert.ok((await file('mobile.html')).includes(base.replace('https:', 'wss:') + '/v1/app/events'));
    assert.ok((await read('windows/Agent/SeoulSetup.cs')).includes('Origin = "' + base + '/"'));
    assert.ok((await read('windows/Agent/UneekorLinkAgent.csproj')).includes('<Version>' + spec.info['x-agent-version'] + '</Version>'));
    for (const page of ['index.html', 'mobile.html', 'launcher.html', 'http.html']) {
        assert.ok((await file(page)).includes(base), page);
    }
});

test('published instructions are independent of the app repository and internal provisioning', async () => {
    for (const page of assets.filter(name => /\.html$|^openapi\.|^spec\.js$/.test(name))) {
        const source = await file(page);
        assert.doesNotMatch(source, /\bSDK\b|@uneekor\/link-client|\.tgz\b|\b(?:p?npm|yarn) |EXPO_PUBLIC_|UNEEKOR_LINK_AGENT_CONFIG|uneekor-mobileapp|uneekor-launcher-web|\/v1\/pc\/enroll|127\.0\.0\.1:/i, page);
        assert.doesNotMatch(source, /createSharedAccountClient|LinkHttpError|link\.subscribe\(|\b(?:devices|command|openLauncher|sendCommand)\(/, page);
    }
});

test('v8 adds four stops to the four v7 starts without changing earlier actions', async () => {
    const ts = await read('packages/mobile-client/src/index.ts');
    const protocol = await read('crates/protocol/src/lib.rs');
    const supported = version => protocol.split('(' + version + ', AgentMode::Launcher) => Some(&[')[1].split('])')[0];
    const actions = version => [...supported(version).matchAll(/(\w+),/g)].map(([, id]) =>
        protocol.match(new RegExp('rename = "([^"]+)"\\)\\]\\s*' + id + ','))[1]);
    const v4 = actions('WINDOW_STATUS_VERSION');
    assert.equal(v4.length, 5);
    assert.deepEqual(actions('LAUNCHER_EXIT_VERSION'), [...v4, 'launcher.exit']);
    assert.deepEqual(actions('SOFTWARE_VERSION'), [...v4, 'launcher.exit', 'software.status']);
    assert.deepEqual(api.components.schemas.Action.enum, actions('GAME_STOP_VERSION'));
    assert.deepEqual(actions('GAME_STOP_VERSION'), [...actions('GAME_START_VERSION'), 'gameday.stop', 'view.stop', 'refine_plus.stop', 'aimy.stop']);
    const games = api.paths['/v1/commands'].post['x-game-start'];
    assert.deepEqual(actions('GAME_START_VERSION'), [...actions('SOFTWARE_VERSION'), ...Object.keys(games.actions)]);
    assert.deepEqual(games.submission.properties.action.enum, Object.keys(games.actions));
    const control = api.components.schemas.Launcher.properties.control;
    check(control, { allow_launch: true, installed: false });
    assert.equal(ajv.validate(control, { allow_launch: true, installed: true, instance: 'private' }), false);
    for (const { op } of requests.filter(({ op }) => op.tags.includes('Control'))) {
        assert.deepEqual(op.parameters.find(p => p.name === 'Link-Protocol').schema.enum, ['5', '6', '7', '8']);
    }
    const products = [...ts.match(/const products = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
    assert.deepEqual(products, api.components.schemas.SoftwareProduct.properties.product.enum);
    for (const name of ['Action', 'CommandState', 'Outcome']) {
        const type = ts.split('export type ' + name + ' = ')[1].split(';')[0];
        const values = [...type.matchAll(/'([^']+)'/g)].map(m => m[1])
            .filter(value => !/^(gameday[._]|simulated_)/.test(value));
        const expected = api.components.schemas[name].enum.filter(x => x !== null);
        if (name === 'Action') {
            assert.ok(type.includes('StartAction') && ts.includes('export type StartAction = `${Product}.start`'));
            values.push(...products.map(product => product + '.start'));
            assert.ok(type.includes('StopAction') && ts.includes('export type StopAction = `${Product}.stop`'));
            values.push(...products.map(product => product + '.stop'));
        }
        if (name === 'Outcome') {
            // Expand SDK template literals separately from legacy GameDay-only outcomes.
            const reasons = ts.split('export type SoftwareReason = ')[1].split(';')[0];
            values.push(...[...reasons.matchAll(/'([^']+)'/g)].map(m => m[1]));
            values.push(...products.flatMap(product => [product + '_running', product + '_already_running']));
            assert.ok(type.includes('${Product}_running') && type.includes('${Product}_already_running'));
        }
        assert.deepEqual([...new Set(expected)].sort(), [...new Set(values)].sort());
    }
    const states = ts.split('const monitorStates = [')[1].split(']')[0];
    assert.deepEqual(api.components.schemas.Monitor.properties.state.enum, [...states.matchAll(/'([^']+)'/g)].map(m => m[1]));
});

const ajv = new Ajv({ strict: false, formats: {
    date: value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
        && new Date(value).toISOString().slice(0, 10) === value,
    uuid: /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i, int64: true,
} });
const check = (schema, value) => assert.ok(ajv.validate(schema, value), ajv.errorsText());

test('only the private command detail describes software and the four rows have a closed vocabulary', async () => {
    const { Command, CommandDetail, SoftwareReport, SoftwareProduct } = api.components.schemas;
    assert.equal(Command.properties.software, undefined);
    assert.deepEqual(CommandDetail.allOf[1].properties.software, SoftwareReport);
    const ts = await read('packages/mobile-client/src/index.ts');
    const reasons = ts.split('export type SoftwareReason = ')[1].split(';')[0];
    assert.deepEqual(SoftwareProduct.properties.reason.enum, [...reasons.matchAll(/'([^']+)'/g)].map(m => m[1]).concat(null));
    const report = blocks(await read('docs/integration/mobile.md'), 'json').map(JSON.parse).find(m => m.revision);
    check(SoftwareReport, report);
    assert.deepEqual(report.products.map(p => p.product), SoftwareProduct.properties.product.enum);
    assert.equal(ajv.validate(SoftwareReport, { ...report, products: report.products.slice(1) }), false);
    assert.equal(ajv.validate(SoftwareProduct, { ...report.products[0], serial: 'private' }), false);
});

test('access decisions agree across the server, client, OpenAPI and mobile guide', async () => {
    const op = api.paths['/v1/access/{id}'].post;
    const { schema, examples } = op.requestBody.content['application/json'];
    const decisions = schema.properties.decision.enum;
    const rust = (await read('crates/server/src/shared_pc.rs')).split('pub enum Decision {')[1].split('}')[0];
    const ts = (await read('packages/mobile-client/src/index.ts')).split('export type AccessDecision = ')[1].split(';')[0];
    assert.deepEqual(decisions, [...rust.matchAll(/(\w+),/g)].map(m => m[1].toLowerCase()));
    assert.deepEqual(decisions, [...ts.matchAll(/'([^']+)'/g)].map(m => m[1]));
    assert.deepEqual(decisions, ['approve', 'reject', 'revoke', 'withdraw', 'leave']);
    const mobile = await read('docs/integration/mobile.md');
    for (const decision of decisions) {
        assert.deepEqual(examples[decision].value, { decision });
        assert.ok(mobile.includes(JSON.stringify({ decision })));
    }
    assert.equal(op.responses[204].content, undefined);
    for (const extra of [{ role: 'owner' }, { account: 'other' }]) {
        assert.equal(ajv.validate(schema, { decision: 'withdraw', ...extra }), false);
    }
});

test('mobile HTTP examples cover every app route with the right headers, IDs and JSON bodies', async () => {
    const base = new URL(spec.servers[0].url);
    const [mobile] = (await read('docs/integration/mobile.md')).split('## 게임 실행 v7 API');
    const [empty, subscribe, preview, unlink, accepted, snapshot, phones, challenge] = blocks(mobile, 'json').map(JSON.parse).filter(m => !m.revision);
    const ws = blocks(await read('docs/api/websocket.md'), 'json').map(JSON.parse);
    assert.deepEqual(subscribe, { type: 'subscribe', access_token: '<access_token>', client_id: '<client_id>' });
    assert.deepEqual(subscribe, ws.find(m => m.type === 'subscribe'));
    const response = (path, method, status) => api.paths[path][method].responses[status].content['application/json'];
    assert.deepEqual(empty, response('/v1/devices', 'get', 200).examples.empty.value);
    assert.deepEqual(preview, response('/v1/access/preview', 'post', 200).examples.claim.value);
    assert.deepEqual(accepted, response('/v1/commands', 'post', 202).example);
    assert.equal(accepted.id, snapshot.recent_commands[0].id);
    assert.deepEqual(unlink, response('/v1/devices/{id}/unlink/preview', 'post', 200).example);
    assert.equal(unlink.device_id, snapshot.devices[0].id);
    assert.deepEqual(phones, response('/v1/controllers', 'get', 200).example);
    assert.deepEqual(challenge, response('/v1/controllers/challenges', 'post', 200).example);
    const ids = { setMemberPermissions: ws.find(m => m.access).access[0].id, decideAccess: ws.find(m => m.access).access[0].id, command: accepted.id,
        previewUnlink: unlink.device_id, unlinkDevice: unlink.device_id,
        confirmControllerChallenge: challenge.challenge_id, controllerChallenge: challenge.challenge_id,
        cancelControllerChallenge: challenge.challenge_id };
    const expected = requests.filter(({ op }) => op.tags.some(tag => ['Access', 'Control', 'Controllers', 'Assistant'].includes(tag)));
    const bodies = new Map();
    for (const example of blocks(mobile, 'http')) {
        const [head, body] = example.replaceAll('\r\n', '\n').split('\n\n');
        const [line, ...headers] = head.split('\n');
        const route = expected.find(({ method, path, op }) =>
            line === method.toUpperCase() + ' ' + base.pathname + path.replace('{id}', ids[op.operationId]) + ' HTTP/1.1');
        assert.ok(route, line);
        const { op } = route;
        const required = ['Host: ' + base.host, 'Authorization: Bearer <access_token>', 'Client-Id: <client_id>'];
        if (['devices', 'commandHistory'].includes(op.operationId)) required.push('Link-Protocol: 6');
        if ((op.security ?? api.security).every(s => s.ControllerToken)) required.push('Link-Controller-Token: <controller_token>');
        if (op.requestBody) required.push('Content-Type: application/json');
        assert.deepEqual(headers.sort(), required.sort(), line);
        const value = body && JSON.parse(body);
        if (op.requestBody) check(op.requestBody.content['application/json'].schema, value);
        else assert.equal(body, undefined);
        bodies.set(op.operationId, value);
    }
    assert.equal(bodies.size, expected.length);
    assert.deepEqual(bodies.get('previewUnlink'), {});
    assert.deepEqual(bodies.get('unlinkDevice'), { confirmation_id: unlink.confirmation_id });
    assert.equal(bodies.get('requestControllerChallenge').target_id, phones.controllers[0].id);
    assert.deepEqual(bodies.get('confirmControllerChallenge'), { code: '012345', controller_token: challenge.controller_token });
    assert.equal(api.paths['/v1/devices/{id}/unlink'].post.responses[204].content, undefined);
    assert.deepEqual(bodies.get('requestAccess'), { ...bodies.get('previewAccess'), controller_token: preview.controller_token });
    assert.equal(bodies.get('sendCommand').device_id, accepted.device_id);
    assert.equal(bodies.get('sendCommand').action, accepted.action);
});

test('Seoul and local interpretation agree on dates, PC proposals and report filters', async () => {
    const local = await SwaggerParser.validate(join(root, 'docs/api/assistant.yaml'), { resolve: { external: false } });
    const route = '/v1/assistant';
    const op = api.paths[route].post;
    const source = local.paths[route].post;
    assert.deepEqual(op.security, [{ Login: [], ClientId: [] }]);
    assert.deepEqual(op.requestBody, source.requestBody);
    const media = op.responses[200].content['application/json'];
    const localSchema = source.responses[200].content['application/json'].schema;
    // Local opt-in responses must not widen the existing public contract.
    assert.deepEqual(localSchema, { oneOf: [...media.schema.oneOf, local.components.schemas.ShotInterpretation, local.components.schemas.SoftwareInterpretation] });
    assert.equal(source.parameters[0].name, 'Link-Shot-Query');
    assert.equal(source.parameters[0].required, false);
    assert.deepEqual(source.parameters[0].schema.enum, ['1', '2']);
    assert.equal(source.parameters[1].name, 'Link-Software-Intent');
    assert.equal(source.parameters[1].required, false);
    assert.deepEqual(source.parameters[1].schema.enum, ['1']);
    assert.deepEqual(op.responses[200].headers, source.responses[200].headers);
    const proposals = media.schema.oneOf.find(v => v.properties.intent?.enum.includes('pc_command'));
    assert.deepEqual([...proposals.properties.args.properties.action.enum].sort(),
        api.components.schemas.Action.enum.filter(action => !action.endsWith('.status')).sort());
    const date = { month: 12, day: 20 };
    const ready = (intent, args) => ({ status: 'ready', intent, args });
    const software = (product, action) => ready('manage_software', { product, action });
    const ask = (missing, args) => ({ status: 'clarify', missing: [missing], args });
    for (const proposal of [
        software('view', 'install'), software('refine_plus', 'update'), software('aimy', 'download'),
        ask('software_product', { action: 'stop' }), ask('software_action', { product: 'refine_plus', actions: ['install', 'update'] }),
    ]) {
        check(localSchema, proposal);
        assert.equal(ajv.validate(media.schema, proposal), false);
    }
    for (const invalid of [
        software('aimy', 'install'), software('gameday', 'update'), software('view', 'start'),
        ready('manage_software', { product: 'view', action: 'install', release_id: 'x' }),
        ask('software_product', { action: 'start', device_id: 'x' }),
        ask('software_action', { product: 'refine', actions: ['stop'] }),
    ]) assert.equal(ajv.validate(localSchema, invalid), false);
    const shots = args => ready('query_shots', args);
    const cases = JSON.parse(await read('crates/server/tests/shot-query-cases.json'));
    for (const { base, valid } of [cases, cases.extended]) {
        for (const patch of valid) {
            const response = shots({ ...base, ...patch });
            check(localSchema, response);
            assert.equal(ajv.validate(media.schema, response), false);
        }
    }
    for (const change of [
        { list: { order_by: 'device_key', direction: 'asc', limit: 1 } },
        { list: { order_by: 'carry', direction: 'desc', limit: 51 } },
        { list: { order_by: 'carry', direction: 'desc', limit: 1 }, group_by: 'club' },
        { ...cases.base, list: { order_by: 'carry', direction: 'desc', limit: 1 } },
        { ratio: { numerator_filters: [] } },
        { ratio: { numerator_filters: [{ field: 'carry', operator: 'gt', value: 20, unit: 'mph' }] } },
    ]) {
        const args = { filters: [], ...change };
        assert.equal(ajv.validate(localSchema, shots({ period_days: 1, ...args })), false);
        assert.equal(ajv.validate(localSchema, { status: 'clarify', missing: ['shot_period'], args }), false);
    }
    const html = await read('docs/integration/shot-query-examples.html');
    const samples = JSON.parse(html.match(/<script id="samples" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    for (const { body, response } of samples.cases) {
        check(source.requestBody.content['application/json'].schema, body);
        check(localSchema, response);
        assert.equal(ajv.validate(media.schema, response), false);
    }
    const example = JSON.parse(blocks(await read('docs/work/024-shot-query.md'), 'json')[0]);
    assert.deepEqual(example, shots(local.components.schemas.ShotQuery.example));
    check(localSchema, example);
    check(localSchema, { status: 'clarify', missing: ['shot_period'], args: cases.base });
    check(localSchema, { status: 'clarify', missing: ['distance_metric'] });
    for (const change of [
        { account_id: 'A' }, { group_by: 'hand' }, { calendar_month: 'current' }, { period_days: 91 },
        { filters: [{ field: 'club', operator: 'eq', value: 'PUTTER' }] },
        { filters: [{ field: 'carry', operator: 'gte', value: 20, unit: 'mph' }] },
        { filters: [{ field: 'ball_flight_type', operator: 'gt', value: 'FADE' }] },
        { filters: [{ field: 'club_path', operator: 'between', value: [0] }] },
        { aggregations: [{ field: 'image_src_path', function: 'count' }] },
    ]) assert.equal(ajv.validate(localSchema, shots({ ...example.args, ...change })), false);
    for (const response of [
        { status: 'clarify', missing: ['report_kind'], args: { date } },
        ready('create_report', { date, club: 'IRON7' }),
        ready('get_report', { date, aggregation: 'average', club: 'all', metric: 'carry' }),
        ready('pc_command', { action: 'view.stop' }),
        ready('get_occupancy', {}),
    ]) {
        check(media.schema, response);
    }
    for (const response of [
        ready('create_report', { date, period_days: 1 }),
        ready('get_report', { date, period_days: 1, aggregation: 'average', club: 'all', metric: 'carry' }),
        ready('create_report', { date: { ...date, month: 13 } }),
        { status: 'clarify', missing: ['report_kind'], args: { date, period_days: 1 } },
        ready('pc_command', { action: 'view.stop', device_id: 'untrusted' }),
        ready('pc_command', { action: 'software.status' }),
        ready('get_occupancy', { players: [] }),
    ]) assert.equal(ajv.validate(media.schema, response), false);
    const mobile = (await read('docs/integration/mobile.md')).split('## 리포트 문장 해석')[1].split('## 게임 실행')[0];
    assert.deepEqual(JSON.parse(blocks(mobile, 'json')[0]), media.examples.average.value);
    assert.match(await file('mobile.html'), /href="http\.html\?op=interpret"/);
    assert.equal(ajv.validate(op.requestBody.content['application/json'].schema,
        { message: '평균', time_zone: 'Asia/Seoul', shots: [] }), false);
    assert.equal(ajv.validate(media.schema, { status: 'ready', intent: 'create_report', args: { period_days: 91 } }), false);
    assert.equal(ajv.validate(media.schema, { status: 'unsupported', args: {} }), false);
    assert.doesNotMatch(JSON.stringify(spec), /report-jobs|LINK_REPORT_/);
});

test('DEV chat and report jobs expose only the documented methods and paths on shared', async () => {
    const proxy = (await read('deploy/shared/routes.caddy')).split('            @chatPost {')[1].split('@shared path')[0];
    const allowed = [...proxy.matchAll(/method (GET|POST|PUT)\s+path_regexp (\S+)/g)]
        .map(([, verb, pattern]) => [verb.toLowerCase(), new RegExp(pattern)]);
    const uuid = '00000000-0000-4000-8000-000000000001';
    const operations = [];
    for (const name of ['chat-sync', 'report-relay']) {
        const trial = await SwaggerParser.validate(join(root, 'docs/api/' + name + '.yaml'), { resolve: { external: false } });
        assert.ok(trial.servers.some(server => server.url === spec.servers[0].url));
        assert.deepEqual(trial.security, api.security);
        for (const [path, methods] of Object.entries(trial.paths)) {
            assert.ok(!api.paths[path]);
            const concrete = path.replace(/\{(id|key)\}/, uuid).replace('{file_id}', '0');
            assert.deepEqual(allowed.filter(([, re]) => re.test(concrete)).map(([verb]) => verb).sort(), Object.keys(methods).sort());
            for (const method of Object.keys(methods)) operations.push(method + ' ' + path);
        }
    }
    const rust = [];
    for (const file of ['chats', 'chats/requests', 'reports']) {
        const source = await read('crates/server/src/store/' + file + '.rs');
        for (const [, path, handlers] of source.matchAll(/\.route\(\s*"(\/v1\/[^"]+)",\s*limits\.route\(\s*Group::\w+,\s*([^\n]+)/g)) {
            for (const [, verb] of handlers.matchAll(/(get|post|put)\(/g)) {
                for (const action of path.includes('{action}') ? ['stop', 'resume', 'finish'] : ['']) {
                    rust.push(verb + ' ' + path.replace('{action}', action));
                }
            }
        }
    }
    assert.deepEqual(operations.sort(), rust.sort());
    for (const path of ['/v1/commands', '/v1/devices', '/v1/report-jobs/bad-id/resume', `/v1/report-jobs/${uuid}/delete`, '/v1/report-jobs/']) {
        assert.ok(allowed.every(([, re]) => !re.test(path)), path);
    }
    assert.match(proxy, /handle @reportCreate\s*\{\s*request_body\s*\{\s*max_size 2097152/);
    assert.match(proxy, /handle @reportFile\s*\{\s*request_body\s*\{\s*max_size 5120000/);
});

test('the mobile guide renders the shared chat and report contracts with usable examples', async () => {
    const html = await file('mobile.html');
    const fields = new Map([...html.matchAll(/<details class="schema"><summary><code>([^<]+)<\/code>[^<]+<\/summary><pre><code>([\s\S]*?)<\/code><\/pre><\/details>/g)]
        .map(([, route, yaml]) => [route, parse(yaml.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'))]));
    assert.equal(fields.size, 12);
    assert.match(html, /href="mobile.html#power-u-생성과-첨부"[^>]*report_media/);
    assert.ok(html.includes('id="power-u-결과-조회"'));
    assert.ok(html.includes('report_media=true'));
    assert.doesNotMatch(html, /서울 미배포|추가 생성 배포본은 측정값만/);
    for (const name of ['chat-sync', 'report-relay']) {
        const doc = await SwaggerParser.validate(join(root, 'docs/api/' + name + '.yaml'), { resolve: { external: false } });
        for (const [path, methods] of Object.entries(doc.paths)) {
            for (const [method, op] of Object.entries(methods)) {
                const route = method.toUpperCase() + ' ' + path;
                const type = method === 'put' ? 'application/octet-stream' : 'application/json';
                assert.deepEqual(fields.get(route)?.request, op.requestBody?.content[type].schema, route);
                const success = op.responses[route === 'POST /v1/report-jobs' ? 202 : 200];
                assert.deepEqual(fields.get(route)?.response, success.content['application/json'].schema, route);
            }
        }
    }
    assert.doesNotMatch(html, /link-schema:|\/shared\/027|LINK_REPORT_KEY_FILE|LINK_REPORT_LIVE/);
    const guide = (await read('docs/integration/mobile.md')).split('## 게임 다운로드와 설치')[1];
    const [batch, chat, request, report] = blocks(guide, 'json').map(JSON.parse);
    assert.equal(batch.action, 'enqueue');
    assert.equal(batch.items[0].action, 'start');
    assert.match(guide, /gameday-update\?catalog=true/);
    assert.ok(guide.includes('Link-Download-Queue') && guide.includes('Link-Permission-Revision'));
    check(fields.get('POST /v1/chats/sync').request, chat);
    check(fields.get('POST /v1/report-requests').request, request);
    const input = fields.get('POST /v1/report-jobs').request;
    check(input, report);
    const { user_name, user_hand, user_gender, ...withoutPlayer } = report;
    assert.deepEqual([user_name, user_hand, user_gender], ['김하늘', 'L', 'F']);
    check(input, withoutPlayer);
    check(input, { ...withoutPlayer, user_gender: 'N' });
    for (const bad of [{ user_name: '  ' }, { user_name: 'A\nB' }, { user_name: 'a'.repeat(256) },
        { user_hand: 'left' }, { user_gender: null }, { user_gender: 'X' }]) {
        assert.equal(ajv.validate(input, { ...report, ...bad }), false);
    }
    const shot = report.sessions[0].shots[0];
    assert.equal(shot.client_session_id, report.sessions[0].client_session_id);
    const schema = input.properties.sessions.items.properties.shots.items;
    assert.equal(schema.required.length, 23);
    for (const key of ['clubId', 'ballSpeed', 'session_id', 'descent_angle']) {
        assert.equal(ajv.validate(schema, { ...shot, [key]: 'unexpected' }), false);
    }
    const part = { endpoint: 'images/mini', field: 'sideview00', sha256: 'a'.repeat(64) };
    check(schema, { ...shot, media: { files: [part] } });
    assert.equal(ajv.validate(schema, { ...shot, media: { files: [{ ...part, field: 'topview00' }] } }), false);
    assert.equal(request.chat_id, chat.changes[0].chat_id);
    assert.equal(request.turn_id, chat.changes[0].turn_id);
    assert.ok(guide.includes('trial_creation') && guide.includes('disabled') && guide.includes('available'));
});

test('only game actions accept a revision, v8 stops require it and occupancy contains display names only', () => {
    const { Submission, SoftwareReport } = api.components.schemas;
    const stop = api.paths['/v1/commands'].post.requestBody.content['application/json'].examples.stopGame.value;
    check(Submission, stop);
    check(Submission, { ...stop, action: 'view.start', args: {} });
    check(Submission, { ...stop, action: 'view.start' });
    for (const invalid of [{ action: 'launcher.exit' }, { action: 'software.status' }, { args: {} }, { args: { ...stop.args, force: true } }])
        assert.equal(ajv.validate(Submission, { ...stop, ...invalid }), false);
    const occupancy = SoftwareReport.properties.occupancy;
    const busy = { state: 'busy', product: 'view', players: ['Player'], stoppable: true };
    for (const sample of [{ state: 'free' }, { state: 'unknown' }, busy, { ...busy, product: null, players: [], stoppable: false }])
        check(occupancy, sample);
    for (const invalid of [{ state: 'free' }, { email: 'not allowed' }, { players: ['player@example.com'] },
        { players: ['    '] }, { product: null, players: [] }, { product: null, stoppable: false }])
        assert.equal(ajv.validate(occupancy, { ...busy, ...invalid }), false);
});

test('Seoul advertises v7 for Owner starts, exposes valid examples and keeps OTP changes disabled', async () => {
    const post = api.paths['/v1/commands'].post;
    const plan = post['x-game-start'];
    const mobile = (await read('docs/integration/mobile.md')).split('## 게임 실행 v7 API')[1];
    const negotiation = api.paths['/v1/devices'].get.responses[200].headers['Link-Protocol'];
    assert.deepEqual(negotiation.schema.enum, ['7', '8']);
    assert.equal(plan['x-seoul-enabled'], true);
    assert.equal(plan.enabledByDefault, false);
    assert.equal(plan.protocol, 7);
    assert.equal(plan.role, 'owner');
    assert.deepEqual(Object.keys(plan.actions), ['gameday.start', 'view.start', 'refine_plus.start', 'aimy.start']);
    for (const [action, outcomes] of Object.entries(plan.actions)) {
        assert.ok(post.description.includes(action) && mobile.includes(action));
        for (const result of Object.values(outcomes)) {
            assert.ok(mobile.includes(result));
            check(api.components.schemas.Outcome, result);
        }
        check(api.components.schemas.Submission, { ...plan.request, action });
        check(plan.submission, { ...plan.request, action });
        assert.equal(ajv.validate(plan.submission, { ...plan.request, action, args: { path: 'other' } }), false);
    }
    for (const result of [...plan.failed, ...plan.unknown, ...plan.expired]) check(api.components.schemas.Outcome, result);
    const [headers, request] = blocks(mobile, 'http')[0].replaceAll('\r\n', '\n').split('\n\n');
    assert.ok(headers.startsWith('POST /shared/v1/commands HTTP/1.1'));
    assert.ok(headers.split('\n').includes('Host: ' + new URL(spec.servers[0].url).host));
    for (const header of ['Authorization: Bearer ', 'Client-Id: ', 'Link-Controller-Token: ', 'Link-Protocol: 7']) assert.ok(headers.includes(header));
    assert.deepEqual(JSON.parse(request), plan.request);
    assert.deepEqual(post.requestBody.content['application/json'].examples.game.value, plan.request);
    const [accepted, success, failure] = blocks(mobile, 'json').map(JSON.parse);
    for (const cmd of [accepted, success, failure]) check(api.components.schemas.Command, cmd);
    assert.deepEqual(accepted, plan.accepted);
    assert.equal(accepted.action, plan.request.action);
    assert.equal(accepted.start_by_ms - accepted.created_at_ms, 30000);
    assert.equal(success.outcome, plan.actions[accepted.action].running);
    assert.ok(plan.failed.includes(failure.outcome));
    for (const cmd of [success, failure]) assert.equal(cmd.id, accepted.id);
    assert.equal(requests.filter(r => r.op['x-seoul-enabled'] === false && r.path.includes('/challenges')).length, 4);
    assert.equal(api.paths['/v1/controllers'].get.responses[200].content['application/json'].example.otp_available, false);
});

test('controller OTP examples exclude client-selected recipients, retargeting and invalid codes', async () => {
    const { ControllerOperation, ControllerConfirmation, ControllerChallenge } = api.components.schemas;
    const { examples } = api.paths['/v1/controllers/challenges'].post.requestBody.content['application/json'];
    const mobile = await read('docs/integration/mobile.md');
    for (const { value } of Object.values(examples)) {
        assert.ok(mobile.includes(JSON.stringify(value)));
        assert.equal(ajv.validate(ControllerOperation, { ...value, email: 'unverified@example.org' }), false);
        assert.equal(ajv.validate(ControllerConfirmation, { code: '123456', ...value }), false);
    }
    assert.equal(ajv.validate(ControllerOperation, { purpose: 'replace', name: 'Phone' }), false);
    assert.equal(ajv.validate(ControllerOperation, { ...examples.replace.value, purpose: 'unlink' }), false);
    for (const code of [123456, '12345', '12345x']) assert.equal(ajv.validate(ControllerConfirmation, { code }), false);
    const issued = api.paths['/v1/controllers/challenges'].post.responses[200].content['application/json'].example;
    assert.equal(ajv.validate(ControllerChallenge, { ...issued, code: '123456' }), false);
});

test('examples validate against the schemas, including nulls and exclusive credentials', async () => {
    for (const { op } of requests) {
        for (const part of [op.requestBody, ...Object.values(op.responses)]) {
            for (const media of Object.values(part?.content || {})) {
                if ('example' in media) check(media.schema, media.example);
                for (const { value } of Object.values(media.examples || {})) check(media.schema, value);
            }
        }
    }
    for (const schema of Object.values(api.components.schemas)) {
        if ('example' in schema) check(schema, schema.example);
    }
    const { Snapshot, Submission, AccessSubmission, SharedQr, ControllerToken } = api.components.schemas;
    const mobile = blocks(await read('docs/integration/mobile.md'), 'json').map(JSON.parse).find(m => m.recent_commands?.length);
    check(Snapshot, mobile);
    const [finished, observation] = blocks(await read('docs/integration/launcher.md'), 'json').map(JSON.parse);
    const cmd = mobile.recent_commands[0];
    assert.deepEqual(api.paths['/v1/commands/{id}'].get.responses[200].content['application/json'].example, cmd);
    assert.equal(cmd.device_id, mobile.devices[0].id);
    assert.equal(finished.command_id, cmd.id);
    assert.deepEqual(finished.result, { kind: cmd.outcome, observed_at_ms: cmd.observed_at_ms });
    assert.deepEqual(observation, { type: 'monitor_status', ...mobile.devices[0].monitor });
    const ws = await read('docs/api/websocket.md');
    const sample = blocks(ws, 'json').map(JSON.parse);
    check(Snapshot, sample.find(value => value.devices));
    assert.deepEqual(sample.find(value => value.type === 'hello'), { type: 'hello', version: 4, mode: 'launcher' });
    const [states, frames] = blocks(ws, 'jsonl').map(block => block.split(/\r?\n/).map(JSON.parse));
    assert.deepEqual(states[0], { type: 'launcher_status', ...sample.find(value => value.devices).devices[0].launcher });
    assert.deepEqual(states[1], observation);
    assert.deepEqual(frames.map(f => f.type), ['offer', 'received', 'start', 'started', 'finished', 'result_ack']);
    assert.ok(frames.every(frame => frame.command_id === cmd.id));
    assert.deepEqual(frames.at(-2), finished);
    const access = { qr: SharedQr.example, controller_token: ControllerToken.example };
    check(AccessSubmission, access);
    assert.equal(ajv.validate(AccessSubmission, { ...access, agent_token: ControllerToken.example }), false);
    assert.equal(ajv.validate(AccessSubmission, { ...access, qr: access.qr.replace('v2:', 'v1:') }), false);
    const request = { device_id: cmd.device_id, action: cmd.action, args: {}, request_key: Submission.properties.request_key.example };
    check(Submission, request);
    const example = (await file('flows.html')).match(/POST \/shared\/v1\/commands[\s\S]*?(\{[^<]+\})<\/code>/)[1];
    assert.deepEqual(JSON.parse(example), request);
    assert.equal(ajv.validate(Submission, { ...request, args: { extra: true } }), false);
});

test('all pages, section anchors and operation links stay inside the static bundle', async () => {
    assert.deepEqual((await readdir(output)).sort(), [...assets].sort());
    for (const page of assets.filter(name => name.endsWith('.html'))) {
        const html = await file(page);
        assert.deepEqual([...html.matchAll(/<a class="guide"[^>]+>([^<]+)<\/a>/g)].map(m => m[1]),
            ['시작하기', '시스템 구조', '모바일 연동', 'Windows 연동', '기기 등록', '권한 관리', '원격 제어',
                '게임 다운로드와 설치', '문장 해석과 연습 기록', '대화 동기화', '휴대폰 간 리포트 요청', 'Power-U 생성·첨부·조회',
                'Swagger', 'WebSocket', '문제 해결']);
        assert.doesNotMatch(html, /\/pilot|시험 계정|USB|first-pc|gameday\.status|createSharedTestClient/i);
        assert.ok(html.includes(spec.info['x-seoul-status']));
        assert.doesNotMatch(html, /서울 미지원|격리 v7|v7 전용 · 서울|게임 실행은 비활성|서울은 조회까지만|link-test\.example\.invalid/);
        if (page === 'flows.html') {
            for (const action of Object.keys(api.paths['/v1/commands'].post['x-game-start'].actions)) {
                assert.ok(html.includes('<code>' + action + '</code>'));
            }
        }
        assert.doesNotMatch(html, /[A-Z]:\\work\\|file:\/\/|accounts\.txt|\.env\b|BEGIN PRIVATE KEY/i);
        for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
            const url = new URL(link, 'https://local.invalid/docs/' + page);
            assert.equal(url.origin, 'https://local.invalid');
            const target = url.pathname.slice('/docs/'.length);
            assert.ok(assets.includes(target), page + ' ' + link);
            if (url.hash) assert.ok((await file(target)).includes('id="' + decodeURIComponent(url.hash.slice(1)) + '"'), link);
            if (url.searchParams.has('op')) assert.ok(requests.some(r => r.op.operationId === url.searchParams.get('op')), link);
            if (url.searchParams.has('group')) assert.ok(spec.tags.some(t => t.name === url.searchParams.get('group')), link);
        }
    }
});

test('each direct URL passes only its own operation to read-only Swagger UI', async () => {
    const script = await file('http.js');
    for (const { path, method, op } of requests) {
        let options;
        const header = {};
        const document = { createElement: () => ({}), querySelector: () => ({ before: p => Object.assign(header, p) }) };
        runInNewContext(script, {
            window: { linkSpec: spec }, document, URLSearchParams,
            location: { search: '?op=' + op.operationId },
            SwaggerUIBundle: config => { options = config; },
        });
        assert.deepEqual(Object.keys(options.spec.paths), [path]);
        assert.deepEqual(Object.keys(options.spec.paths[path]), [method]);
        assert.equal(options.spec.paths[path][method].operationId, op.operationId);
        assert.equal(options.supportedSubmitMethods.length, 0);
        assert.equal(options.validatorUrl, null);
        assert.equal(header.textContent.includes('Link-Controller-Token'), !!op.security?.some(s => s.ControllerToken));
        assert.equal(header.textContent.includes('<agent_token>'), !!op.security?.some(s => s.Agent));
        assert.equal(header.textContent.includes('LinkSetup <pc_key>'), !!op.security?.some(s => s.Setup));
    }
});

test('preview serves only documented files and refuses control requests', async t => {
    const server = docsServer(output);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const path of ['/docs/', '/docs/http.html?op=sendCommand', '/docs/websocket.html', '/docs/openapi.json']) {
        const response = await fetch(origin + path);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-security-policy'), /connect-src 'none'/);
        await response.text();
    }
    for (const path of ['/docs/.env', '/docs/%2e%2e%2f.env', '/v1/devices', '/docs/README.md']) {
        assert.equal((await fetch(origin + path)).status, 404);
    }
    assert.equal((await fetch(origin + '/v1/commands', { method: 'POST' })).status, 405);
});
