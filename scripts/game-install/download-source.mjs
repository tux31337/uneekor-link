import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

// Only the two signed test fixtures can be served. Neither the URL nor the fault
// injection controls are part of the Owner API or the launcher WebView.
export async function downloadSource(kit, mode) {
    const requests = [];
    let files, step, held, failure;
    // Freeze the fixture bytes when launching the matching WPF build. A later build
    // in the same output directory must not switch publishers mid-session.
    const releases = new Map();
    for (const number of [1, 2]) {
        const load = ext => readFile(join(kit, 'probe' + number + ext));
        releases.set(number, { installer: await load('.exe'), data: await load('.dat') });
    }
    const server = createServer((req, res) => {
        try {
            assert.equal(req.method, 'GET');
            assert.ok(files && ['/installer', '/data'].includes(req.url));
            const name = req.url.slice(1);
            const file = files[name];
            const tag = '"' + (name === 'installer' ? 'probe-' : 'payload-') + step + '"';
            assert.equal(req.headers['if-range'], tag);
            const offset = Number(/^bytes=(\d+)-/.exec(req.headers.range)?.[1]);
            assert.ok(offset >= 0 && offset < file.length);
            assert.equal(req.headers.range, 'bytes=' + offset + '-' + (file.length - 1));
            const record = { step, name, offset, end: file.length - 1, etag: tag, sent: 0 };
            requests.push(record);
            res.writeHead(206, {
                ETag: tag, Connection: 'close', 'Content-Length': file.length - offset,
                'Content-Range': 'bytes ' + offset + '-' + (file.length - 1) + '/' + file.length,
            });
            const send = end => {
                res.write(file.subarray(offset + record.sent, end));
                record.sent = end - offset;
            };
            if (name === 'data' && mode === 'transfer' && offset === 0) {
                send(4);
                res.end(); // Deliberately shorter than Content-Length.
                return;
            }
            if (name === 'installer' || offset > 0) {
                send(Math.min(file.length, offset + (name === 'installer' ? 2048 : 4)));
                const gate = { res, finish() { send(file.length); res.end(); } };
                held = gate;
                res.on('close', () => { if (held === gate) held = undefined; });
                return;
            }
            send(file.length);
            res.end();
        } catch (error) {
            failure = error;
            res.destroy();
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return {
        port: String(server.address().port), requests,
        begin(number) {
            step = number;
            files = releases.get(number);
            assert.ok(files && releases.delete(number));
            if (mode === 'corrupt') files.data[0] ^= 1;
            return files;
        },
        release() {
            if (failure) throw failure;
            assert.ok(held && !held.res.destroyed, 'Expected an open, partially received HTTP response');
            held.finish();
            held = undefined;
        },
        get pending() { return !!held; },
        offline() {
            if (failure) throw failure;
            assert.equal(held, undefined);
            files = undefined;
        },
        async [Symbol.asyncDispose]() {
            server.closeAllConnections();
            await server[Symbol.asyncDispose]();
            if (failure) throw failure;
        },
    };
}
