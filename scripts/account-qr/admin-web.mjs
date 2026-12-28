import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { publicKey } from '../sign-agent-catalog.mjs';
import { makePackage } from '../package-agent.mjs';
import { generateKeyPairSync, createHmac, createHash, pbkdf2Sync, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import net from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { listen, startProxy } from '../local-tls.mjs';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { once } from 'node:events';
import { agentSocket, pcRequest } from './shared-pc.mjs';
import { launch, scratch, stop, waitFor } from '../processes.mjs';

export function otp(secret, offset = 0) {
    const bits = [...secret].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
    const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b,2)));
    const step = Buffer.alloc(8);
    step.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000) + offset));
    const hash = createHmac('sha1',key).update(step).digest();
    return String((hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1000000).padStart(6,'0');
}

async function freePort() {
    const server = net.createServer();
    const port = await listen(server);
    await new Promise(resolve => server.close(resolve));
    return port;
}
const files = name => fileURLToPath(new URL('../../deploy/shared/' + name, import.meta.url));

async function proxy(base, port, allowed, expected=403) {
    const origin = 'https://127.0.0.1:' + port;
    const config = await readFile(files('admin-web.caddy'), 'utf8');
    const routes = config.replaceAll('127.0.0.1:18790', new URL(base).host);
    const file = 'Caddyfile-' + port;
    await writeFile(join(scratch, file), `{
    admin off
    auto_https off
    persist_config off
}
${origin} {
    bind 127.0.0.1
    tls test.pem test.key
    route {
        ${routes}
        respond 404
    }
}`);
    const proc = launch('caddy',['run','--adapter','caddyfile','--config',file],{
        ADMIN_HOST:'127.0.0.1', ADMIN_OFFICE:allowed ? '127.0.0.1' : '192.0.2.1', ADMIN_DEPLOYMENT:'192.0.2.2',
        APPDATA:scratch, XDG_DATA_HOME:scratch, XDG_CONFIG_HOME:scratch,
    }, process.env.CADDY ?? 'caddy');
    await waitFor(async () => {
        if (proc.child.exitCode !== null) throw new Error(proc.output.text);
        return (await fetch(origin+'/admin/').catch(()=>null))?.status === expected;
    }, 'admin path '+expected);
    return {child:proc.child, origin};
}

