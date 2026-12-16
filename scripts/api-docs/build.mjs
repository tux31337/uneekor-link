import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { Marked, Renderer } from 'marked';
import { parse } from 'yaml';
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
const groups = { SharedPC: 'PC 공유 · 개발 중', FirstPC: '기존 첫 PC 등록', Control: 'PC와 명령', Pairing: '코드 승인 시험', Health: '서버 상태' };
const guides = {
    index: '연동 시작하기', flows: '전체 구조와 통신 흐름',
    mobile: '모바일 앱', launcher: 'launcher-web · launcher-native',
    http: 'HTTP API', websocket: 'WebSocket',
};
const localFiles = ['docs.css', 'docs.js', 'http.js', 'mark.svg'];
const swaggerFiles = ['swagger-ui-bundle.js', 'swagger-ui.css', 'swagger-ui-bundle.js.LICENSE.txt', 'LICENSE', 'NOTICE'];
export const assets = [...Object.keys(guides).map(key => key + '.html'), 'openapi.yaml', 'openapi.json', 'spec.js',
    ...localFiles, ...swaggerFiles];

function navigation(page, routes) {
    const items = Object.entries(guides).map(([id, name]) =>
        `<a class="guide" href="${id}.html"${id === page ? ' aria-current="page"' : ''}>${name}</a>`).join('');
    const endpoints = Object.entries(groups).map(([tag, title]) =>
        `<section><h3>${title}</h3>${routes.filter(r => r.tag === tag).map(r =>
            `<a class="route" href="${r.url}" title="${escape(r.summary)}" data-query="${escape(r.summary + ' ' + r.operationId)}">
            <span class="${r.method}">${r.method === 'delete' ? 'DEL' : r.method.toUpperCase()}</span><code>${r.path}</code></a>`
        ).join('')}</section>`).join('');
    return `<nav id="sidebar" aria-label="개발 문서">
        <label class="search"><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
        <input id="filter" type="search" placeholder="문서와 API 검색" aria-label="문서와 API 검색"><kbd>/</kbd></label>
        <section class="guides">${items}</section>${endpoints}
        <section><h3>실시간 통신</h3>
        <a class="route" href="websocket.html#모바일-앱-구독" data-query="앱 구독 subscribe"><span class="ws">WS</span><code>/v1/app/events</code></a>
        <a class="route" href="websocket.html#런처-접속" data-query="런처 에이전트 hello"><span class="ws">WS</span><code>/v1/agent</code></a></section>
        <p id="empty" hidden>검색 결과가 없습니다.</p></nav>`;
}

