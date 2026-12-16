import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare } from './compare.mjs';

const hooks = {
    app: {
        path: 'src/hooks/auth-context.tsx',
        before: '                setTelemetryUser(me.data.account_uid);',
        after: '            }',
        call: "                if (__DEV__ && me.result === 'ok') void checkApp(me.data).catch(() => {});",
        name: 'checkApp',
        logout: [
            "@@ -180,2 +183,3 @@",
            "     const logout = useCallback(async () => {",
            "+        beginLogout();",
            "         trackEvent('logout');",
            "@@ -202,2 +206,3 @@",
            "         }",
            "+        endLogout();",
            "     }, [clearSession]);",
        ],
    },
    launcher: {
        path: 'src/features/auth/actions/session.ts',
        before: '    sessionStore.getState().setOwner(owner);',
        after: '    return owner;',
        call: '    void checkOwner().catch(() => {});',
        name: 'checkOwner',
        logout: [
            "@@ -99,2 +102,3 @@",
            " export async function signOutOwner(scope: SignOutScope = 'thisDevice') {",
            "+    if (scope === 'thisDevice') beginLogout();",
            "     const { ownerUid } = sessionStore.getState();",
            "@@ -109,2 +113,3 @@",
            "     deleteOwnerFromVault(ownerUid);",
            "+    if (scope === 'thisDevice') endLogout();",
            " }",
        ],
    },
};

function newFile(path, source) {
    const lines = source.trimEnd().split('\n');
    return [
        'diff --git a/' + path + ' b/' + path,
        'new file mode 100644', '--- /dev/null', '+++ b/' + path,
        '@@ -0,0 +1,' + lines.length + ' @@',
        ...lines.map(line => '+' + line),
    ];
}

// Generate reversible, opt-in patches. Neither client checkout is written by this tool.
export async function patch(role, run) {
    const load = async name => (await readFile(new URL(name + '.ts', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
    const report = (await load('report')).replace('__URL__', run[role])
        .replace('__LAUNCHER_KEY__', role === 'launcher' ? run.launcherKey : '')
        .replace('__SALT__', run.salt).replace('__EXPIRES__', String(run.expires));
    const { path, name, before, call, after } = hooks[role];
    const directory = path.slice(0, path.lastIndexOf('/') + 1);
    const first = role === 'app'
        ? "import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';"
        : 'import {';
    const line = role === 'app' ? 84 : 67;
    const target = run.logout === role;
    const extra = target ? ["+import { beginLogout, endLogout } from './link-account-logout';"] : [];
    return [
        ...newFile(directory + 'link-account-report.ts', report),
        ...(run.logout ? newFile(directory + 'link-account-logout.ts',
            (await load('logout')).replace('__TARGET__', String(target))) : []),
        ...newFile(directory + 'link-account-check.ts', await load(run.logout ? 'logout-' + role : role)),
        'diff --git a/' + path + ' b/' + path, '--- a/' + path, '+++ b/' + path,
        '@@ -1 +1,' + (2 + extra.length) + ' @@',
        ...extra,
        "+import { " + name + " } from './link-account-check';",
        ' ' + first,
        '@@ -' + line + ',2 +' + (line + 1 + extra.length) + ',3 @@',
        ' ' + before, '+' + call, ' ' + after,
        ...(target ? hooks[role].logout : []), '',
    ].join('\n');
}

async function main() {
    const step = process.argv[2];
    if (process.argv.length > 3 || (step && !['logout-app', 'logout-launcher'].includes(step))) {
        console.error('사용법 node scripts/account-live/index.mjs [logout-launcher|logout-app]');
        process.exitCode = 1;
        return;
    }
    const root = fileURLToPath(new URL('../../target/', import.meta.url));
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, 'account-live-'));
    const run = await compare({ logout: step?.slice('logout-'.length) });
    process.once('SIGINT', run.close);
    try {
        for (const role of ['app', 'launcher']) {
            const path = join(dir, role + '.patch');
            await writeFile(path, await patch(role, run));
            const repo = role === 'app' ? 'uneekor-mobileapp' : 'uneekor-launcher-web';
            console.log('git -C ../' + repo + ' apply "' + path + '"');
        }
        console.log('adb reverse --no-rebind tcp:' + run.port + ' tcp:' + run.port);
        console.log('5분 이내에 개발용 Android 앱과 WPF 런처에서 같은 시험 계정으로 로그인하거나 세션을 복원하세요.');
        if (step) console.log('계정 일치 안내가 나온 뒤 지정한 기기에서만 로그아웃하세요.');
        const result = await run.result;
        const labels = {
            match: 'PASS 앱·런처 계정 일치, 서로 다른 클라이언트 확인',
            isolated: 'PASS ' + step + ' 기존 토큰 거절 및 반대쪽 세션 유지 확인',
            failed: '개별 로그아웃 판정 실패. 두 기기의 재조회 결과를 확인하세요.',
            unavailable: '기존 토큰으로 계정 조회를 확인하지 못했습니다.',
            mismatch: '앱과 런처의 계정이 다릅니다.',
            'same-client': '서로 다른 클라이언트가 필요합니다.',
            changed: '검사 도중 계정 또는 기기가 바뀌었습니다. 다시 검사하세요.',
            timeout: '시간 내에 검사를 마치지 못했습니다.',
            cancelled: '검사를 중단했습니다.',
        };
        console.log(labels[result]);
        if (result !== (step ? 'isolated' : 'match')) process.exitCode = 1;
    } finally {
        run.close();
        console.log('이번에 적용한 패치만 위 명령의 apply 뒤에 -R을 붙여 되돌리세요.');
        console.log('이번에 추가한 USB 연결만 해제하세요. adb reverse --remove tcp:' + run.port);
    }
}

if (import.meta.main) await main();