export async function checkWeb({mode,start,configure,database,makeKey,app:mobile,other}) {
    const primary = database + '.web-test', path = primary + '.admin-web';
    const config = join(scratch, 'web.json'), key = await makeKey('web.key');
    const port = await freePort();
    const origin = 'https://127.0.0.1:' + port;
    await writeFile(config, JSON.stringify({origin, addresses:['127.0.0.1','192.0.2.2'],key_file:key.file}));
    const name = 'web-owner', password = randomBytes(6).toString('hex'), id = randomUUID();
    const grant = {name,grant_id:id,scope:'link-shared',invite_sha256:randomBytes(32).toString('hex'),expires_ms:0};
    await configure([grant]);
    const source = primary + '.admin-access';
    const old = new DatabaseSync(source);
    old.exec('CREATE TABLE admin_passwords(grant_id TEXT,salt BLOB,verifier BLOB,failures INTEGER,blocked_until_ms INTEGER)');
    for (const gid of [randomUUID(),id]) {
        const salt = randomBytes(16);
        old.prepare('INSERT INTO admin_passwords VALUES(?,?,?,0,0)').run(gid,salt,pbkdf2Sync(password,salt,600000,32,'sha256'));
    }
    old.close();
    function migrate() {
        execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I',files('admin_web.py'),'--source',source,
            '--registry',mode.LINK_ADMIN_READERS,'--config',config,'--destination',path,'--first-id',id], {windowsHide:true});
    }
    migrate();
    migrate();
    const db = new DatabaseSync(path);
    const options = {LINK_SERVER_DB:primary,LINK_ADMIN_MODE:'seoul-web',LINK_ADMIN_WEB_CONFIG:config,
        LINK_ADMIN_PORT:'0',LINK_ADMIN_ALIAS_KEY_FILE:mode.LINK_ADMIN_ALIAS_KEY_FILE};
    await start({...options,LINK_ADMIN_READERS:mode.LINK_ADMIN_READERS},true);
    await start({...options,LINK_ADMIN_WEB_POLICY:'unknown'},true);
    await start({...mode,LINK_ADMIN_WEB_POLICY:'development'},true);
    const accounts = createHash('sha256').update('account:one').digest();
    const dev = {...options,LINK_ADMIN_WEB_POLICY:'development',LINK_CHAT_SYNC:'1',LINK_REPORT_REQUESTS:'1',
        LINK_CHAT_ACCOUNTS_FILE:primary+'.accounts',LINK_REPORT_KEY_FILE:(await makeKey('mock-report.key')).file,
        LINK_REPORT_LIVE:'1'};
    await writeFile(dev.LINK_CHAT_ACCOUNTS_FILE,accounts);
    let proc = await start(dev);
    const url = () => proc.output.text.match(/Link admin listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
    try {
        const bootstrap = await fetch(url()+'/login',{method:'POST',headers:{Origin:url(),'Content-Type':'application/json'},
            body:JSON.stringify({name,password})});
        assert.equal(bootstrap.status,200);
        const result = await bootstrap.json();
        assert.ok(result.challenge && result.qr && !result.session);
    } finally {
        await stop(proc.child);
    }
    proc = await start(options);
    const app = proc.output.text.match(/Link server listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
    const base = url(), web = origin + '/admin';
    const yes = await proxy(base,port,true), no = await proxy(base,await freePort(),false);
    const call = async (path,status=200,body,session,via=web,method=body?'POST':'GET') => {
        const result = await fetch(via+path,{method,headers:{
            ...(session && {Authorization:'LinkAdmin '+session}),
            ...(body && {'Content-Type':'application/json',Origin:new URL(via).origin}),
        },body:JSON.stringify(body),redirect:'manual'});
        assert.equal(result.status,status,method+' '+path+' got '+result.status);
        if ([200,201].includes(status)) return result.json();
        await result.arrayBuffer();
    };
    const tunnel = (path,status,body,session) => call(path,status,body,session,base);
    const row = sql => db.prepare(sql).get();
    const resetStep = user => db.prepare('UPDATE admins SET last_step=-1 WHERE name=?').run(user);
    try {
        assert.equal(row('SELECT count(*) n FROM admins').n,1);
        for (const path of ['', '/', '/admin.css','/web.js','/login','/admins','/enrollment/start','/audit','/access-rules']) {
            const res=await fetch(no.origin+'/admin'+path,{headers:{'X-Link-Admin-IP':'127.0.0.1','X-Forwarded-For':'127.0.0.1'},redirect:'manual'});
            assert.equal(res.status,403);
            assert.equal(await res.text(),'');
        }
        await call('/login',403,{name,password});
        await tunnel('/login',401,{name,password:password.slice(1)});
        const setup = await tunnel('/login',200,{name,password});
        assert.ok(setup.secret && setup.qr && !setup.session);
        await tunnel('/accounts',401,undefined,setup.challenge);
        await tunnel('/login/otp',401,{challenge:setup.challenge,code:otp(setup.secret)});
        const firstCode = otp(setup.secret);
        const first = await tunnel('/enrollment/finish',200,{challenge:setup.challenge,code:firstCode});
        assert.equal(first.expires_in,3600);
        assert.equal(first.role,'super');
        assert.equal(first.can_reset_database,undefined);
        for (const path of ['/database/prepare','/database/reset']) await tunnel(path,404,{},first.session);
        assert.equal(first.recovery.length,6);
        assert.equal((await fetch(web,{redirect:'manual'})).status,308);
        for(const path of ['/','/admin.css','/admin.js','/system.js','/web.js']) {
            const res = await fetch(web+path);
            assert.equal(res.status,200,path);
            assert.equal(res.headers.get('cache-control'),'no-store');
            assert.equal(res.headers.get('referrer-policy'),'no-referrer');
        }
        for (const bad of [{},{Origin:base},{Origin:'https://example.invalid'}]) {
            const res=await fetch(web+'/login',{method:'POST',headers:{...bad,'Content-Type':'application/json'},body:'{}'});
            assert.equal(res.status,403);
        }
        await call('/login',401,{name,password:'x'.repeat(129)});
        const prompt = await call('/login',200,{name,password});
        assert.ok(!prompt.secret && !prompt.session);
        await call('/login/otp',401,{challenge:prompt.challenge,code:firstCode});
        resetStep(name);
        const logged = await call('/login/otp',200,{challenge:prompt.challenge,code:otp(setup.secret)});
        const owner = logged.session;
        await tunnel('/admins',401,undefined,first.session);
        const admin = (path,status,body,method) => call(path,status,body,owner,web,method);
        const change = body => {
            resetStep(name);
            return {...body,request_id:randomUUID(),reason:'access_review',code:otp(setup.secret)};
        };
        const initial=(await admin('/permission-policy')).policy;
        assert.equal(initial.rules.install,'owner_choice');
        const changed=change({policy:{...initial,rules:{...initial.rules,game_stop:'blocked'}}});
        await admin('/permission-policy',200,changed,'PUT');
        await admin('/permission-policy',200,changed,'PUT');
        await admin('/permission-policy',409,change({policy:initial}),'PUT');
        const saved=await admin('/permission-policy');
        assert.equal(saved.history.length,1);
        assert.deepEqual(saved.history[0].previous,initial);
        assert.equal(saved.policy.rules.game_stop,'blocked');
        await admin('/admins/'+id,403,change({version:2,enabled:false}),'PATCH');
        for(const addresses of [[],['192.0.2.2'],['127.0.0.1','203.0.113.3']]) {
            await admin('/access-rules',403,change({version:1,addresses}),'PUT');
        }
        await admin('/access-rules',200,change({version:1,addresses:['127.0.0.1']}),'PUT');
        assert.deepEqual((await admin('/access-rules')).enabled,['127.0.0.1']);
        assert.equal((await fetch(base+'/admin.js',{headers:{'X-Link-Admin-IP':'192.0.2.2','X-Link-Admin-Origin':origin}})).status,403);
        assert.equal((await fetch(base+'/admin.js',{headers:{'X-Link-Admin-IP':'127.0.0.1','X-Link-Admin-Origin':'https://wrong.invalid'}})).status,403);
        const invite = {name:'staff',request_id:randomUUID()};
        const issued = await admin('/admins/invitations',201,invite);
        assert.equal((await admin('/admins/invitations',200,invite)).link,undefined);
        await admin('/admins/invitations',409,{...invite,name:'different'});
        await admin('/admins/invitations',409,{...invite,request_id:randomUUID()});
        const invitation = new URLSearchParams(new URL(issued.link).hash.slice(1)).get('invite');
        const join = {name:'staff',password:randomBytes(6).toString('hex'),invitation};
        await call('/enrollment/start',401,{...join,password:'x'.repeat(11)});
        await call('/enrollment/start',401,{...join,name:'someone-else'});
        const expired = await call('/enrollment/start',200,join);
        db.exec("UPDATE admins SET expires=0 WHERE name='staff'");
        await call('/enrollment/finish',401,{challenge:expired.challenge,code:otp(expired.secret)});
        assert.equal((await admin('/admins')).find(u=>u.name==='staff').status,'expired');
        const pending = (await admin('/admins')).find(u=>u.name==='staff');
        const reissued = await admin('/admins/'+pending.id+'/reset',201,change({version:pending.version}));
        await call('/enrollment/start',401,join);
        join.invitation = new URLSearchParams(new URL(reissued.link).hash.slice(1)).get('invite');
        const registration=await call('/enrollment/start',200,join);
        const finish=()=>fetch(web+'/enrollment/finish',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
            body:JSON.stringify({challenge:registration.challenge,code:otp(registration.secret)})});
        const results=await Promise.all([finish(),finish()]);
        assert.deepEqual(results.map(r=>r.status).sort(),[200,401]);
        const staff=await results.find(r=>r.ok).json();
        assert.equal(staff.role,'viewer');
        await call('/permission-policy',403,changed,staff.session,web,'PUT');
        await call('/permission-policy',403,undefined,staff.session);
        await call('/enrollment/start',401,join);
        await call('/accounts',200,undefined,staff.session);
        for (const path of ['/admins','/access-rules','/audit']) await call(path,403,undefined,staff.session);
        await call('/admins/invitations',403,invite,staff.session);
        const user=(await admin('/admins')).find(u=>u.name==='staff');
        const route='/admins/'+user.id;
        await admin(route,400,{version:user.version,role:'super',request_id:randomUUID()},'PATCH');
        await admin(route,200,change({role:'admin',version:user.version}),'PATCH');
        await call('/accounts',401,undefined,staff.session);
        await admin(route,409,change({enabled:false,version:user.version}),'PATCH');
        const next=await admin(route+'/reset',201,change({version:user.version+1}));
        join.invitation=new URLSearchParams(new URL(next.link).hash.slice(1)).get('invite');
        const reset=await call('/enrollment/start',200,join);
        assert.ok(!reset.secret);
        resetStep('staff');
        const regular=await call('/enrollment/finish',200,{challenge:reset.challenge,code:otp(registration.secret)});
        assert.equal(regular.role,'admin');
        await call('/permission-policy',403,changed,regular.session,web,'PUT');
        await call('/permission-policy',403,undefined,regular.session);
        console.log('PASS policy edit and audit for super only, admin and viewer denied, stale write and replay');
        await call('/admins',403,undefined,regular.session);
        await admin(route,200,change({role:'super',version:user.version+3}),'PATCH');
        await call('/accounts',401,undefined,regular.session);
        await admin(route,200,change({enabled:false,version:user.version+4}),'PATCH');
        migrate();
        assert.equal(row("SELECT enabled FROM admins WHERE name='staff'").enabled,0);
        db.exec("CREATE TRIGGER abort_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'unavailable'); END");
        await admin('/admins/invitations',503,{name:'cancelled',request_id:randomUUID()});
        await admin('/accounts',503);
        assert.equal((await fetch(app+'/healthz')).status,204);
        assert.ok(!row("SELECT 1 FROM admins WHERE name='cancelled'"));
        db.exec('DROP TRIGGER abort_audit');
        const audit=JSON.stringify(await admin('/audit'));
        for(const value of [password,owner,setup.secret,first.recovery[0],join.invitation,invitation,key.token]) assert.ok(!audit.includes(value));
        assert.ok(audit.includes('role admin → super') && audit.includes('disable'));
        const recovery=await admin('/recovery',200,change({}));
        const auth=await call('/login',200,{name,password});
        await call('/login/otp',401,{challenge:auth.challenge,code:first.recovery[0]});
        const recover=await call('/login/otp',200,{challenge:auth.challenge,code:recovery.recovery[0]});
        assert.ok(recover.secret && !recover.session);
        await admin('/accounts',401);
        const renewed=await call('/enrollment/finish',200,{challenge:recover.challenge,code:otp(recover.secret)});
        const locked=await call('/login',200,{name,password});
        for(let i=0;i<5;i++) await call('/login/otp',i===4?429:401,{challenge:locked.challenge,code:'wrong'});
        assert.ok(row("SELECT blocked FROM admins WHERE name='web-owner'").blocked>Date.now());
        db.exec('UPDATE admins SET blocked=0, last_step=-1, until_ms=0');
        await call('/devices',401,undefined,renewed.session);
        console.log('PASS: web migration, local TLS proxy, MFA, invite race, roles, networks, recovery, expiry and audit rollback');
        if (process.env.LINK_ADMIN_BROWSER) await browserCheck(web,name,password,recover.secret,resetStep);
        await stop(yes.child);
        await stop(no.child);
        const before=await tunnel('/login',200,{name,password});
        resetStep(name);
        const active=await tunnel('/login/otp',200,{challenge:before.challenge,code:otp(recover.secret)});
        await stop(proc.child);
        proc=await start(options);
        await call('/devices',401,undefined,active.session,url());
        await stop(proc.child);
        const code=randomBytes(32).toString('hex');
        execFileSync(process.platform === 'win32' ? 'python' : 'python3',
            ['-B','-c','from recover_web import recover,Path,sys; recover(Path(sys.argv[1]),sys.argv[2],sys.stdin.read())',path,id],
            {cwd:files('.'),input:createHash('sha256').update(code).digest('hex'),windowsHide:true});
        proc=await start(options);
        await call('/login',401,{name,password},undefined,url());
        const rescue=await call('/enrollment/start',200,{name,password,invitation:code},undefined,url());
        const restored=await call('/enrollment/finish',200,{challenge:rescue.challenge,code:otp(rescue.secret)},undefined,url());
        assert.equal(restored.role,'super');
        assert.deepEqual(await call('/permission-policy',200,undefined,restored.session,url()),saved);
        assert.ok(row("SELECT 1 FROM audit WHERE action='recover_super'"));
        console.log('PASS: restart, offline last-super recovery, new MFA and audit');
        await call('/registrations',404,undefined,restored.session,url());
        await call('/registrations/A-1234567890/prepare',404,{target:{kind:'account'}},restored.session,url());
        const peerName = 'dev-peer';
        const invitePeer = await call('/admins/invitations',201,
            {name:peerName,role:'admin',request_id:randomUUID()},restored.session,url());
        const peerJoin = {name:peerName,password:randomBytes(6).toString('hex'),
            invitation:new URLSearchParams(new URL(invitePeer.link).hash.slice(1)).get('invite')};
        await stop(proc.child);
        const {privateKey} = generateKeyPairSync('ec',{namedCurve:'prime256v1'});
        const catalog = primary + '.catalog.json';
        await writeFile(catalog,JSON.stringify({public_key:publicKey(privateKey),builds:[]}));
        const data = new DatabaseSync(primary);
        data.prepare('INSERT INTO dev_report_relay VALUES(1,?)').run(createHash('sha256').update(accounts).digest());
        proc = await start({...dev,LINK_AGENT_CATALOG:catalog});
        const devBase = url();
        const devProxy = await proxy(devBase,port,true,200);
        try {
            const appPort = proc.output.text.match(/Link server listening on http:\/\/127\.0\.0\.1:(\d+)/)[1];
            const appOrigin = await startProxy(appPort);
            const peerSession = await call('/enrollment/start',200,peerJoin);
            assert.equal(peerSession.role,'admin');
            assert.equal(peerSession.can_reset_database,true);
            assert.equal(peerSession.can_manage_registrations,true);
            const peerAdmin = (path,status,body) => call(path,status,body,peerSession.session);
            await checkInstaller({call,web,appOrigin,privateKey,session:peerSession.session});
            await developmentCheck({web,name,password,secret:rescue.secret,call,db,data,resetStep,appOrigin,mobile,other,peerAdmin,peerJoin});
        } finally {
            data.close();
            await stop(devProxy.child);
        }
        await stop(proc.child);
        proc = await start({...dev,LINK_AGENT_CATALOG:catalog});
        const restarted = proc.output.text.match(/Link server listening on http:\/\/127\.0\.0\.1:(\d+)/)[1];
        const client = createLinkClient(await startProxy(restarted), () => mobile);
        assert.equal((await client.reportRequests()).trial_creation,'disabled');
        await assert.rejects(client.createReportJob({}), {status:404});
    } finally {
        db.close();
        await stop(proc.child);
        await stop(yes.child);
        await stop(no.child);
    }
}

