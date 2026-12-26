// Loaded only by the loopback emulator. Do not modify the mobile checkout or its Metro config.
const { join } = require('node:path');
const root = process.cwd();
const config = require(join(root, 'metro.config.js'));
const scan = join(root, 'src/features/agent/pc-connect-screen.tsx');
const camera = join(root, 'src/features/agent/components/qr-camera.tsx');
const fixture = join(__dirname, 'trial-camera.js');
const practice = join(__dirname, 'trial-practice.js');
const agent = join(root, 'src/features/agent/agent-screen.tsx');
const resolve = config.resolver.resolveRequest;
config.watchFolders = [...config.watchFolders, __dirname];
config.resolver.resolveRequest = (context, name, platform) => {
    if (platform === 'android' && process.env.LINK_CHAT_ANDROID === '1' && name === '@/features/agent/agent-screen')
        return { type: 'sourceFile', filePath: practice };
    if (context.originModulePath === practice) {
        if (name === './original-agent') return { type: 'sourceFile', filePath: agent };
        return resolve({ ...context, originModulePath: agent }, name, platform);
    }
    if (platform === 'android' && context.originModulePath === scan && name === './components/qr-camera')
        return { type: 'sourceFile', filePath: fixture };
    if (context.originModulePath === fixture) {
        if (name === './original-camera') return { type: 'sourceFile', filePath: camera };
        return resolve({ ...context, originModulePath: camera }, name, platform);
    }
    return resolve(context, name, platform);
};
module.exports = config;
