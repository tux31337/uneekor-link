const base = 'https://api-v2.golfsvc.com/v2';
export const accountUrl = base + '/accounts/info';

export function validHeader(value, limit) {
    return typeof value === 'string' && value.length <= limit && /^[!-~]+$/.test(value);
}

export function sharedApi(local, web) {
    // Never forward the launcher key to a deployment URL or an overridden test endpoint.
    if (local.LINK_ACCOUNT_URL !== accountUrl || web.NEXT_PUBLIC_REST_API_ENDPOINT !== base) {
        throw new Error('Link와 런처 웹의 공유 API 주소를 확인하세요.');
    }
    if (!validHeader(web.NEXT_PUBLIC_API_KEY, 8192)) {
        throw new Error('런처 웹 .env의 NEXT_PUBLIC_API_KEY를 확인하세요.');
    }
    return { endpoint: accountUrl, key: web.NEXT_PUBLIC_API_KEY };
}
