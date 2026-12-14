export type Action = 'launcher.open';
export type CommandState = 'accepted' | 'delivered' | 'running' | 'succeeded' | 'failed' | 'expired' | 'unknown';
export type Outcome = 'simulated_window_visible' | 'window_visible' | 'session_locked' | 'simulator_busy'
    | 'occupancy_unknown' | 'window_not_visible' | 'start_deadline_elapsed' | 'disconnected_before_start' | 'interrupted';

export interface Device {
    id: string;
    name: string;
    online: boolean;
    last_seen_ms: number | null;
    mode: 'simulator' | 'launcher';
    supported_actions: Action[];
}

export interface Command {
    id: string;
    device_id: string;
    action: Action;
    state: CommandState;
    outcome: Outcome | null;
    observed_at_ms: number | null;
    created_at_ms: number;
    start_by_ms: number;
    updated_at_ms: number;
}

export interface Snapshot {
    devices: Device[];
    recent_commands: Command[];
}

export type ConnectionState = 'connecting' | 'live' | 'disconnected';

export class LinkHttpError extends Error {
    readonly status: number;
    readonly code: string;
    readonly retryAfterSeconds?: number;

    constructor(status: number, code: string, retryAfterSeconds?: number) {
        super(code);
        this.name = 'LinkHttpError';
        this.status = status;
        this.code = code;
        this.retryAfterSeconds = retryAfterSeconds;
    }
}

type Credentials = string | { access_token: string; client_id: string };

export function createLinkClient(baseUrl: string, accessToken: () => Credentials | Promise<Credentials>) {
    const origin = new URL(baseUrl);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
    if (origin.protocol !== 'https:' && !(loopback && origin.protocol === 'http:')) {
        throw new Error('HTTPS is required outside loopback');
    }
    if (origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
        throw new Error('Expected a server origin');
    }
    const eventsUrl = new URL('/v1/app/events', origin);
    eventsUrl.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';

    async function credentials() {
        const value = await accessToken();
        return typeof value === 'string' ? { access_token: value, client_id: undefined } : {
            access_token: value.access_token, client_id: value.client_id,
        };
    }

    async function request<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
        const token = await credentials();
        const headers: Record<string, string> = { Authorization: 'Bearer ' + token.access_token };
        if (token.client_id) headers['Client-Id'] = token.client_id;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(origin.origin + path, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!response.ok) {
            const payload = await response.json().catch(() => null);
            const retry = response.headers.get('Retry-After');
            throw new LinkHttpError(response.status, typeof payload?.error === 'string' ? payload.error : 'request_failed',
                retry && /^\d+$/.test(retry) ? Number(retry) : undefined);
        }
        return response.json() as Promise<T>;
    }

    // Mount while the screen is focused and the app is active. Dispose on blur or logout.
    function subscribe(onSnapshot: (value: Snapshot) => void, onState?: (value: ConnectionState) => void): () => void {
        let stopped = false;
        let socket: WebSocket | undefined;
        let retry: ReturnType<typeof setTimeout> | undefined;
        let delayMs = 500;
        function reconnect() {
            if (stopped) return;
            onState?.('disconnected');
            retry = setTimeout(connect, delayMs);
            delayMs = Math.min(delayMs * 2, 10000);
        }
        async function connect() {
            if (stopped) return;
            onState?.('connecting');
            try {
                const token = await credentials();
                if (stopped) return;
                const ws = new WebSocket(eventsUrl.toString());
                socket = ws;
                ws.onopen = () => {
                    if (!stopped) ws.send(JSON.stringify({ type: 'subscribe', ...token }));
                };
                ws.onmessage = (event) => {
                    if (stopped || socket !== ws) return;
                    let value: Snapshot;
                    try {
                        value = JSON.parse(event.data);
                        if (!Array.isArray(value.devices) || !Array.isArray(value.recent_commands)) throw new Error();
                    } catch {
                        ws.close();
                        return;
                    }
                    delayMs = 500;
                    onState?.('live');
                    onSnapshot(value);
                };
                ws.onerror = () => ws.close();
                ws.onclose = () => {
                    if (socket === ws) {
                        socket = undefined;
                        reconnect();
                    }
                };
            } catch {
                reconnect();
            }
        }
        void connect();
        return () => {
            stopped = true;
            clearTimeout(retry);
            socket?.close();
        };
    }

    return {
        devices: () => request<Snapshot>('/v1/devices'),
        approvePairing: (name: string, code: string) => request<{ approved: true }>('/v1/pairings/approve', { name, code }),
        revokeDevice: (deviceId: string) => request<{ revoked: true }>('/v1/devices/' + encodeURIComponent(deviceId), undefined, 'DELETE'),
        command: (id: string) => request<Command>('/v1/commands/' + encodeURIComponent(id)),
        openLauncher: (deviceId: string, requestKey: string) => request<Command>('/v1/commands', {
            device_id: deviceId, action: 'launcher.open', args: {}, request_key: requestKey,
        }),
        subscribe,
    };
}

export type LinkClient = ReturnType<typeof createLinkClient>;