function layout(page, content, routes, spec) {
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
<main id="content">${content}</main></div>
<script src="docs.js"></script>
${page === 'http' ? '<script src="swagger-ui-bundle.js"></script><script src="spec.js"></script><script src="http.js"></script>' : ''}
</body></html>`;
}

// Only the integration guides and protocol belong on the docs host. Keep internal logs and test setup in Git.
const destinations = {
    'README.md': 'index.html', 'mobile.md': 'mobile.html', 'launcher.md': 'launcher.html',
    '../integration/mobile.md': 'mobile.html', '../api/websocket.md': 'websocket.html',
    'openapi.yaml': 'http.html',
    '../work/008-device-registration.md#첫-등록-시험-api': 'http.html?group=FirstPC',
    '../work/004-launcher-direct.md#결과와-앱-표시': 'websocket.html#결과-코드',
    '../work/010-launcher-controls.md#명령과-결과': 'websocket.html#결과-코드',
    '../../README.md#앱에서-장비-상태-받기': 'websocket.html#장비-상태-전달',
    '../../packages/mobile-client/src/index.ts': 'http.html?group=Control',
    '../../crates/protocol/src/lib.rs': 'websocket.html#명령-한-건의-왕복',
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
            const url = destinations[href] || (destinations[path] && destinations[path] + (section ? '#' + section : ''));
            return url ? `<a href="${url}">${label}</a>` : label;
        },
        table(token) {
            return `<div class="table-wrap">${defaultTable.call(this, token)}</div>`;
        },
    }});
    const html = parser.parse(markdown);
    return `<article>${html}</article><aside><strong>이 페이지에서</strong>${toc.join('')}</aside>`;
}

function home(routes, overview, command) {
    const link = id => routes.find(r => r.operationId === id).url;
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
    const example = `<div class="example"><div class="caption">GET /v1/commands/{id}</div>
        <pre><code>${escape(JSON.stringify(command, null, 2))}</code></pre></div>`;
    return `<div class="home">
        <div class="kicker">DEVELOPER GUIDE</div>
        <h1>Uneekor Link API</h1>
        <p class="lead">휴대폰과 PC를 등록하고, 앱에서 실행한 명령의 결과를 확인합니다.
            <a href="flows.html">전체 구조와 통신 흐름 보기 →</a></p>
        <div class="paths">
            <a href="mobile.html"><svg viewBox="0 0 24 24"><rect x="5" y="2" width="14" height="20" rx="3"/><path d="M10 18.5h4"/></svg>
                <strong>모바일 앱</strong><span>QR 스캔, 등록 확정, 실시간 구독</span></a>
            <a href="launcher.html"><svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4M7 21h10"/></svg>
                <strong>launcher-web · launcher-native</strong><span>설정 QR 발급, PC 인증, 창과 장비 제어</span></a>
        </div>
        <div class="section-title"><h2>첫 등록부터 창 표시까지</h2><a href="http.html">Swagger UI</a></div>
        <p>새 <code>shared-pc</code> 개발 모드는 <a href="launcher.html#pc-공유-개발-기준">런처 설정</a>에서만 QR을 표시합니다. 등록된 PC에는 스캔 전부터 Owner를 표시하며 <a href="${link('decideAccess')}">추가 사용자 승인과 회수</a>는 Owner 앱에서 처리합니다. <a href="#시험-환경과-지원-빌드">기존 서울 시험 빌드 확인</a></p>
        <div class="walk"><ol>${steps.map(([role, title, id]) =>
          `<li><a href="${link(id)}"><span class="role">${role}</span><strong>${title}</strong><code>${id}</code></a></li>`).join('')}</ol>
          ${example}</div>
        <p class="tip"><strong>202 응답은 접수 단계입니다.</strong> 앱은 <a href="websocket.html#모바일-앱-구독">WebSocket 구독</a> 또는 ID 조회에서 <code>succeeded</code>와 <code>window_visible</code>을 확인한 뒤 성공으로 표시합니다.</p>
        <h2>인증 헤더</h2>
        <p>앱에서 명령을 제출하거나 사용자를 관리할 때 로그인 정보와 제어 기기 자격을 함께 보냅니다.</p>
        <pre><code>Authorization: Bearer &lt;access_token&gt;
Client-Id: &lt;client_id&gt;
Link-Controller-Token: &lt;controller_token&gt;</code></pre>
        <p>공유 모드의 <a href="websocket.html#런처-접속">Agent 연결</a>에는 PC 전용 Bearer만 사용합니다. 기존 서울 v4의 <a href="http.html?group=FirstPC">첫 등록 방식</a>은 런처와 앱의 계정이 같아야 합니다.</p>
        ${article(overview.slice(overview.indexOf('## 시험 환경과 지원 빌드')))}
    </div>`;
}

export async function build(directory = output) {
    const yaml = await read('docs/api/openapi.yaml');
    const spec = parse(yaml);
    await SwaggerParser.validate(structuredClone(spec), { resolve: { external: false } });
    const routes = Object.entries(spec.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => ({
        path, method, ...op, tag: op.tags[0], url: `http.html?op=${op.operationId}`,
    })));
    const mobile = await read('docs/integration/mobile.md');
    const { recent_commands: [command] } = JSON.parse(mobile.match(/```json\s+([\s\S]*?)```/)[1]);
    const pages = {
        index: home(routes, await read('docs/integration/README.md'), command),
        flows: flows(routes),
        mobile: article(mobile),
        launcher: article(await read('docs/integration/launcher.md')),
        websocket: article(await read('docs/api/websocket.md')),
        http: '<div class="http"><h1>HTTP API</h1><p>Swagger UI · 읽기 전용 · <a href="openapi.json" download>OpenAPI JSON 다운로드</a></p><div id="swagger-ui"></div></div>',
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
