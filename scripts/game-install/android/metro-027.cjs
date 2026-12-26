const { join } = require('node:path');
const root = process.cwd();
const config = require(join(root, 'metro.config.js'));
const resolve = config.resolver.resolveRequest;
const screens = new Map([
    ['@/features/agent/agent-screen', join(__dirname, 'trial-practice.js')],
    ['@/features/auth/sign-in-screen', join(__dirname, 'trial-login.js')],
]);
config.watchFolders = [...config.watchFolders, __dirname];
config.resolver.resolveRequest = (context, name, platform) => {
    if (name === '@/services/telemetry') return { type: 'sourceFile', filePath: join(root, 'src/services/telemetry/index.web.ts') };
    if (platform === 'android' && screens.has(name)) return { type: 'sourceFile', filePath: screens.get(name) };
    for (const [key, fixture] of screens) {
        if (context.originModulePath !== fixture) continue;
        const original = join(root, 'src', key.slice(2) + '.tsx');
        if (name === './original-agent' || name === './original-login') return { type: 'sourceFile', filePath: original };
        return resolve({ ...context, originModulePath: original }, name, platform);
    }
    return resolve(context, name, platform);
};
module.exports = config;
