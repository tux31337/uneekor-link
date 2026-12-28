import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { Marked, Renderer } from 'marked';
import { parse, stringify } from 'yaml';
import SwaggerParser from '@apidevtools/swagger-parser';
import { flows } from './flows.mjs';

const defaultTable = Renderer.prototype.table;
const here = import.meta.dirname;
const root = resolve(here, '../..');
export const output = join(root, 'target/link-api-docs');
const swagger = join(here, 'node_modules/swagger-ui-dist');
// A Windows checkout must verify the same bytes that a Linux runner uploads.
const read = async file => (await readFile(join(root, file), 'utf8')).replaceAll('\r\n', '\n');
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const groups = { SharedPC: 'PC 설치와 등록', Access: '권한 신청과 관리', Controllers: '휴대폰과 이메일 인증',
    Control: 'PC와 명령', Assistant: '리포트와 PC 문장 해석', Health: '서버 상태' };
const guides = {
    index: '시작하기', flows: '시스템 구조', mobile: '모바일 연동', launcher: 'Windows 연동',
    http: 'Swagger', websocket: 'WebSocket',
};
// Keep section links inside the current CloudFront file allowlist.
const menu = [
    ['index'], ['flows'], ['mobile'], ['launcher'],
    ['flows', '#owner', '기기 등록'], ['flows', '#member', '권한 관리'], ['flows', '#command', '원격 제어'],
    ['mobile', '#게임-다운로드와-설치', '게임 다운로드와 설치', 'gameday-update catalog enqueue queue 파일 수신 업데이트'],
    ['mobile', '#리포트-문장-해석', '문장 해석과 연습 기록', 'assistant 평균 조회'],
    ['mobile', '#대화-동기화', '대화 동기화', '/v1/chats/sync syncChats cursor'],
    ['mobile', '#휴대폰-간-리포트-요청', '휴대폰 간 리포트 요청', '/v1/report-devices /v1/report-requests 수신함'],
    ['mobile', '#power-u-생성과-첨부', 'Power-U 생성·첨부·조회', '/v1/report-jobs/by-key files finish report_media 파워유 결과 조회 이미지 영상 재시도'],
    ['http'], ['websocket'], ['index', '#문제-해결', '문제 해결'],
];
const localFiles = ['docs.css', 'docs.js', 'http.js', 'mark.svg'];
const swaggerFiles = ['swagger-ui-bundle.js', 'swagger-ui.css', 'swagger-ui-bundle.js.LICENSE.txt', 'LICENSE', 'NOTICE'];
export const assets = [...Object.keys(guides).map(key => key + '.html'), 'openapi.yaml', 'openapi.json', 'spec.js',
    ...localFiles, ...swaggerFiles];

function navigation(page, routes) {
    const items = menu.map(([id, hash = '', name = guides[id], keywords]) =>
        `<a class="guide" href="${id}.html${hash}"${keywords ? ` data-query="${escape(keywords)}"` : ''}${!hash && id === page ? ' aria-current="page"' : ''}>${name}</a>`).join('');
    const endpoints = Object.entries(groups).map(([tag, title]) =>
        `<section><h3>${title}</h3>${routes.filter(r => r.tag === tag).map(r =>
            `<a class="route" href="${r.url}" title="${escape(r.summary)}" data-query="${escape(r.summary + ' ' + r.operationId)}">
            <span class="${r.method}">${r.method === 'delete' ? 'DEL' : r.method.toUpperCase()}</span><code>${r.path}</code></a>`
        ).join('')}</section>`).join('');
    return `<nav id="sidebar" aria-label="개발 문서">
        <label class="search"><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
        <input id="filter" type="search" placeholder="문서와 API 검색" aria-label="문서와 API 검색"><kbd>/</kbd></label>
        <section class="guides">${items}</section>${endpoints}
        <section><h3>실시간 통신 · /shared</h3>
        <a class="route" href="websocket.html#모바일-앱-구독" data-query="앱 구독 subscribe"><span class="ws">WS</span><code>/v1/app/events</code></a>
        <a class="route" href="websocket.html#agent-접속" data-query="Windows Agent 에이전트 hello"><span class="ws">WS</span><code>/v1/agent</code></a></section>
        <p id="empty" hidden>검색 결과가 없습니다.</p></nav>`;
}