async function checkRegistrationResets(admin,origin,mobile,other,peerAdmin) {
    const [owner, peer] = [mobile,other].map(user => createLinkClient(origin, () => user));
    async function installation(client) {
        const {agent_token} = await pcRequest(origin, undefined, '/enroll', {}, 201);
        const pc = (path,body) => pcRequest(origin,'Bearer ' + agent_token,path,body);
        const claim = async (saved) => {
            const {qr} = await pc('/qr',{name:'Test',device_id:null});
            const {controller_token} = await client.previewAccess(qr,saved);
            const token = controller_token || saved;
            await client.requestAccess(qr,token);
            const {device_id} = await pc('/confirm',{claim_id:(await pc()).claim_id});
            return {device_id,token};
        };
        return {pc,claim,agent_token,...await claim()};
    }
    const mine = await installation(owner), theirs = await installation(peer);
    const {devices} = await admin('/devices');
    const pathFor = pc => '/registrations/' + devices.find(row=>row.device_id===pc.device_id).owner;
    const path = pathFor(mine), otherPath = pathFor(theirs);
    const list = () => admin(path,200);
    const peerList = () => peerAdmin(otherPath,200);
    const prepare = (target,status=200) => admin(path+'/prepare',status,{target});
    const apply = (target,confirmation_id,confirm,status=200) =>
        admin(path+'/reset',status,{target,confirmation_id,confirm});
    const initial = await list();
    const beforePeer = await peerList();
    const peerHistory = await peerAdmin('/registrations');
    assert.equal((await peerAdmin(path)).account,initial.account);
    assert.equal((await admin(otherPath)).account,beforePeer.account);
    await admin('/registrations/raw-uid',400);
    await admin('/registrations/A-0000000000',404);
    await admin('/my-test',404);
    assert.notEqual(beforePeer.account,initial.account);
    assert.deepEqual(beforePeer.owned.map(pc=>pc.device_id),[theirs.device_id]);
    await peerAdmin(otherPath+'/prepare',404,{target:{kind:'pc',device_id:mine.device_id}});
    assert.deepEqual(initial.owned.map(pc=>pc.device_id),[mine.device_id]);
    await prepare({kind:'pc',device_id:theirs.device_id},404);
    await prepare({kind:'phone',phone:initial.phones[0]},409);
    await prepare({kind:'account',account:'two'},400);
    // Two enrollments and their QRs fill the 4-request creation window on loopback.
    await delay(10100);
    const pc = {kind:'pc',device_id:mine.device_id};
    const stale = await prepare(pc);
    const {qr} = await mine.pc('/qr',{name:'Test',device_id:mine.device_id});
    await peer.previewAccess(qr,theirs.token);
    await peer.requestAccess(qr,theirs.token);
    await apply(pc,stale.confirmation_id,pc.device_id.slice(-8),409);
    const application_id = (await list()).owned[0].members[0].application_id;
    const member = {...pc,kind:'member',application_id,approved:false};
    const pending = await prepare(member);
    await owner.decideAccess(application_id,'approve',mine.token);
    await apply(member,pending.confirmation_id,application_id.slice(-8),409);
    member.approved = true;
    await apply(member,(await prepare(member)).confirmation_id,application_id.slice(-8));
    assert.equal((await list()).owned[0].members.length,0);
    const unlink = await prepare(pc);
    await apply(pc,unlink.confirmation_id,'wrong',400);
    await apply(pc,unlink.confirmation_id,pc.device_id.slice(-8));
    assert.deepEqual((await list()).phones,initial.phones);
    const newPc = await mine.claim(mine.token);
    assert.notEqual(newPc.device_id,mine.device_id);
    const account = {kind:'account'};
    const reset = await prepare(account);
    await peerAdmin(otherPath+'/reset',409,{target:account,confirmation_id:reset.confirmation_id,confirm:beforePeer.account});
    await peerAdmin(path+'/reset',409,{target:account,confirmation_id:reset.confirmation_id,confirm:initial.account});
    await admin(otherPath+'/reset',409,{target:account,confirmation_id:reset.confirmation_id,confirm:beforePeer.account});
    await apply(account,reset.confirmation_id,initial.account);
    await admin(path,404);
    const empty = await admin('/registrations');
    assert.equal(empty.history[0].operation_id,reset.confirmation_id);
    assert.ok(!(await admin('/accounts')).accounts.some(a=>a.account===initial.account));
    assert.equal((await peer.devices()).devices[0].id,theirs.device_id);
    const fresh = await mine.claim();
    assert.notEqual(fresh.token,mine.token);
    assert.notEqual(fresh.device_id,newPc.device_id);
    await apply(account,reset.confirmation_id,initial.account,409);
    assert.equal((await list()).owned[0].device_id,fresh.device_id);
    await assert.rejects(owner.previewUnlink(fresh.device_id,mine.token),{status:403});
    const peerCurrent = await peerList();
    assert.deepEqual(await peerAdmin('/registrations'),peerHistory);
    assert.deepEqual(peerCurrent.phones,beforePeer.phones);
    assert.equal(peerCurrent.owned[0].device_id,theirs.device_id);
    const peerReset = await peerAdmin(otherPath+'/prepare',200,{target:account});
    await peerAdmin(otherPath+'/reset',200,{target:account,confirmation_id:peerReset.confirmation_id,confirm:beforePeer.account});
    await peerAdmin(otherPath,404);
    const peerEmpty = await peerAdmin('/registrations');
    assert.equal(peerEmpty.history[0].operation_id,peerReset.confirmation_id);
    // Both PCs share the loopback IP's ten approvals per ten seconds.
    await delay(10100);
    const peerFresh = await theirs.claim();
    assert.notEqual(peerFresh.token,theirs.token);
    assert.notEqual(peerFresh.device_id,theirs.device_id);
    assert.equal((await peerList()).owned[0].device_id,peerFresh.device_id);
    await assert.rejects(peer.previewUnlink(peerFresh.device_id,theirs.token),{status:403});
    const afterBoth = await list();
    assert.equal(afterBoth.owned[0].device_id,fresh.device_id);
    assert.deepEqual((await admin('/registrations')).history,empty.history);
    await checkWebDeployments(admin, peerAdmin, origin, mine, fresh.device_id, theirs, peerFresh.device_id);
    console.log('PASS: admin and super without assignments, selected account and actor checks, stale approval, revoke, unlink and independent QR resets');
    return {mine,theirs,fresh,owner};
}

