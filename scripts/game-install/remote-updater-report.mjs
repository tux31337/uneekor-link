import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Build an offline sheet only from the recorded result and its original captures.
const target = fileURLToPath(new URL('../../target/', import.meta.url));
const input = resolve(process.argv[2]);
const android = basename(input) === 'result.json';
const root = join(target, android ? '025-remote-android' : '025-remote-updater');
assert.equal(android ? dirname(dirname(input)) : dirname(input), root);
if (android) assert.match(basename(dirname(input)), /^android-update-[\w-]{6}$/);
else assert.match(basename(input), /^update-[a-f0-9-]{36}\.json$/);

const read = async path => JSON.parse(await readFile(path, 'utf8'));
const result = await read(input);
const { folder, hashes, jobs, temporary } = result.delegated;
assert.equal(dirname(folder), join(root, 'screens'));
assert.match(basename(folder), /^[a-f0-9-]{36}$/);
const proof = await read(join(folder, 'observations.json'));
const registration = await readFile(join(folder, 'registration.txt'), 'utf8');
const done = android ? result.history.at(-1).job : result.history.at(-1);
assert.equal(result.operation, 'update');
assert.equal(result.files, 41);
assert.equal(done.phase, 'completed');
assert.equal(done.starts, 1);
assert.equal(done.version, '2026.11.9');
assert.equal(done.job_id, jobs.at(-1));
assert.equal(temporary, proof.temporary);
assert.equal(jobs.length, android ? 1 : 2);
assert.deepEqual(proof.started, jobs);
assert.deepEqual(proof.hashes, hashes);
const records = [...registration.matchAll(/Job ([a-f0-9-]{36}) instance ([a-f0-9-]{36})/g)];
assert.deepEqual(records.map(match => match[1]), jobs);
const isolated = registration.includes('isolated task requests');
if (temporary || isolated) {
    const instances = new Set(records.map(match => match[2]));
    assert.equal(instances.size, jobs.length);
    assert.ok(!instances.has('00000000-0000-0000-0000-000000000000'));
}
if (temporary) {
    assert.match(registration, /PASS temporary task and protected directory absent/);
} else {
    assert.match(registration, /PASS dry run, no task or elevation/);
    if (isolated) assert.ok(registration.includes('PASS ' + jobs.length + ' isolated task requests, no Windows registration'));
}

const steps = [
    ['initial', '업데이트 전'], ['downloading', '다운로드 5%'], ['installing', '설치 중'],
    ['checking', '결과 확인'], ['completed', '설치 완료'],
];
assert.equal(proof.frames.length, steps.length * 2);
const sections = [];
for (const [step, label] of steps) {
    const images = [];
    for (const [panel, title] of [['home', '홈'], ['settings', '설정 · GameDay']]) {
        const name = panel + '-' + step + '.png';
        const { card, sha256 } = proof.frames.find(frame => frame.file === name);
        assert.equal(card.phase ?? 'initial', step);
        if (step !== 'initial' && (android || step !== 'downloading')) assert.equal(card.job, done.job_id);
        const bytes = await readFile(join(folder, name));
        assert.equal(createHash('sha256').update(bytes).digest('hex').toUpperCase(), sha256);
        images.push('<figure><figcaption>' + title + '</figcaption><img alt="' + title + ' ' + label +
            '" src="data:image/png;base64,' + bytes.toString('base64') + '"></figure>');
    }
    sections.push('<section hidden><div class="panels">' + images.join('') + '</div></section>');
}
if (android) {
    async function phonePanel(title, frames, expectedJob = done.job_id) {
        const phones = [];
        for (const [id, label, reason] of frames) {
            const { job } = result.history.find(frame => frame.name === id);
            if (reason) {
                assert.equal(job.phase, 'stopped');
                assert.equal(job.reason, reason);
                assert.equal(job.starts, 0);
                assert.equal(job.approved, false);
                assert.notEqual(job.job_id, done.job_id);
                if (id === '00-disabled') assert.equal(job.received, 0);
            } else assert.equal(job.job_id, expectedJob);
            const image = await readFile(join(dirname(input), id + '-android.png'));
            phones.push('<figure><figcaption>' + label + '</figcaption><img alt="' + label +
                '" src="data:image/png;base64,' + image.toString('base64') + '"></figure>');
        }
        steps.push(['phone', title]);
        sections.push('<section hidden><div class="panels phone">' + phones.join('') + '</div></section>');
    }
    if (result.history.some(frame => frame.name === '03-return')) {
        const [started, paused, back, resumed, canceled] = ['01-download', '02-pause', '03-return', '04-resume', '05-cancel']
            .map(name => result.history.find(frame => frame.name === name).job);
        assert.deepEqual(back, paused);
        assert.deepEqual([started, paused, resumed, canceled].map(job => job.phase),
            ['downloading', 'paused', 'downloading', 'stopped']);
        assert.equal(canceled.reason, 'canceled');
        assert.notEqual(paused.job_id, done.job_id);
        assert.ok([started, paused, resumed, canceled].every(job =>
            job.job_id === paused.job_id && !job.approved && job.starts === 0));
        assert.ok(paused.received > 0 && paused.received < paused.total && resumed.received >= paused.received);
        const percent = Math.floor(100 * paused.received / paused.total);
        await phonePanel('일시정지와 재개', [
            ['02-pause', '일시정지 · ' + percent + '%'], ['03-return', '화면 복귀 · 같은 작업과 수신량'], ['04-resume', '이어받기'],
        ], paused.job_id);
    }
    const disabled = result.history.find(frame => frame.name === '00-disabled');
    if (disabled) {
        // Older recordings used the generic folder permission message.
        const legacy = disabled.job.reason === 'permission_denied';
        await phonePanel('모바일 차단·취소', [
            ['00-disabled', legacy ? '기존 권한 안내 · 수신 0 B' : 'PC에서 기능을 끔 · 수신 0 B',
                legacy ? 'permission_denied' : 'update_disabled'],
            ['05-cancel', '사용자 취소 · 실행 0회', 'canceled'],
            ['06-corrupt', '파일 손상 · 실행 0회', 'file_corrupt'],
        ]);
    }
    await phonePanel('모바일 완료', [
        ['07-new', '업데이트 요청'], ['08-wake', '절전 해제'], ['10-restart', '앱 재실행'],
    ]);
}
const caption = android ? 'Android 에뮬레이터에서 요청한 뒤 절전 중 모의 업데이트와 버전 확인을 마쳤습니다.' :
    '다운로드 장면은 취소 시험에서, 설치부터 완료까지는 최종 성공한 요청에서 캡처했습니다.';
