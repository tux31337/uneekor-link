// Only the disposable USB build uses this entry and loopback identity.
const { join } = require('node:path');
const root = process.cwd();
const config = require('./metro-dev.cjs');
const resolve = config.resolver.resolveRequest;
const entry = join(__dirname, 'queue-screen.js');
const link = join(root, 'src/data/client/link.ts');
config.watchFolders = [...config.watchFolders, __dirname];
config.resolver.resolveRequest = (context, name, platform) => {
    if (name === '@/features/auth/sign-in-screen') return { type: 'sourceFile', filePath: entry };
    if (context.originModulePath === entry) {
        return resolve({ ...context, originModulePath: link }, name, platform);
    }
    return resolve(context, name, platform);
};
module.exports = config;
