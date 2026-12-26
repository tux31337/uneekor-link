import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Marked } from 'marked';
import { parse } from 'yaml';

const root = resolve(import.meta.dirname, '../..');
const read = path => readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n');
const index = read('docs/work/README.md');
const product = read('docs/remote-control.md');
const next = read('docs/work/next-features.md');
const date = index.match(/\*\*(\d{4}-\d{2}-\d{2}) 기준\*\*/)[1];

// 한 파일만 전달해도 읽을 수 있게 내부 소스·일지 링크는 제목만 남긴다.
const md = new Marked({ renderer: {
    link({ tokens }) { return this.parser.parseInline(tokens); },
    html() { throw new Error('공유할 부분에는 Markdown만 사용하세요.'); },
    image() { throw new Error('공유본에 외부 이미지를 포함할 수 없습니다.'); },
} });
function sections(source) {
    const byTitle = new Map();
    let body = [];
    for (const token of md.lexer(source)) {
        if (token.type === 'heading') {
            assert(!byTitle.has(token.text), '기능 안내에 중복된 제목 ' + token.text);
            body = [];
            byTitle.set(token.text, body);
        } else body.push(token);
    }
    return byTitle;
}

function between(source, start, end) {
    const titles = [...source.keys()];
    const first = titles.indexOf(start);
    const last = titles.indexOf(end);
    assert(first >= 0 && first + 1 < last, start + '부터 ' + end + '까지의 제목을 확인하세요.');
    return titles.slice(first + 1, last);
}

const files = new Set();
md.walkTokens(md.lexer(index), token => {
    if (token.type === 'link') files.add(token.href.split('#')[0]);
});
for (const folder of ['work', 'archive']) {
    const names = readdirSync(resolve(root, 'docs', folder)).filter(name => name.endsWith('.md') && name !== 'README.md');
    for (const name of names) {
        assert(files.has(folder === 'work' ? name : '../archive/' + name), '기능 색인 누락 ' + name);
    }
    console.log(folder, names.length, '개 문서 연결 확인');
}

const guide = sections(index);
const rules = sections(product);
const plans = sections(next);
const topics = between(guide, '기능별 찾아보기', '개발과 검수 자료');
const proposals = between(plans, 'Uneekor Link에 다음으로 필요한 기능', '목록 점검 기록');
const rows = title => rules.get(title).find(t => t.type === 'table').rows;
const products = '제품별 지원 범위';
const permissions = '기기 등록과 제어 권한';
const commands = '버전별 원격 명령';
const { schemas } = parse(read('docs/api/openapi.yaml')).components;
const actions = [];
for (const [i, row] of rows(commands).entries()) {
    actions.push(...row[2].tokens.filter(t => t.type === 'codespan').map(t => t.text));
    assert.equal(row[0].text, `v${i + 4} · ${actions.length}종`, '버전별 누적 명령 수 불일치');
}
assert.deepEqual(actions, schemas.Action.enum, '버전별 명령과 OpenAPI 불일치');
const featureNames = {
    status: '상태 조회', launcher_open: '런처 열기', window: '최소화·최대화', game_start: '게임 실행',
    game_stop: '게임 종료', download: '파일 다운로드', install: '설치·업데이트', launcher_exit: '런처 완전 종료',
};
assert.deepEqual(rows(permissions).map(row => row[0].text), schemas.FeatureList.items.enum.map(key => featureNames[key]),
    '권한 목록과 OpenAPI 불일치');
const catalog = read('crates/protocol/src/game_download.rs').match(/pub const PRODUCTS: .*? = (\[.*?\]);/)[1];
const productIds = rows(products).map(row => row[0].text.toLowerCase().replace('+', '_plus'));
assert.deepEqual(productIds.toSorted(), JSON.parse(catalog).sort(), '제품 목록과 다운로드 계약 불일치');
rows(products).forEach((row, i) => {
    const supported = ['start', 'stop'].every(op => actions.includes(productIds[i] + '.' + op));
    assert.equal(row[1].text, '가능', row[0].text + ' 파일 수신 범위 불일치');
    assert.equal(row[4].text, supported ? '지원' : '단독 명령 없음', row[0].text + ' 게임 제어 지원 범위 불일치');
});

