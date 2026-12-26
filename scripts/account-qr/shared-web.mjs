import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Mount the real Link settings component, native queries and WebView bridge without starting
// the full Next app, which would also initialize unrelated account and update services.
export async function buildSettings(folder, { switchAccount = false, gameEvents = false, web } = {}) {
    const root = (web ? web + '/' :
        fileURLToPath(new URL('../../../uneekor-launcher-web/', import.meta.url))).replaceAll('\\', '/');
    const require = createRequire(root + 'package.json');
    const { build } = await import(pathToFileURL(require.resolve('vite')));
    const entry = root + 'src/shared-wpf.tsx';
    const settings = root + 'src/queries/settings/shared-wpf.ts';
    const image = root + 'src/shared-wpf-image.ts';
    const software = root + 'src/shared-wpf-software.ts';
    const navigation = root + 'src/shared-wpf-navigation.ts';
    const files = new Map([
        [entry, `
            import { createRoot } from 'react-dom/client';
            import { QueryClientProvider } from '@tanstack/react-query';
            import { queryClient } from '@/lib/query/query-client';
            import { sessionStore } from '@/lib/auth/session-store';
            import { setLauncherLanguage } from '@/lib/locale/locale-store';
            import { LinkSettingsPage } from '@/features/uneekor-link';
            ${gameEvents ? `
                import { CommercialEvents } from '@/features/play/components/commercial-events';
                import { SoftwareStatusEvents } from '@/features/software/components/software-status-events';
                import { useLeavePlay, useSoftwareExitEvent } from '@/features/play/hooks/use-software-exit';
                import { useSoftwareRunStore } from '@/features/software';
                window.runningGame = () => useSoftwareRunStore.getState().running?.software ?? null;
                window.starts = [];
                window.chrome.webview.addEventListener('message', e => {
                    const message = JSON.parse(e.data);
                    if (message.message === 'commercialNotification') window.starts.push(message.data);
                });
                function PlayEvents() {
                    useSoftwareExitEvent(useLeavePlay());
                    return <><CommercialEvents /><SoftwareStatusEvents /></>;
                }
            ` : ''}

            setLauncherLanguage('ko');
            const signIn = uid => sessionStore.getState().setOwner({ auth: { account_uid: uid }, keepSignedIn: false });
            signIn('three');
            if (${switchAccount}) window.switchLauncherAccount = uid => {
                sessionStore.getState().signOut();
                signIn(uid);
            };
            createRoot(document.querySelector('main')).render(
                <QueryClientProvider client={queryClient}>
                    <LinkSettingsPage />
                    ${gameEvents ? '<PlayEvents />' : ''}
                </QueryClientProvider>
            );
        `],
        [settings, "export * from './native/link-settings'; export * from './native/launcher-info';"],
        [image, "import * as m from 'next/dist/shared/lib/image-external'; export default m.default?.default ?? m.default;"],
        [software, "export * from './features/software/store/software-run-store'; export * from './features/software/actions/commercial-start';"],
        // Keep the WebView on the test origin and record the routes requested by the real handlers.
        [navigation, `
            import { useSyncExternalStore } from 'react';
            window.gameRoutes = [];
            const listeners = new Set();
            function navigate(method, href) {
                window.gameRoutes.push(method + ' ' + href);
                window.history[method + 'State'](null, '', href);
                for (const notify of listeners) notify();
            }
            const router = {
                push: href => navigate('push', href),
                replace: href => navigate('replace', href),
            };
            export const useRouter = () => router;
            const subscribe = notify => { listeners.add(notify); return () => listeners.delete(notify); };
            export const usePathname = () => useSyncExternalStore(subscribe, () => window.location.pathname);
        `],
    ]);
    const bundle = await build({
        root, configFile: false, envFile: false, publicDir: false, logLevel: 'error',
        plugins: [{
            name: 'shared-wpf', enforce: 'pre',
            resolveId(id) { if (files.has(id)) return id; },
            load(id) { return files.get(id); },
        }],
        resolve: { alias: [
            { find: /^@\/queries\/settings$/, replacement: settings },
            { find: /^@\/features\/software$/, replacement: gameEvents ? software : root + 'src/features/software/store/software-run-store.ts' },
            ...(gameEvents ? [
                { find: /^@\/features\/tpc$/, replacement: root + 'src/features/tpc/store/tpc-session-store.ts' },
                { find: 'next/navigation', replacement: navigation },
            ] : []),
            { find: /^@\/lib\/auth$/, replacement: root + 'src/lib/auth/session-store.ts' },
            { find: 'next/image', replacement: image },
            { find: '@', replacement: root + 'src' },
        ] },
        define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
        build: { write: false, rollupOptions: { input: entry } },
    });
    await writeFile(join(folder, 'app.js'), bundle.output.find(chunk => chunk.isEntry).code);
    await writeFile(join(folder, 'index.html'),
        '<!doctype html><html lang="ko"><meta charset="utf-8"><main></main><script type="module" src="app.js"></script></html>');
}