async function developmentCheck({web,name,password,secret,call,db,data,resetStep,appOrigin,mobile,other,peerAdmin,peerJoin}) {
    const auth = await call('/login',200,{name,password});
    assert.ok(auth.challenge && !auth.session && !auth.qr);
    resetStep(name);
    const owner = await call('/login/otp',200,{challenge:auth.challenge,code:otp(secret)});
    assert.equal(owner.expires_in,43200);
    assert.ok(owner.mfa);
    const admin = (path,status,body,method) => call(path,status,body,owner.session,web,method);
    assert.equal(owner.can_manage_registrations, true);
    assert.equal(owner.can_reset_database,true);
    const pcs = await checkRegistrationResets(admin,appOrigin,mobile,other,peerAdmin);
    const staff = {name:'dev-staff',password:randomBytes(4).toString('hex')};
    const invite = await admin('/admins/invitations',201,{name:staff.name,role:'admin',request_id:randomUUID()});
    const join = {...staff,invitation:new URLSearchParams(new URL(invite.link).hash.slice(1)).get('invite')};
    for (const password of ['a'.repeat(7),' '.repeat(8),'x'.repeat(129)]) {
        await call('/enrollment/start',401,{...join,password});
    }
    const registered = await call('/enrollment/start',200,join);
    assert.equal(registered.role,'admin');
    assert.ok(registered.session && !registered.challenge && !registered.recovery && !registered.mfa);
    assert.equal(registered.expires_in,43200);
    await call('/enrollment/start',401,join);
    await call('/accounts',200,undefined,registered.session);
    const logged = await call('/login',200,staff);
    assert.ok(logged.session && !logged.challenge);
    await call('/devices',401,undefined,registered.session);
    await call('/devices',200,undefined,logged.session);
    assert.equal(logged.can_manage_registrations,true);
    assert.equal(logged.can_reset_database,true);
    const oldPreview = await call('/database/prepare',200,{},logged.session);
    const path = '/registrations/' + (await admin('/accounts')).accounts[0].account;
    const review = await call(path+'/prepare',200,{target:{kind:'account'}},logged.session);
    await call('/admins',403,undefined,logged.session);
    await call('/recovery',403,{request_id:randomUUID()},logged.session);
    const user = async () => (await admin('/admins')).find(u=>u.name === staff.name);
    const target = await user();
    assert.equal(target.status,'active');
    const route = '/admins/'+target.id;
    const edit = async (role) => {
        const {version} = await user();
        resetStep(name);
        await admin(route,200,{role,version,code:otp(secret),request_id:randomUUID(),reason:'staff_change'},'PATCH');
    };
    await admin(route,400,{role:'super',version:target.version,request_id:randomUUID(),reason:'staff_change'},'PATCH');
    await edit('super');
    await call('/devices',401,undefined,logged.session);
    assert.equal((await user()).status,'setup');
    const setup = await call('/login',200,staff);
    assert.ok(setup.qr && !setup.session);
    await call('/admins',401,undefined,setup.challenge);
    const promoted = await call('/enrollment/finish',200,{challenge:setup.challenge,code:otp(setup.secret)});
    assert.equal(promoted.role,'super');
    await call('/admins',200,undefined,promoted.session);
    await edit('viewer');
    await call('/admins',401,undefined,promoted.session);
    const viewer = await call('/login',200,staff);
    assert.ok(viewer.session && !viewer.mfa && !viewer.can_manage_registrations && !viewer.can_reset_database);
    const outdated = {confirmation_id:oldPreview.confirmation_id, confirm:oldPreview.confirm};
    await call('/database/reset',401,outdated,logged.session);
    await call('/database/reset',403,outdated,viewer.session);
    await peerAdmin('/database/reset',409,outdated);
    await peerAdmin('/audit',403);
    for (const path of ['/database/prepare','/database/reset']) {
        await call(path,401,{});
        await call(path,403,{},viewer.session);
        assert.equal((await fetch(appOrigin+path,{method:'POST',body:'{}'})).status,404);
    }
    assert.equal((await call('/deployments',200,undefined,viewer.session)).operator,null);
    await call('/deployments',403,{request_id:randomUUID(),action:'stop',reason:'denied',channel:'DEV',
        devices:[],release:null,revision:0},viewer.session);
    await call('/deployments',401,undefined,logged.session);
    assert.equal((await fetch(web+'/deployments/packages',{method:'POST',body:'x',headers:{
        'Content-Type':'application/octet-stream',Origin:new URL(web).origin,Authorization:'LinkAdmin '+viewer.session}})).status,403);
    await call('/registrations',403,undefined,viewer.session);
    await call(path,403,undefined,viewer.session);
    await call(path+'/prepare',403,{target:{kind:'account'}},viewer.session);
    const change = {target:{kind:'account'},confirmation_id:review.confirmation_id,confirm:review.preview.account};
    await call(path+'/reset',403,change,viewer.session);
    await call(path+'/reset',401,change,logged.session);
    assert.equal((await admin(path)).account,review.preview.account);
    await call('/recovery',403,{request_id:randomUUID()},viewer.session);
    const expiry = db.prepare('SELECT until_ms-last_login AS lifetime FROM admins WHERE name=?').get(staff.name);
    assert.equal(expiry.lifetime,43200000);
    db.prepare('UPDATE admins SET until_ms=0 WHERE name=?').run(staff.name);
    await call('/devices',401,undefined,viewer.session);
    await checkDatabaseReset({admin,peerAdmin,db,data,appOrigin,...pcs,code:()=>{resetStep(name);return otp(secret)}});
    if (process.env.LINK_ADMIN_BROWSER) {
        resetStep(name);
        await browserCheck(web,name,password,secret,resetStep,peerJoin);
    }
    console.log('PASS: development 8-128, 12h, no staff OTP, OTP on promotion, demotion, recovery gate, expiry');
}

