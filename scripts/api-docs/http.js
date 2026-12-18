// A direct URL opens just the requested operation. Swagger's initial hash navigation
// alone does not switch between operations when following links within the page.
const query = new URLSearchParams(location.search);
const { paths, tags } = window.linkSpec;
const items = Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => ({ path, method, op })));
const current = items.find(({ op }) => op.operationId === query.get('op'));
const group = current?.op.tags[0] ?? query.get('group');
const spec = { ...window.linkSpec };
if (tags.some(tag => tag.name === group)) {
    spec.tags = tags.filter(tag => tag.name === group);
    spec.paths = {};
    for (const item of items) {
        if (current ? current === item : item.op.tags.includes(group)) {
            (spec.paths[item.path] ??= {})[item.method] = item.op;
        }
    }
}
if (current) {
    document.title = current.op.summary + ' · Uneekor Link';
    document.querySelector('h1').textContent = current.op.summary;
    const security = current.op.security ?? spec.security;
    const auth = document.createElement('p');
    auth.className = 'tip';
    const controller = security.some(rule => rule.ControllerToken)
        ? (security.every(rule => rule.ControllerToken) ? '필수'
            : current.op.operationId === 'command' ? '제품 조회 시 필수' : '기존 단말') : null;
    auth.textContent = security.length === 0 ? '로그인 헤더가 필요 없는 경로입니다.'
        : security.some(rule => rule.Setup) ? '신규 PC 승인 전  Authorization: LinkSetup <pc_key>  ·  기존 PC  Authorization: Bearer <agent_token>'
        : security.some(rule => rule.Agent) ? 'Authorization: Bearer <agent_token>'
        : 'Authorization: Bearer <access_token>  ·  Client-Id: <client_id>' +
            (controller ? '  ·  ' + controller + '  Link-Controller-Token: <controller_token>' : '');
    document.querySelector('#swagger-ui').before(auth);
    spec.info = { ...spec.info, description: '' };
} else if (group === 'Health') {
    spec.info = { ...spec.info, description: '' };
}

// Never prompt for credentials or submit commands from the docs host.
SwaggerUIBundle({
    dom_id: '#swagger-ui',
    spec,
    validatorUrl: null,
    supportedSubmitMethods: [],
    docExpansion: current ? 'full' : 'list',
    displayOperationId: true,
    defaultModelsExpandDepth: 0,
    plugins: [() => ({ components: { authorizeBtn: () => null, authorizeOperationBtn: () => null } })],
});
