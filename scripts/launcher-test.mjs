import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createLinkClient, LinkHttpError } from '../packages/mobile-client/src/index.ts';

const usage = 'node scripts/launcher-test.mjs list | approve <name> <code> | open <device-id> [request-key] | result <command-id>';

export async function run(client, [operation, ...args], log = console.log) {
    const [id, value] = args;
    if (operation === 'list' && !args.length) {
        log((await client.devices()).devices);
    } else if (operation === 'approve' && args.length === 2 && id && /^[A-F0-9]{12}$/.test(value)) {
        log(await client.approvePairing(id, value));
    } else if (operation === 'result' && args.length === 1 && id) {
        log(await client.command(id));
    } else if (operation === 'open' && id && args.length <= 2) {
        const key = value ?? randomUUID();
        // The POST may have been accepted even if its response never arrives.
        log({ device_id: id, request_key: key });
        let command = await client.openLauncher(id, key);
        log(command);
        for (let i = 0; i < 15 && ['accepted', 'delivered', 'running'].includes(command.state); i++) {
            await delay(1000);
            const next = await client.command(command.id);
            if (next.state !== command.state) log(next);
            command = next;
        }
        if (command.state !== 'succeeded') {
            throw new Error(`State ${command.state}. Check again with: node scripts/launcher-test.mjs result ${command.id}`);
        }
    } else {
        throw new Error(usage);
    }
}

if (import.meta.main) {
    try {
        const { LINK_ORIGIN: origin, LINK_ACCESS_TOKEN: access_token, LINK_CLIENT_ID: client_id } = process.env;
        if (!origin?.startsWith('https://') || !access_token || !client_id) {
            throw new Error('Set LINK_ORIGIN (HTTPS), LINK_ACCESS_TOKEN and LINK_CLIENT_ID for the test account.');
        }
        const client = createLinkClient(origin, () => ({ access_token, client_id }));
        await run(client, process.argv.slice(2));
    } catch (error) {
        if (error instanceof LinkHttpError) {
            console.error(error.status, error.code, error.retryAfterSeconds ? `Retry after ${error.retryAfterSeconds}s` : '');
        } else {
            console.error(error.message);
        }
        process.exitCode = 1;
    }
}