function layout(page, content, routes, spec) {
    const status = `<p class="tip">${escape(spec.info['x-seoul-status'])} <a href="mobile.html#게임-실행-v7-api">게임 실행 v7 API</a></p>`;
    return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${guides[page]} · Uneekor Link</title>
<link rel="icon" href="mark.svg">
${page === 'http' ? '<link rel="stylesheet" href="swagger-ui.css">' : ''}
<link rel="stylesheet" href="docs.css">
</head><body>
<header><div class="bar">
    <button id="menu" type="button" aria-expanded="false" aria-controls="sidebar" aria-label="문서 메뉴"><svg viewBox="0 0 24 24"><path d="M2 5h20M2 12h20M2 19h20"/></svg></button>
    <a class="brand" href="index.html"><img alt="" src="mark.svg" width="31" height="31">Uneekor Link</a>
    <span class="version">${spec.info.version}</span>
    <a class="download" href="openapi.yaml" download><svg viewBox="0 0 24 24"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg>OpenAPI <span>YAML</span></a>
</div></header>
<div class="wrap">${navigation(page, routes)}
<main id="content">${content.replace('</h1>', '</h1>' + status)}</main></div>
<script src="docs.js"></script>
${page === 'http' ? '<script src="swagger-ui-bundle.js"></script><script src="spec.js"></script><script src="http.js"></script>' : ''}
</body></html>`;
}

// Only the integration guides and protocol belong on the docs host. Keep internal logs and test setup in Git.
const destinations = {
    'README.md': 'index.html', 'mobile.md': 'mobile.html', 'launcher.md': 'launcher.html',
    '../integration/mobile.md': 'mobile.html', '../api/websocket.md': 'websocket.html',
    'openapi.yaml': 'http.html', '../api/openapi.yaml': 'http.html',
        '../api/openapi.yaml?op=interpret': 'http.html?op=interpret',
};

function article(markdown) {
    const toc = [];
    const parser = new Marked({ renderer: {
        heading({ depth, tokens, text }) {
            const id = text.toLowerCase().replace(/[^\p{L}\p{N} -]/gu, '').replaceAll(' ', '-');
            if (depth === 2) toc.push(`<a href="#${id}">${escape(text)}</a>`);
            return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>`;
        },
        link({ href, tokens }) {
            const [path, section] = href.split('#');
            const label = this.parser.parseInline(tokens);
            const url = href.startsWith('#') ? href : destinations[path] && destinations[path] + (section ? '#' + section : '');
            return url ? `<a href="${url}">${label}</a>` : label;
        },
        table(token) {
            return `<div class="table-wrap">${defaultTable.call(this, token)}</div>`;
        },
    }});
    const html = parser.parse(markdown);
    return `<article>${html}</article><aside><strong>이 페이지에서</strong>${toc.join('')}</aside>`;
}

// Only include the methods explicitly exposed through the shared proxy.
async function mobileGuide() {
    const [chat, relay] = await Promise.all(['chat-sync', 'report-relay'].map(async name =>
        SwaggerParser.validate(parse(await read('docs/api/' + name + '.yaml')), { resolve: { external: false } })));
    const schemas = new Map();
    for (const [source, method, path] of [
        [chat, 'post', '/v1/chats/sync'],
        [chat, 'post', '/v1/report-devices'],
        [chat, 'get', '/v1/report-requests'],
        [chat, 'post', '/v1/report-requests'],
        [chat, 'post', '/v1/report-requests/{id}'],
        [relay, 'post', '/v1/report-jobs'],
        [relay, 'get', '/v1/report-jobs/{id}'],
        [relay, 'get', '/v1/report-jobs/by-key/{key}'],
        [relay, 'post', '/v1/report-jobs/{id}/stop'],
        [relay, 'post', '/v1/report-jobs/{id}/resume'],
        [relay, 'put', '/v1/report-jobs/{id}/files/{file_id}'],
        [relay, 'post', '/v1/report-jobs/{id}/finish'],
    ]) {
        const op = source.paths[path][method];
        const body = op.requestBody?.content['application/json']?.schema ?? op.requestBody?.content['application/octet-stream']?.schema;
        const response = (op.responses[200] ?? op.responses[202]).content['application/json'].schema;
        const yaml = stringify({ ...(body && { request: body }), response }, { aliasDuplicateObjects: false });
        schemas.set(op.operationId, `<details class="schema"><summary><code>${method.toUpperCase()} ${path}</code> · ${body ? '요청과 ' : ''}응답 필드</summary><pre><code>${escape(yaml)}</code></pre></details>`);
    }
    const page = article(await read('docs/integration/mobile.md'));
    return page.replace(/<!-- link-schema:([\w ]+) -->/g, (_, names) => names.split(' ').map(name => {
        if (!schemas.has(name)) throw new Error('지원하지 않는 모바일 명세 ' + name);
        return schemas.get(name);
    }).join(''));
}

