// Disposable admin credentials for the loopback PC and emulator checks only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { scratch, waitFor } from '../processes.mjs';
import { otp } from './admin-web.mjs';

export async function permissionAdmin() {
    const name = 'policy-test', password = randomBytes(12).toString('hex');
    const file = join(scratch, 'link.sqlite3.admin-web');
    const registry = join(scratch, 'admins.json'), config = join(scratch, 'web.json');
    const alias = join(scratch, 'alias.key'), key = join(scratch, 'web.key');
    const id = randomUUID(), salt = randomBytes(16);
    await writeFile(alias, randomBytes(32).toString('hex'));
    await writeFile(key, randomBytes(32).toString('hex'));
    await writeFile(registry, JSON.stringify([{name, grant_id:id, scope:'link-shared'}]));
    await writeFile(config, JSON.stringify({origin:'https://127.0.0.1',addresses:['127.0.0.1'],key_file:key}));
    const source = join(scratch, 'mock-admin.sqlite3');
    const db = new DatabaseSync(source);
    db.exec('CREATE TABLE admin_passwords(grant_id TEXT,salt BLOB,verifier BLOB,failures INTEGER,blocked_until_ms INTEGER)');
    db.prepare('INSERT INTO admin_passwords VALUES(?,?,?,0,0)').run(id,salt,pbkdf2Sync(password,salt,600000,32,'sha256'));
    db.close();
    execFileSync(process.platform === 'win32' ? 'python' : 'python3',
        ['-I',fileURLToPath(new URL('../../deploy/shared/admin_web.py',import.meta.url)), '--source',source,
            '--registry',registry,'--config',config,'--destination',file,'--first-id',id],{windowsHide:true});
    let base, secret, session;
    function nextCode() {
        // Multiple operations in the same TOTP interval on this disposable fixture.
        const db = new DatabaseSync(file);
        try { db.prepare('UPDATE admins SET last_step=-1 WHERE name=?').run(name); }
        finally { db.close(); }
        return otp(secret);
    }
    async function call(path, body, method = body ? 'POST' : 'GET') {
        const response = await fetch(base + path, { method, headers: {
            ...(session && { Authorization: 'LinkAdmin ' + session }),
            ...(body && { Origin:base,'Content-Type':'application/json' }),
        }, body: JSON.stringify(body) });
        assert.equal(response.status,200,path + ' ' + response.status);
        return response.json();
    }
    const read = () => call('/permission-policy');
    return {
        env: {LINK_ADMIN_PORT:'0',LINK_ADMIN_MODE:'seoul-web',LINK_ADMIN_WEB_CONFIG:config, LINK_ADMIN_ALIAS_KEY_FILE:alias},
        read,
        async connect(proc) {
            base = await waitFor(()=>proc.output.text.match(/Link admin listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1],'local policy admin');
            session = undefined;
            const login = await call('/login',{name,password});
            secret ??= login.secret;
            const user = await call(login.secret ? '/enrollment/finish' : '/login/otp', {challenge:login.challenge,code:nextCode()});
            assert.equal(user.role,'super');
            session = user.session;
        },
        async change(rules, account) {
            const {policy} = await read();
            policy.account = account ?? policy.account;
            Object.assign(policy.rules, rules);
            await call('/permission-policy',{policy,reason:'access_review',request_id:randomUUID(),code:nextCode()},'PUT');
            const saved = await read();
            assert.equal(saved.policy.version,policy.version+1);
            assert.deepEqual(saved.history[0].current,saved.policy);
            return saved;
        },
    };
}
