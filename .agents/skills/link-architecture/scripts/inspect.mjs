// Read the checkout only. Source versions and API schemas are not deployment evidence.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const root = new URL('../../../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const protocol = read('crates/protocol/src/lib.rs');
const project = read('windows/Agent/UneekorLinkAgent.csproj');
const constants = Object.fromEntries(
    [...protocol.matchAll(/^pub const (\w*VERSION|\w+_MS|\w+_SECS): \w+ = ([\d_]+);/gm)]
        .map(([, name, value]) => [name, Number(value.replaceAll('_', ''))])
);
const source = {
    sdk: JSON.parse(read('packages/mobile-client/package.json')).version,
    agent: project.match(/<Version>([^<]+)<\/Version>/)?.[1] ?? null,
    framework: project.match(/<TargetFramework>([^<]+)<\/TargetFramework>/)?.[1] ?? null,
    constants,
};
const report = { source };
const require = createRequire(new URL('scripts/api-docs/package.json', root));
try {
    const { parse } = require('yaml');
    const api = parse(read('docs/api/openapi.yaml'));
    const schemas = api.components.schemas;
    report.openapi = {
        version: api.info.version,
        actions: schemas.Action.enum,
        states: schemas.CommandState.enum,
    };
} catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    console.error('문서 빌드용 yaml 모듈이 없어 명세를 생략합니다. docs/api/openapi.yaml의 Action과 CommandState를 직접 확인하세요.');
}
console.log(JSON.stringify(report, null, 2));