async function checkDatabaseReset({admin,peerAdmin,db,data,appOrigin,mine,theirs,owner,fresh,code}) {
    const preview = () => admin('/database/prepare',200,{});
    const execute = (p,status,extra) => admin('/database/reset',status,{
        confirmation_id:p.confirmation_id,confirm:p.confirm,code:code(),...extra,
    });
    const registry = await admin('/permission-policy');
    const packages = (await admin('/deployments')).imports;
    const inbox = await owner.reportRequests();
    assert.equal(inbox.trial_creation,'available');
    await admin('/database/prepare',400,{table:'devices'});
    const first = await preview();
    assert.equal(first.counts.registrations,2);
    assert.equal(first.counts.dev_report_relay,1);
    assert.equal(first.confirm,'DEV 전체 삭제');
    await execute(first,400,{confirm:'wrong'});
    await execute(first,400,{code:undefined});
    await execute(first,401,{code:'wrong'});
    data.exec("INSERT INTO report_jobs VALUES('test','test','test',x'00','sending','{}',NULL)");
    await execute(first,409);
    const blocked = await preview();
    assert.equal(blocked.blocked,'reports');
    assert.equal(blocked.confirmation_id,null);
    data.exec("UPDATE report_jobs SET status='done'");
    await assert.rejects(owner.openLauncher(fresh.device_id,randomUUID(),fresh.token),{code:'device_offline'});
    await waitFor(async()=> (await admin('/attempts')).attempts.length > 0, 'request history before reset');
    const stale = await preview();
    const socket = agentSocket(appOrigin,mine.agent_token,fresh.device_id,4);
    await once(socket,'open');
    socket.send(JSON.stringify({type:'hello',version:4,mode:'launcher'}));
    try {
        await waitFor(async()=> (await admin('/devices')).devices.some(d=>d.online),'online before reset');
        await execute(stale,409);
        const before = await preview();
        assert.equal(before.sessions,1);
        db.exec("CREATE TRIGGER break_reset BEFORE INSERT ON audit WHEN NEW.action='POST /database/reset' BEGIN SELECT RAISE(ABORT,'offline'); END");
        await execute(before,503);
        db.exec('DROP TRIGGER break_reset');
        assert.equal((await admin('/devices')).devices.length,2);
        assert.ok((await admin('/attempts')).attempts.length);
        assert.ok((await admin('/devices/'+fresh.device_id+'/connections')).sessions.length);
        assert.equal((await owner.reportRequests()).trial_creation,'available');
        assert.equal(socket.readyState,socket.OPEN);
        const ready = await peerAdmin('/database/prepare',200,{});
        const body = {confirmation_id:ready.confirmation_id,confirm:ready.confirm};
        await peerAdmin('/database/reset',400,{...body,confirm:'wrong'});
        await peerAdmin('/database/reset',204,body);
        await waitFor(()=>socket.readyState===socket.CLOSED,'socket closed by database reset');
        await peerAdmin('/database/reset',409,body);
        const audit = await admin('/audit');
        assert.equal(audit.filter(e=>e.actor==='dev-peer' && e.request_id===ready.confirmation_id && e.status===204 && e.reason==='test_cleanup').length,1);
    } finally {socket.close()}
    assert.deepEqual((await admin('/devices')).devices,[]);
    assert.deepEqual((await admin('/accounts')).accounts,[]);
    assert.deepEqual((await admin('/attempts')).attempts,[]);
    assert.deepEqual((await admin('/devices/'+fresh.device_id+'/connections')).sessions,[]);
    assert.deepEqual((await admin('/registrations')).history,[]);
    assert.deepEqual(await admin('/permission-policy'),registry);
    assert.deepEqual((await admin('/deployments')).imports,packages);
    assert.deepEqual(data.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.ok(Object.values((await preview()).counts).every(n=>n===0));
    assert.equal((await admin('/system')).report_relay,false);
    const after = await owner.reportRequests();
    assert.notEqual(after.device_id,inbox.device_id);
    assert.equal(after.trial_creation,'disabled');
    assert.equal(after.report_media,false);
    await assert.rejects(owner.createReportJob({}),{status:404});
    await assert.rejects(owner.resumeReportJob(randomUUID()),{status:404});
    const next = await mine.claim();
    assert.notEqual(next.device_id,fresh.device_id);
    assert.notEqual(next.token,fresh.token);
    await assert.rejects(owner.previewUnlink(next.device_id,fresh.token),{status:403});
    await theirs.claim();
    console.log('PASS: DEV database reset, MFA, stale preview, audit rollback, socket close, relay revocation and fresh QR');
}

async function browserCheck(web,name,password,secret,resetStep,peer) {
    const development = !!peer;
    const {chromium}=createRequire(import.meta.url)(process.env.LINK_ADMIN_BROWSER);
    const certificate=new X509Certificate(await readFile(join(scratch,'test.pem')));
    const pin=createHash('sha256').update(certificate.publicKey.export({type:'spki',format:'der'})).digest('base64');
    const browser=await chromium.launch({headless:true,args:['--ignore-certificate-errors-spki-list='+pin]});
    try {
        const errors=[];
        async function open(url,width) {
            const page=await browser.newPage({viewport:{width,height:900}});
            page.setDefaultTimeout(10000);
            page.on('pageerror',err=>errors.push(err.message));
            page.on('request',r=>{if (!r.url().startsWith(web+'/') || r.url().includes('#')) errors.push('unexpected URL')});
            await page.goto(url);
            return page;
        }
        const owner=await open(web+'/',1440);
        await owner.fill('#reader-name',name);
        await owner.fill('#key',password);
        await owner.click('#login .primary');
        await owner.fill('#otp',otp(secret));
        await owner.click('#login .primary');
        await owner.locator('main').waitFor();
        const [cookie]=await owner.context().cookies(web+'/');
        assert.ok(cookie && cookie.httpOnly && cookie.secure && cookie.sameSite==='Strict' && cookie.path==='/admin/');
        const until=cookie.expires;
        assert.ok(Math.abs(until-Date.now()/1000-(development?43200:3600))<15);
        assert.equal(await owner.evaluate(()=>document.cookie),'');
        await owner.reload();
        await owner.locator('main').waitFor();
        assert.equal((await owner.context().cookies(web+'/'))[0].expires,until);
        const session=await owner.evaluate(async()=> (await fetch('session',{headers:{'X-Link-Browser':'1'}})).json());
        assert.ok(session.session.startsWith('web.') && session.session!==cookie.value && !session.recovery);
        assert.equal((await fetch(web+'/admins',{headers:{Authorization:'LinkAdmin '+session.session}})).status,401);
        assert.equal(await owner.evaluate(async()=> (await fetch('admins')).status),401);
        assert.equal(await owner.evaluate(async()=> (await fetch('admins',{headers:{Authorization:'LinkAdmin web.wrong'}})).status),401);
        const manage=owner.locator('.web-menu').getByText('관리자 관리');
        const tests=owner.locator('.web-menu').getByText('등록 관리',{exact:true});
        if (development) {
            await owner.click('[data-view=deployments]');
            await owner.locator('#release-upload').waitFor();
            await owner.getByText('개발용 설치 파일').waitFor();
            await owner.getByRole('button',{name:'게시',exact:true}).last().click();
            assert.ok(await owner.locator('#release-kind').isHidden());
            await owner.fill('#release-reason','browser publish');
            await owner.click('#release-apply');
            await owner.getByText('browser publish',{exact:true}).waitFor();
            const links = await owner.locator('#release-list a[download]').evaluateAll(items => items.map(a=>a.pathname));
            assert.deepEqual(links,['/shared/download/latest.exe','/shared/download/dev/latest.exe']);
            await owner.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async url=>{window.copied=url}}}));
            await owner.getByRole('button',{name:'링크 복사'}).last().click();
            assert.equal(await owner.evaluate(()=>window.copied),new URL(links[1],web).href);
            await tests.click();
            const panel = owner.locator('dialog[open]');
            const choices = panel.getByRole('button',{name:/^A-[0-9A-F]{10}$/});
            await choices.first().waitFor();
            assert.equal(await choices.count(),2);
            const selected = await choices.last().textContent();
            await choices.last().click();
            await panel.getByRole('button',{name:'처음부터 다시 등록'}).click();
            const confirm = panel.getByRole('button',{name:'해제 확정'});
            assert.ok(await confirm.isDisabled());
            const alias=(await panel.locator('label').innerText()).match(/A-[0-9A-F]+/)[0];
            assert.equal(alias,selected);
            await panel.locator('input').fill(alias);
            await confirm.click();
            await panel.getByText(selected+' · 처음부터 다시 등록 완료').waitFor();
            assert.equal(await choices.count(),1);
            assert.notEqual(await choices.first().textContent(),selected);
            await panel.getByRole('button',{name:'닫기'}).click();
        } else assert.equal(await tests.count(),0);
        await manage.click();
        const qa=development?'dev-browser':'browser-qa';
        await owner.locator('.web-form input').fill(qa);
        await owner.getByText('초대 링크 만들기').click();
        const link=await owner.inputValue('textarea');
        await owner.locator('dialog[open]').getByText('닫기').click();
        const viewer=await open(link,390);
        assert.ok(!viewer.url().includes('#'));
        const pwd=randomBytes(development?4:6).toString('hex');
        assert.ok((await viewer.textContent('#login-help')).includes(pwd.length+'~128'));
        await viewer.fill('#key',pwd.slice(1));
        await viewer.fill('#confirm-password',pwd.slice(1));
        await viewer.click('#login .primary');
        assert.ok((await viewer.textContent('#error')).includes(pwd.length+'~128'));
        await viewer.fill('#key',pwd);
        await viewer.fill('#confirm-password',pwd);
        await viewer.click('#login .primary');
        if (!development) {
            await viewer.locator('#factor').waitFor();
            assert.ok(await viewer.locator('canvas').evaluate(node=>node.width>100));
            await viewer.fill('#otp',otp(await viewer.locator('#factor code').textContent()));
            await viewer.click('#login .primary');
            await viewer.locator('dialog[open]').getByRole('button',{name:'닫기'}).click();
        }
        await viewer.locator('main').waitFor();
        await viewer.reload();
        await viewer.locator('main').waitFor();
        assert.equal(await viewer.locator('.web-menu').getByText('복구 코드').count(),development?0:1);
        assert.equal(await viewer.getByText('관리자 관리').count(),0);
        assert.equal(await viewer.getByRole('button',{name:'등록 관리'}).count(),0);
        assert.equal(await viewer.getByRole('button',{name:'DB 초기화'}).count(),0);
        assert.ok(await viewer.locator('body').evaluate(node=>node.scrollWidth<=node.clientWidth));
        if (development) {
            await viewer.click('[data-view=deployments]');
            await viewer.getByText('개발용 설치 파일').waitFor();
            assert.equal(await viewer.locator('#release-upload').isVisible(),false);
            assert.equal(await viewer.getByRole('button',{name:'게시',exact:true}).count(),0);
            assert.ok(await viewer.locator('body').evaluate(node=>node.scrollWidth<=node.clientWidth));
        }
        await manage.click();
        await owner.locator('.web-row').filter({hasText:qa}).getByText('회수').click();
        resetStep(name);
        await owner.locator('.web-form input').fill(otp(secret));
        await owner.getByText('변경 확인').click();
        await owner.getByText(qa+' · 정지').waitFor();
        await viewer.locator('#reader-name').waitFor();
        await viewer.reload();
        await viewer.locator('#reader-name').waitFor();
        await owner.getByRole('button',{name:'권한 정책'}).click();
        const policyPanel=owner.locator('dialog[open]');
        await policyPanel.getByText('PC 및 장비 상태 조회',{exact:true}).waitFor();
        assert.equal(await policyPanel.locator('select').count(),9);
        const download=policyPanel.locator('label').filter({hasText:'게임 다운로드'}).locator('select');
        assert.equal(await download.inputValue(),'owner_choice');
        if (development) {
            await download.selectOption('blocked');
            await policyPanel.getByText('변경 내용 확인').click();
            resetStep(name);
            await policyPanel.locator('.web-form input').fill(otp(secret));
            await policyPanel.getByText('변경 확인').click();
            await policyPanel.getByText('게임 다운로드 · Owner 선택 → 전체 차단',{exact:true}).waitFor();
            assert.equal(await download.inputValue(),'blocked');
        }
        await owner.getByRole('button',{name:'감사 이력'}).click();
        await owner.locator('.web-row').first().waitFor();
        const database = owner.getByRole('button',{name:'DB 초기화',exact:true});
        if (development) {
            await owner.setViewportSize({width:390,height:840});
            await database.click();
            const submit = policyPanel.getByRole('button',{name:'전체 삭제',exact:true});
            await submit.waitFor();
            assert.ok(await submit.isDisabled());
            assert.ok(await policyPanel.evaluate(node=>node.scrollWidth<=node.clientWidth));
            await policyPanel.getByRole('button',{name:'닫기'}).click();
            await manage.click();
            await database.click();
            await policyPanel.getByText('등록 PC',{exact:true}).waitFor();
            assert.equal(await policyPanel.locator('dd').first().textContent(),'1');
            await policyPanel.getByLabel(/확인 문구/).fill('DEV');
            resetStep(name);
            await policyPanel.getByLabel(/인증 앱/).fill(otp(secret));
            assert.ok(await submit.isDisabled());
            await policyPanel.getByLabel(/확인 문구/).fill('DEV 전체 삭제');
            await submit.click();
            await policyPanel.getByText('DEV DB 초기화 완료',{exact:true}).waitFor();
            await policyPanel.getByRole('button',{name:'감사 이력'}).click();
            await policyPanel.getByText(/POST \/database\/reset · 204 · DEV DB 초기화 완료/).first().waitFor();

            const regular = await open(web+'/',390);
            await regular.fill('#reader-name',peer.name);
            await regular.fill('#key',peer.password);
            await regular.click('#login .primary');
            await regular.locator('main').waitFor();
            await regular.reload();
            await regular.getByRole('button',{name:'등록 관리'}).click();
            const dataPanel = regular.locator('dialog[open]');
            await dataPanel.getByRole('button',{name:'DB 초기화'}).click();
            const wipe = dataPanel.getByRole('button',{name:'전체 삭제',exact:true});
            await wipe.waitFor();
            assert.ok(await wipe.isDisabled());
            assert.equal(await dataPanel.locator('input').count(),1);
            assert.equal(await dataPanel.getByRole('button',{name:/관리자 관리|감사 이력|권한 정책|접근 설정/}).count(),0);
            await dataPanel.getByLabel(/확인 문구/).fill('DEV 전체 삭제');
            await wipe.click();
            await dataPanel.getByText('DEV DB 초기화 완료',{exact:true}).waitFor();
            assert.equal(await dataPanel.getByRole('button',{name:'감사 이력'}).count(),0);
            await dataPanel.getByRole('button',{name:'등록 상태 확인'}).click();
            await dataPanel.getByText('등록된 계정이 없습니다.').waitFor();
            console.log('PASS: regular admin session restore and reset without MFA, no super-only menus');
        } else assert.equal(await database.count(),0);
        await owner.locator('dialog[open]').getByText('닫기').click();
        await Promise.all([owner.waitForResponse(r=>r.url()===web+'/logout' && r.status()===204),owner.click('#logout')]);
        await owner.reload();
        await owner.locator('#reader-name').waitFor();
        assert.equal((await owner.context().cookies(web+'/')).length,0);
        assert.deepEqual(errors,[]);
        console.log('PASS: HTTPS Chromium 1440/390, enrollment, revocation, audit and logout');
    } finally {await browser.close()}
}