function home(routes, overview, command) {
    const operations = new Map(routes.map(r => [r.operationId, r]));
    const steps = [
        ['Agent', '등록 상태와 Owner 확인', 'readPc'],
        ['런처', '설정에서 QR 발급', 'issueAccessQr'],
        ['앱', '내 권한과 PC 확인', 'previewAccess'],
        ['앱', 'Owner 등록 신청', 'requestAccess'],
        ['런처', '첫 신청자 확인', 'confirmOwner'],
        ['앱', '온라인 PC 조회', 'devices'],
        ['앱', '런처 열기 요청', 'sendCommand'],
        ['앱', '같은 ID로 결과 조회', 'command'],
    ];
    const example = `<div class="example"><div class="caption">GET /shared/v1/commands/{id}</div>
        <pre><code>${escape(JSON.stringify(command, null, 2))}</code></pre></div>`;
    return `<div class="home">
        <div class="kicker">SEOUL · HTTPS / WSS</div>
        <h1>Uneekor Link 개발 가이드</h1>
        <p class="lead">모바일 앱의 기존 로그인으로 PC 목록을 조회하고, QR로 등록한 PC의 런처를 제어합니다.
            <a href="flows.html">시스템 구조 보기 →</a></p>
        <div class="paths">
            <a href="mobile.html"><svg viewBox="0 0 24 24"><rect x="5" y="2" width="14" height="20" rx="3"/><path d="M10 18.5h4"/></svg>
                <strong>모바일 연동</strong><span>PC 제어 · 게임 다운로드 · 대화와 리포트</span></a>
            <a href="launcher.html"><svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4M7 21h10"/></svg>
                <strong>Windows 연동</strong><span>런처 자동 탐색 · 재설치 · QR 등록</span></a>
        </div>
        ${article(overview.slice(overview.indexOf('## 개발 환경 준비'), overview.indexOf('## 연결 주소')))}
        <div class="section-title"><h2>첫 등록부터 창 표시까지</h2><a href="http.html">Swagger UI</a></div>
        <p><a href="flows.html#owner">첫 Owner 등록</a>은 런처에서 확인합니다.
        <a href="flows.html#member">Member 신청</a>은 Owner 앱에서 승인하거나 거절합니다.
        아래 단계를 선택하면 해당 API가 열립니다.</p>
        <div class="walk"><ol>${steps.map(([role, title, id]) => {
            const { url, method, path } = operations.get(id);
            return `<li><a href="${url}"><span class="role">${role}</span><strong>${title}</strong><code>${method.toUpperCase()} ${path}</code></a></li>`;
        }).join('')}</ol>
          ${example}</div>
        <p class="tip"><strong>202 응답은 접수 단계입니다.</strong> 앱은 <a href="websocket.html#모바일-앱-구독">WebSocket 구독</a> 또는 ID 조회에서 <code>succeeded</code>와 <code>window_visible</code>을 확인한 뒤 성공으로 표시합니다.</p>
        ${article(overview.slice(overview.indexOf('## 연결 주소')))}
    </div>`;
}

export async function build(directory = output) {
    const yaml = await read('docs/api/openapi.yaml');
    const spec = parse(yaml);
    await SwaggerParser.validate(structuredClone(spec), { resolve: { external: false } });
    const routes = Object.entries(spec.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => ({
        path, method, ...op, tag: op.tags[0], url: `http.html?op=${op.operationId}`,
    })));
    const command = spec.paths['/v1/commands/{id}'].get.responses[200].content['application/json'].example;
    const pages = {
        index: home(routes, await read('docs/integration/README.md'), command),
        flows: flows(routes),
        mobile: await mobileGuide(),
        launcher: article(await read('docs/integration/launcher.md')),
        websocket: article(await read('docs/api/websocket.md')),
        http: `<div class="http"><h1>Swagger · HTTP API</h1><p>읽기 전용 · <a href="openapi.json" download>OpenAPI JSON 다운로드</a></p><p>기본 주소 <code>${escape(spec.servers[0].url)}</code></p>
        <p>모바일 추가 API는 <a href="mobile.html#게임-다운로드와-설치">다운로드</a> · <a href="mobile.html#대화-동기화">대화</a> · <a href="mobile.html#휴대폰-간-리포트-요청">리포트 요청</a> · <a href="mobile.html#power-u-생성과-첨부">Power-U 생성과 첨부</a> · <a href="mobile.html#power-u-결과-조회">결과 조회</a>에서 확인하세요.</p>
        <div id="swagger-ui"></div></div>`,
    };
    await mkdir(directory, { recursive: true });
    const save = (file, content) => writeFile(join(directory, file), content);
    for (const [page, html] of Object.entries(pages)) await save(page + '.html', layout(page, html, routes, spec));
    await save('openapi.yaml', yaml);
    await save('openapi.json', JSON.stringify(spec, null, 2) + '\n');
    // The packaged site also opens from disk without file:// fetch or third-party requests.
    await save('spec.js', 'window.linkSpec = ' + JSON.stringify(spec) + ';\n');
    for (const file of localFiles) await save(file, await read('scripts/api-docs/' + file));
    for (const file of swaggerFiles) {
        await copyFile(join(swagger, file), join(directory, file));
    }
}

if (import.meta.main) {
    await build();
    console.log('Link API docs:', output);
}
