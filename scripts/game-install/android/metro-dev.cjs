// The separate DEV application has no production Firebase client. Keep the actual login and PC screens.
const { join } = require('node:path');
const root = process.cwd();
const config = require(join(root, 'metro.config.js'));
const resolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, name, platform) => {
    if (name === '@/services/telemetry') return { type: 'sourceFile', filePath: join(root, 'src/services/telemetry/index.web.ts') };
    return resolve(context, name, platform);
};
module.exports = config;