async function checkInstaller({call,web,appOrigin,privateKey,session}) {
    const route = '/deployments';
    const admin = (body,status=200) => call(route,status,body,session);
    const upload = async (body,expected) => {
        const res = await fetch(web + route + '/packages',{method:'POST',body,headers:{
            Authorization:'LinkAdmin '+session,Origin:new URL(web).origin,'Content-Type':'application/octet-stream'}});
        assert.equal(res.status,expected);
        await res.arrayBuffer();
    };
    const expires = Date.now()+3600000;
    const file = process.env.LINK_TEST_AGENT_EXE ? await readFile(process.env.LINK_TEST_AGENT_EXE) : Buffer.from('MZ test fixture only');
    const bundle = makePackage(privateKey,expires,'0.23.0-dev',file,'dev','Fix <img> & restore');
    await call(route,401);
    assert.equal((await admin()).operator.role,'web');
    await upload(bundle.subarray(0,-1),400);
    const altered = Buffer.from(bundle);
    altered[altered.indexOf('restore')] ^= 1;
    await upload(altered,400);
    await upload(bundle,200);
    await upload(bundle,200);
    await upload(makePackage(privateKey,expires,'0.23.0-dev',Buffer.from('different'),'dev','other'),409);
    assert.equal((await admin()).imports.length,1);
    await upload(makePackage(privateKey,expires,'0.23.1-qa',Buffer.from('qa'),'qa','QA only'),200);
    await upload(makePackage(privateKey,expires,'0.23.1-user',Buffer.from('general'),'user','User fixture'),200);
    const publish = {request_id:randomUUID(),channel:'download-dev',action:'publish',release:'0.23.0-dev',
        revision:0,devices:[],reason:'test publication'};
    await admin({...publish,required:true},400);
    await admin({...publish,channel:'download-user'},409);
    const {revision} = await admin(publish);
    assert.equal((await admin(publish)).revision,revision);
    await admin({...publish,request_id:randomUUID()},409);
    const base = appOrigin+'/download/';
    assert.equal((await fetch(base+'latest.exe')).status,404);
    assert.ok(!(await (await fetch(base)).text()).includes('0.23.0-dev'));
    const html = await (await fetch(base+'dev/')).text();
    assert.ok(html.includes('Fix &lt;img&gt; &amp; restore'));
    const download = await fetch(base+'dev/latest.exe');
    assert.equal(download.status,200);
    assert.match(download.headers.get('content-disposition'),/0\.23\.0-dev\.exe/);
    assert.ok(Buffer.from(await download.arrayBuffer()).equals(file));
    await admin({...publish,action:'withdraw',release:null,revision,request_id:randomUUID()});
    assert.equal((await fetch(base+'dev/latest.exe')).status,404);
    console.log('PASS: web package signature, hash, immutable version, separate downloads, publish and withdraw');
}

