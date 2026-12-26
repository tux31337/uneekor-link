import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

// Recheck saved observations before pairing the local screenshots. Never load the game files.
const folder = resolve(process.argv[2]);
assert.equal(dirname(folder), resolve(import.meta.dirname, '../../target/025-transfer-controls'));
assert.match(basename(folder), /^download-[\w-]{6}$/);
const read = async name => JSON.parse(await readFile(join(folder, name), 'utf8'));
const { history } = await read('result.json');
const { ranges, files } = await read('receipt.json');
const steps = [
    ['01-start', '폰에서 다운로드 시작', 'downloading'],
    ['01a-home-pause', '런처 홈에서 일시정지', 'paused'],
    ['01b-reopen', '앱과 런처 화면 다시 열기', 'paused'],
    ['01c-phone-resume', '폰에서 이어받기', 'downloading'],
    ['02-pause', '폰에서 일시정지', 'paused'],
    ['03-resume', '런처 설정에서 이어받기', 'downloading'],
    ['04-cancel', '런처 설정에서 취소', 'stopped'],
    ['04a-new', '폰에서 새 작업 시작', 'downloading'],
    ['04b-phone-cancel', '폰에서 취소', 'stopped'],
    ['05-downloaded', '새 작업으로 다운로드 완료', 'downloaded'],
];
assert.equal(history.length, steps.length);
const jobs = history.map(item => item.job);
assert.deepEqual(jobs[1], jobs[2]);
assert.notEqual(history[1].card.view, history[2].card.view);
assert.ok(jobs.slice(0, 7).every(job => job.job_id === jobs[0].job_id));
assert.equal(jobs[7].job_id, jobs[8].job_id);
assert.equal(new Set(jobs.map(job => job.job_id)).size, 3);
assert.equal(files.InstallerBytes, 69864);
assert.equal(files.DataBytes, 7681818592);
assert.deepEqual(ranges.trim().split(/\r?\n/), [
    'exe 0', 'data 0', 'data ' + (jobs[1].received - files.InstallerBytes), 'data ' + (jobs[4].received - files.InstallerBytes),
    'exe 0', 'data 0', 'exe 0', 'data 0',
]);
assert.equal(jobs.at(-1).received, 7681888456);
assert.equal(jobs.at(-1).reason, 'hash_unverified');
assert.equal(files.InstallerHash.toLowerCase(), '9834a79637c0a9e9d45ee492ab3ef2ffa62d012dffd87965c0c31cedff00ad39');
assert.equal(files.DataHash.toLowerCase(), '04e0b9efa1b75552ed8a9b19ca6ba36e3a2bf55e980ffaa61e8e8c5229a827f7');
const panels = [];
for (const [i, [name, title, phase]] of steps.entries()) {
    const { job, card } = history[i];
    assert.equal(history[i].name, name);
    assert.equal(job.phase, phase);
    assert.equal(job.total, files.InstallerBytes + files.DataBytes);
    if (phase === 'stopped') assert.equal(job.reason, 'canceled');
    assert.equal(job.starts, 0);
    assert.equal(job.version, null);
    assert.match(job.job_id, /^[\da-f-]{36}$/);
    assert.equal(card.job, job.job_id);
    assert.equal(card.linkPhase, phase);
    assert.ok(Number.isSafeInteger(job.received));
    if (phase !== 'downloading') assert.equal(Number(card.received), job.received);
    const picture = async (type, label) => {
        const png = await readFile(join(folder, name + '-' + type + '.png'));
        assert.equal(png.readUInt32BE(), 0x89504e47);
        return `<figure><figcaption>${label}</figcaption><img alt="${title} · ${label}" src="data:image/png;base64,${png.toString('base64')}"></figure>`;
    };
    panels.push(`<section ${i ? 'hidden' : ''}>
        <h1>${title}</h1><p>작업 ${job.job_id.slice(0, 8)}　·　서버 수신 기록 ${job.received.toLocaleString('ko-KR')} 바이트</p>
        <div class="pair">${await picture('android', 'Android · PC 탭')}${await picture('wpf', 'Windows · 런처 홈과 설정')}</div>
    </section>`);
}
const report = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>GameDay 다운로드 검수 · Uneekor Link</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;padding:22px 4vw;max-width:1600px;background:#111214;color:#fafafa;font:15px/1.5 'Malgun Gothic',sans-serif}
header,nav,.pair{display:flex;align-items:center;gap:12px}header{justify-content:space-between;border-bottom:1px solid #39393c;padding-bottom:14px;flex-wrap:wrap}
strong,figcaption{color:#ffdb00}button{font:inherit;color:white;background:#292a2e;border:1px solid #505155;border-radius:8px;padding:6px 14px;cursor:pointer}
button:disabled{opacity:.4;cursor:default}h1{font-size:clamp(21px,2.1vw,32px);margin:16px 0 2px}p,footer{color:#c0c0c6;margin:0}
.pair{align-items:start;margin:18px 0;gap:2vw}figure{margin:0;min-width:0}figure:first-child{flex:1}figure:last-child{flex:3.6}
figcaption{margin-bottom:8px}img{display:block;width:100%;max-height:64vh;object-fit:contain;object-position:left top}
footer{font-size:13px;line-height:1.8}output{min-width:58px;text-align:center}
@media(max-width:760px){.pair{display:block}figure{margin:12px 0}img{object-position:center}header{justify-content:center}}
</style>
<header><strong>UNEEKOR LINK　 /　 GameDay 2026.11.9</strong>
<nav><button id="prev">← 이전</button><output aria-live="polite"></output><button id="next">다음 →</button></nav></header>
<main>${panels.join('')}</main>
<footer>로컬 검수 화면 · Android 에뮬레이터와 격리 WPF · 보관 파일 2개 대조 완료 · 설치기 실행 0회<br>
전송 중에는 화면별 조회 시점에 따라 수신량이 달라질 수 있습니다. 일시정지한 뒤에는 양쪽 수신량이 일치했습니다.</footer>
<script>
const slides=document.querySelectorAll('section'), prev=document.querySelector('#prev'), next=document.querySelector('#next');
let index=0;
function show(at){
    index=Math.min(slides.length-1,Math.max(0,at));
    slides.forEach((s,i)=>s.hidden=i!==index);
    document.querySelector('output').value=(index+1)+' / '+slides.length;
    prev.disabled=index===0; next.disabled=index===slides.length-1;
}
prev.onclick=()=>show(index-1);next.onclick=()=>show(index+1);
document.addEventListener('keydown', e=>{if(e.key==='ArrowRight')show(index+1);if(e.key==='ArrowLeft')show(index-1)});
show(0);
</script></html>`;
await writeFile(join(folder, 'index.html'), report);
console.log('PASS 3 jobs, 2 exact resume offsets, 2 original digests and 10 screen pairs');