const render = (source, title) => md.parser(source.get(title));
// 각 문서의 첫머리에서 탐색 링크를 건너뛰고 첫 설명 문단을 가져온다.
function description(source, title = source.keys().next().value) {
    const token = source.get(title).find(t => t.type === 'paragraph' && !t.tokens.some(part => part.type === 'link'));
    assert(token, '공유본 설명 누락 ' + title);
    return md.parser([token]);
}
// 통신 규격별 누적 목록은 위에서 검사하고, 공유본에서는 같은 명령을 사용 목적별로 모은다.
const commandGroups = [
    ['상태 확인', '런처 창, 장비, 제품별 사용권과 실행 조건을 확인한다.', /\.status$/],
    ['런처 조작', '창을 열거나 크기를 바꾼다. 완전 종료는 사용 중인 게임과 설치 작업이 없어야 한다.', /^launcher\.(open|minimize|maximize|exit)$/],
    ['게임 시작', '제품 하나를 고르고 장비와 사용권을 확인해 실행한다.', /\.start$/],
    ['게임 종료', '같은 게임이 실행 중인지 확인하고 정상 종료를 요청한다. 저장 확인창을 강제로 닫지 않는다.', /\.stop$/],
].map(([name, text, pattern]) => [name, text, actions.filter(action => pattern.test(action))]);
assert.deepEqual(commandGroups.flatMap(([, , keys]) => keys).sort(), actions.toSorted(), '공유본 명령 누락 또는 중복');
const commandTable = md.parse([
    '실제로 쓸 수 있는 명령은 연결된 PC와 사용자의 권한에 따라 달라진다. 파일 전송과 설치는 별도 절차다.',
    '',
    '| 용도 | 할 수 있는 일 | 명령 이름 |',
    '| --- | --- | --- |',
    ...commandGroups.map(([name, text, keys]) => `| ${name} | ${text} | ${keys.map(key => '`' + key + '`').join(' · ')} |`),
].join('\n'));

const downloads = '다운로드와 설치';
const downloadIndex = topics.indexOf(downloads);
assert(downloadIndex >= 0, '다운로드 안내 누락');
function group(source, titles, prefix, omit) {
    return titles.map((title, i) => title === omit ? '' :
        `<article id="${prefix}-${i}"><h3>${md.parseInline(title)}</h3>${render(source, title)}</article>`).join('\n');
}
const contents = topics.map((name, i) =>
    `<a href="#${name === downloads ? 'downloads' : 'topic-' + i}">${md.parseInline(name)}</a>`).join('');
const legend = description(guide, '기능별 찾아보기');
const pages = [
    ['features', '기능', '기능별 사용 범위', `<div class="topics">${contents}</div>` + legend + group(guide, topics, 'topic', downloads)],
    ['downloads', '다운로드·설치', downloads, `<div id="topic-${downloadIndex}">${render(guide, downloads)}</div>`],
    ['products', '제품', products, render(rules, products)],
    ['permissions', '권한', permissions, render(rules, permissions)],
    ['commands', '명령', `원격 명령 ${actions.length}종`, commandTable],
    ['next', '남은 일', '추가 개발과 남은 검수', description(plans) + group(plans, proposals, 'plan')],
];
const html = read('scripts/api-docs/work-guide.html').replace('<!-- date -->', date)
    .replace('<!-- logo -->', read('scripts/api-docs/mark.svg'))
    .replace('<!-- intro -->', () => description(guide))
    .replace('<!-- nav -->', pages.map(([id, label]) => `<a href="#${id}">${label}</a>`).join(''))
    .replace('<!-- content -->', () => pages.map(([id, , title, content], i) =>
        `<section id="${id}"><h2><span>0${i + 1}</span>${title}</h2>\n${content}</section>`).join('\n'));
const output = 'docs/features.html';
if (process.argv.includes('--check')) {
    assert(read(output) === html, '기능 안내가 바뀌었습니다. node scripts/api-docs/work-guide.mjs로 갱신하세요.');
} else writeFileSync(resolve(root, output), html);
console.log(output, '명령', actions.length, '권한', rows(permissions).length, '제품', productIds.length);
