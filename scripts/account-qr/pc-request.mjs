export async function pcRequest(origin, authorization, path = '', body, status = 200) {
    const res = await fetch(origin + '/v1/pc' + path, {
        method: body ? 'POST' : 'GET', redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...(authorization && { Authorization: authorization }) },
        body: JSON.stringify(body),
    });
    if (res.status !== status) throw Object.assign(new Error('Agent ' + path + ' HTTP ' + res.status), { status: res.status });
    if (status !== 204) return res.json();
}