const execution = temporary ? 'Windows 임시 작업 · 모의 설치기 2회 · 원복 확인' : '일반 권한 · 모의 설치기 · 작업 등록 없음';
let timing = '';
if (android && result.qrToConnectMs !== undefined) {
    assert.ok(Number.isSafeInteger(result.qrToConnectMs) && result.qrToConnectMs > 0);
    const scanner = result.scanner === 'simulated' ? '모의 스캐너' : '카메라';
    timing = ' · ' + scanner + '로 QR 발급 요청부터 연결 버튼까지 ' + (result.qrToConnectMs / 1000).toFixed(1) + '초';
}
const output = join(folder, 'index.html');
await writeFile(output, `<!doctype html>
<html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>GameDay 원격 업데이트 검수</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;max-width:1560px;background:#0c0c0e;color:#fafafa;font:16px/1.6 "Malgun Gothic",sans-serif;padding:4vh 4vw}
header,nav,.panels{display:flex;gap:12px;align-items:center;flex-wrap:wrap}header{justify-content:space-between}
h1{letter-spacing:-.04em;font-size:clamp(23px,3vw,38px);margin:0}strong{color:#ffe100}p,footer,figcaption{color:#bbbcc4}
nav{margin:22px 0 16px;gap:7px}button{font:inherit;font-size:14px;border:1px solid #39393e;color:#fff;background:#19191c;border-radius:10px;padding:10px 17px;cursor:pointer}
button[aria-pressed=true]{color:#111;background:#ffe100;border-color:#ffe100;font-weight:700}button:focus-visible{outline:3px solid white}
.panels{display:grid;grid-template-columns:1fr 1fr;gap:20px}.phone{grid-template-columns:repeat(3,1fr);max-width:920px;margin:auto}
figure{margin:0}figcaption{font-size:14px;margin-bottom:8px}img{display:block;width:100%;border-radius:12px;border:1px solid #303036}
footer{font-size:13px;padding-top:18px;margin-top:24px;border-top:1px solid #303036;overflow-wrap:anywhere}
@media(max-width:900px){.panels{grid-template-columns:1fr}.phone{max-width:350px}button{padding:8px 11px}}
</style><header><h1>GameDay 원격 업데이트</h1><strong>2026.7.21 → 2026.11.9</strong></header>
<p>${caption}<br>${execution} · 시험 파일 41개 확인${timing}</p>
<nav aria-label="검수 단계">${steps.map(([, title]) => '<button>' + title + '</button>').join('')}</nav>
<main>${sections.join('')}</main>
<footer>로컬 Link 서버와 격리 WPF의 업데이트 시험입니다. 설치 중 100%는 기존 런처의 수신 완료 표시입니다. 제품별 Link 설치 화면은 이때 단계만 표시합니다.<br>
완료 작업 ${done.job_id}</footer>
<script>
const buttons=[...document.querySelectorAll('button')], sections=[...document.querySelectorAll('section')];
buttons.forEach((button,i)=>button.onclick=()=>buttons.forEach((item,k)=>{
  item.setAttribute('aria-pressed',String(k===i));sections[k].hidden=k!==i;
}));buttons[2].click();
</script></html>`);
console.log('PASS checked captures and job IDs', output);