async function checkWebDeployments(admin, staff, origin, first, devId, second, qaId) {
    const route = '/deployments';
    const dev = '0.23.0-dev', qa = '0.23.1-qa', user = '0.23.1-user';
    const connect = async (pc, id, notifications, pending) => {
        const socket = agentSocket(origin,pc.agent_token,id,4,notifications);
        await once(socket,'open');
        const received = [];
        const record = data => received.push(JSON.parse(data));
        socket.on('message', record);
        socket.send(JSON.stringify({type:'hello',version:4,mode:'launcher'}));
        for (let i = 0; i < 2; i++) socket.send(JSON.stringify({type:'heartbeat'}));
        await waitFor(() => received.filter(f => f.type === 'heartbeat_ack').length === 2, 'Agent heartbeats');
        socket.off('message', record);
        assert.deepEqual(received, [
            ...(pending ? [{type:'policy_changed',revision:pending}] : []),
            {type:'heartbeat_ack'}, {type:'heartbeat_ack'},
        ]);
        return socket;
    };
    const sockets = [await connect(first,devId,true),await connect(second,qaId,false)];
    const frames = [[],[]];
    sockets.forEach((socket,i) => socket.on('message', data => frames[i].push(JSON.parse(data))));
    const transition = (revision,operation,ticket=null,status=200) =>
        pcRequest(origin,'Bearer ' + first.agent_token,'/transition',{
            revision,release:qa,request:{device_id:devId,operation,ticket},
        },status);
    const action = (channel,revision,release,action='deploy') => ({
        channel,revision,release,action,reason:'web release check',request_id:randomUUID(),
        devices:channel==='DEV'?[devId]:channel==='QA'?[qaId]:[],
    });
    const report = (channel, counter, revision, running, state) =>
        (channel==='DEV'?first:second).pc('/updates',{
            device_id:channel==='DEV'?devId:qaId,channel,counter,revision,running,state,
        });
    try {
        await report('DEV',1,0,dev,'ready');
        await report('QA',1,0,qa,'ready');
        await admin(route,409,action('QA',0,qa));
        const required = {...action('DEV',0,qa),required:true};
        const firstDeploy = await staff(route,200,required);
        assert.equal(firstDeploy.required,true);
        assert.deepEqual(await staff(route,200,required),firstDeploy);
        await staff(route,409,{...required,required:false});
        assert.equal((await first.pc('/updates')).required,true);
        assert.equal((await report('DEV',2,firstDeploy.revision,qa,'verified')).required,true);
        const promoted = await admin(route,200,action('QA',0,qa));
        assert.equal(promoted.required,false);
        assert.equal((await report('QA',2,promoted.revision,qa,'verified')).required,false);
        await staff(route,400,{...action('DEV',firstDeploy.revision,null,'stop'),required:true});
        const {ticket} = await transition(firstDeploy.revision,'reserve');
        await transition(firstDeploy.revision,'check',ticket);
        const stop = await staff(route,200,action('DEV',firstDeploy.revision,null,'stop'));
        assert.equal((await transition(firstDeploy.revision,'check',ticket,409)).error,'transition_changed');
        await transition(firstDeploy.revision,'release',ticket);
        const stopped = await first.pc('/updates');
        assert.equal(stopped.target,null);
        assert.equal(stopped.required,false);
        await admin(route,400,{...action('DEV',stop.revision,dev,'rollback'),required:true});
        await admin(route,409,action('DEV',stop.revision,user,'rollback'));
        const revert = await admin(route,200,action('DEV',stop.revision,dev,'rollback'));
        await pcRequest(origin, undefined, '/updates', undefined, 401);
        const preview = await first.pc('/updates');
        assert.equal(preview.revision, revert.revision);
        assert.equal(preview.required,false);
        assert.deepEqual(preview.package.build, preview.target);
        assert.equal(preview.package.notes, 'Fix <img> & restore');
        assert.equal(preview.package.audience, 'dev');
        assert.equal((await second.pc('/updates')).package.notes, 'QA only');
        assert.equal((await admin(route)).devices.find(d=>d.channel==='DEV').revision, firstDeploy.revision);
        console.log('PASS: authenticated preview returns only the assigned package notes and never acknowledges it');
        assert.equal((await report('DEV',3,revert.revision,qa,'launcher')).target.id,dev);
        const snapshot = await admin(route);
        assert.equal(snapshot.devices.find(d=>d.channel==='DEV').state,'launcher');
        assert.equal(snapshot.history[0].change.action,'rollback');
        assert.equal(snapshot.history.find(h=>h.revision===firstDeploy.revision).change.required,true);
        assert.equal(snapshot.channels.find(c=>c.channel==='DEV').action,'rollback');
        console.log('PASS: required DEV policy on GET and POST, ordinary QA promotion, stop and rollback clear it');
        assert.notEqual(snapshot.history[0].actor,snapshot.history[1].actor);
        const publish = action('download-user',0,user,'publish');
        await admin(route,409,publish);
        const pilot = await staff(route,200,action('DEV',revert.revision,user));
        await report('DEV',4,pilot.revision,user,'verified');
        await admin(route,200,publish);
        assert.equal(await (await fetch(origin+'/download/latest.exe')).text(),'general');
        await admin(route,409,action('QA',promoted.revision,qa));
        const next = await staff(route,200,action('QA',promoted.revision,user));
        const refresh = (pc, changes, status) => pcRequest(origin, 'Bearer ' + pc.agent_token,
            '/updates?status_only=true', {
                device_id:qaId, channel:'QA', counter:3, revision:promoted.revision,
                running:qa, state:'verified', ...changes,
            }, status);
        await refresh(first, {}, 401);
        await refresh(second, {revision:next.revision, running:user}, 409);
        await refresh(second, {}, 204);
        await refresh(second, {}, 409);
        const waiting = (await admin(route)).devices.find(d => d.device_id === qaId);
        assert.equal(waiting.revision, promoted.revision);
        assert.equal(waiting.running, qa);
        assert.equal(waiting.target_revision, next.revision);
        assert.equal(waiting.target, user);
        const urgent = await staff(route,200,{...action('QA',next.revision,user),required:true});
        for (const socket of sockets) socket.send(JSON.stringify({type:'heartbeat'}));
        await waitFor(() => frames.every(list => list.at(-1)?.type === 'heartbeat_ack'), 'both Agents still connected');
        assert.deepEqual(frames[0], [
            ...[firstDeploy,stop,revert,pilot].map(({revision}) => ({type:'policy_changed',revision})),
            {type:'heartbeat_ack'},
        ]);
        assert.deepEqual(frames[1], [{type:'heartbeat_ack'}]);
        console.log('PASS: one revision per DEV change, no replay, rejection, publication or legacy Agent notice');
        const disconnectQA = async () => {
            sockets[1].close();
            await waitFor(async () => (await admin(route)).devices.some(d => d.device_id === qaId && !d.online),
                'QA offline');
        };
        await disconnectQA();
        await refresh(second, {counter:4}, 204);
        sockets[1] = await connect(second,qaId,true,urgent.revision);
        assert.equal((await admin(route)).devices.find(d => d.device_id === qaId).revision, promoted.revision);
        await disconnectQA();
        // No policy report yet. A newer ordinary QA assignment replaces the missed required one.
        const ordinary = await staff(route,200,action('QA',urgent.revision,user));
        sockets[1] = await connect(second,qaId,true);
        assert.equal((await second.pc('/updates')).revision, ordinary.revision);
        console.log('PASS: one missed QA requirement after status refresh, ordinary replacement waits for schedule');
        console.log('PASS: status-only 204 without acknowledging a newer policy, wrong PC and stale reports rejected');
        console.log('PASS: Seoul web roles, DEV confirmation, QA promotion, stop, rollback and general download');
    } finally {
        for (const socket of sockets) socket.close();
    }
}
