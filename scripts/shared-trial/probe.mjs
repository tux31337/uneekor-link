import { readFile } from 'node:fs/promises';
import { createSharedTestClient } from './sdk/src/index.ts';

try {
    if (process.argv.length !== 3) throw Error('Expected a test session file path');
    const origin = (await readFile(new URL('origin.txt', import.meta.url), 'utf8')).trim();
    const session = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const client = createSharedTestClient(origin, session);
    const result = await client.devices();
    console.log('HTTPS OK · devices', result.devices.length);
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { unsubscribe(); reject(Error('WSS timeout')); }, 15000);
        const unsubscribe = client.subscribe(snapshot => {
            clearTimeout(timer);
            unsubscribe();
            console.log('WSS OK · devices', snapshot.devices.length);
            resolve();
        });
    });
} catch (error) {
    console.error('Check the test session, HTTPS and WSS.', error.status ?? '', error.code ?? '');
    process.exitCode = 1;
}
