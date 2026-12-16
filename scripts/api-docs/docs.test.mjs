import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { after, test } from 'node:test';
import Ajv from 'ajv';
import SwaggerParser from '@apidevtools/swagger-parser';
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

test('HTTP operations and both WebSocket URLs match the server router', async () => {
    const rust = await read('crates/server/src/main.rs') + await read('crates/server/src/first_pc.rs')
        + await read('crates/server/src/shared_pc.rs');
    const routes = [...rust.matchAll(/\.route\(\s*"([^"]+)",\s*(?:limits.route\(Group::\w+,\s*)?(get|post|delete)\(/g)]
        .map(([, path, method]) => method + ' ' + path);
    const ws = await read('docs/api/websocket.md');
    const sockets = [...ws.matchAll(/`WSS (\/[^`]+)`/g)].map(m => 'get ' + m[1]);
    assert.deepEqual([...requests.map(r => r.method + ' ' + r.path), ...sockets].sort(), routes.sort());
    assert.equal(new Set(requests.map(r => r.op.operationId)).size, requests.length);
    assert.ok(api.paths['/v1/commands'].post.security.some(s => s.ControllerToken && s.Login && s.ClientId));
    assert.equal(api.components.securitySchemes.ControllerToken.name, 'Link-Controller-Token');
});

test('command enums match the public client', async () => {
    const ts = await read('packages/mobile-client/src/index.ts');
    for (const name of ['Action', 'CommandState', 'Outcome']) {
        const type = ts.split('export type ' + name + ' = ')[1].split(';')[0];
        const values = [...type.matchAll(/'([^']+)'/g)].map(m => m[1]);
        assert.deepEqual(api.components.schemas[name].enum.filter(x => x !== null).sort(), values.sort());
    }
    const states = ts.split('const monitorStates = [')[1].split(']')[0];
    assert.deepEqual(api.components.schemas.Monitor.properties.state.enum, [...states.matchAll(/'([^']+)'/g)].map(m => m[1]));
});

test('examples validate against the schemas, including nulls and exclusive credentials', async () => {
    const ajv = new Ajv({ strict: false, formats: {
        uuid: /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i, int64: true,
    } });
    const check = (schema, value) => assert.ok(ajv.validate(schema, value), ajv.errorsText());
    for (const { op } of requests) {
        for (const part of [op.requestBody, ...Object.values(op.responses)]) {
            for (const media of Object.values(part?.content || {})) {
                if ('example' in media) check(media.schema, media.example);
                for (const { value } of Object.values(media.examples || {})) check(media.schema, value);
            }
        }
    }
    const { Snapshot, Submission } = api.components.schemas;
    const mobile = JSON.parse(blocks(await read('docs/integration/mobile.md'), 'json')[0]);
    check(Snapshot, mobile);
    const [finished, observation] = blocks(await read('docs/integration/launcher.md'), 'json').map(JSON.parse);
    const cmd = mobile.recent_commands[0];
    assert.equal(cmd.device_id, mobile.devices[0].id);
    assert.equal(finished.command_id, cmd.id);
    assert.deepEqual(finished.result, { kind: cmd.outcome, observed_at_ms: cmd.observed_at_ms });
    assert.deepEqual(observation, { type: 'monitor_status', ...mobile.devices[0].monitor });
    const ws = await read('docs/api/websocket.md');
    const sample = blocks(ws, 'json').map(JSON.parse);
    check(Snapshot, sample.find(value => value.devices));
    const frames = blocks(ws, 'jsonl')[0].split(/\r?\n/).map(JSON.parse);
    assert.deepEqual(frames.map(f => f.type), ['offer', 'received', 'start', 'started', 'finished', 'result_ack']);
    assert.ok(frames.every(frame => frame.command_id === cmd.id));
    assert.deepEqual(frames.at(-2), finished);
    const status = api.paths['/v1/first-pc/status'].post.requestBody.content['application/json'];
    assert.equal(ajv.validate(status.schema, { ...status.examples.mobile.value, ...status.examples.launcher.value }), false);
    const request = { device_id: cmd.device_id, action: cmd.action, args: {}, request_key: Submission.properties.request_key.example };
    check(Submission, request);
    assert.equal(ajv.validate(Submission, { ...request, args: { extra: true } }), false);
});

test('all pages, section anchors and operation links stay inside the static bundle', async () => {
    assert.deepEqual((await readdir(output)).sort(), [...assets].sort());
    for (const page of assets.filter(name => name.endsWith('.html'))) {
        const html = await file(page);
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
