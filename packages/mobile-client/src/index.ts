export type Action = 'launcher.open' | 'launcher.minimize' | 'launcher.maximize' | 'launcher.status' | 'device.status'
    | 'gameday.status' | 'gameday.start';
export type CommandState = 'accepted' | 'delivered' | 'running' | 'succeeded' | 'failed' | 'expired' | 'unknown';
export type Outcome = 'simulated_window_visible' | 'window_visible' | 'session_locked' | 'simulator_busy'
    | 'window_normal' | 'window_tray' | 'window_minimized' | 'window_maximized' | 'window_state_unconfirmed'
    | 'device_connected' | 'device_disconnected'
    | 'device_reachable' | 'device_unreachable' | 'device_not_configured' | 'device_status_unknown'
    | 'gameday_running' | 'gameday_stopped' | 'gameday_not_installed' | 'gameday_license_unverified'
    | 'gameday_update_required' | 'gameday_start_failed' | 'gameday_unconfirmed'
    | 'occupancy_unknown' | 'window_not_visible' | 'start_deadline_elapsed' | 'disconnected_before_start' | 'interrupted';

const monitorStates = ['not_configured', 'connected', 'disconnected', 'reachable', 'unreachable', 'unknown'] as const;
export type MonitorState = typeof monitorStates[number];

export interface MonitorStatus {
    state: MonitorState;
    observed_at_ms: number;
}

const launcherStates = ['normal', 'minimized', 'maximized', 'tray', 'unknown'] as const;
export interface LauncherStatus {
    state: typeof launcherStates[number];
    observed_at_ms: number;
}

export interface Device {
    id: string;
    role?: 'owner' | 'member';
    owner_hint?: string;
    name: string;
    online: boolean;
    last_seen_ms: number | null;
    mode: 'simulator' | 'launcher';
    supported_actions: Action[];
    /** Current session only. Older servers, offline PCs and expired observations yield null. */
    monitor: MonitorStatus | null;
    launcher: LauncherStatus | null;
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
    access?: AccessRequest[];
}

export interface AccessRequest {
    id: string;
    device_id: string;
    name: string;
    owner_hint: string;
    applicant_hint: string;
    approved: boolean;
    can_manage: boolean;
}

export interface AccessPreview {
    intent: 'claim' | 'request' | 'pending' | 'owner' | 'member';
    name: string;
    device_id: string | null;
    owner_hint: string | null;
    /** Store before submitting. Null means the current phone already has its own credential. */
    controller_token: string | null;
}

function registrationQr(qr: string): string {
    if (!/^uneekor-link:register:v2:[0-9a-f]{64}$/.test(qr)) throw new Error('Invalid PC sharing QR');
    return qr;
}

function readSnapshot(value: Snapshot): Snapshot {
    if (!Array.isArray(value.devices) || !Array.isArray(value.recent_commands)) throw new Error('Invalid Link snapshot');
    for (const pc of value.devices) {
        const sample = pc.monitor;
        pc.monitor = pc.online && pc.mode === 'launcher' && sample && monitorStates.includes(sample.state)
            && Number.isSafeInteger(sample.observed_at_ms) && sample.observed_at_ms > 0
            ? { state: sample.state, observed_at_ms: sample.observed_at_ms } : null;
        const window = pc.launcher;
        pc.launcher = pc.online && pc.mode === 'launcher' && window && launcherStates.includes(window.state)
            && Number.isSafeInteger(window.observed_at_ms) && window.observed_at_ms > 0
            ? { state: window.state, observed_at_ms: window.observed_at_ms } : null;
    }
    return value;
}

export interface FirstPcPreview {
    name: string;
    controller_token: string;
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
    return clientFor(baseUrl, accessToken, '');
}

export interface PilotAppSession {
    origin: string;
    role: 'app';
    pilot_client_id: string;
    pilot_token: string;
}

/** Only use the separately provisioned app session. Never read a server address from a QR. */
export function createPilotClient(session: PilotAppSession) {
    const { origin, pilot_client_id, pilot_token } = session;
    if (session.role !== 'app' || new URL(origin).protocol !== 'https:' || !/^[a-f0-9]{32}$/.test(pilot_client_id)
        || !/^[a-f0-9]{64}$/.test(pilot_token)) throw new Error('Expected a pilot HTTPS origin and test session');
    return clientFor(origin, () => ({ client_id: pilot_client_id, access_token: pilot_token }), '/pilot');
}

function clientFor(baseUrl: string, accessToken: () => Credentials | Promise<Credentials>, prefix: '' | '/pilot') {
    const origin = new URL(baseUrl);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
    if (origin.protocol !== 'https:' && !(loopback && origin.protocol === 'http:')) {
        throw new Error('HTTPS is required outside loopback');
    }
    if (origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
        throw new Error('Expected a server origin');
    }
    const eventsUrl = new URL(prefix + '/v1/app/events', origin);
    eventsUrl.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';

    async function credentials() {
        const value = await accessToken();
        return typeof value === 'string' ? { access_token: value, client_id: undefined } : {
            access_token: value.access_token, client_id: value.client_id,
        };
    }

    async function request<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST',
        controllerToken?: string): Promise<T> {
        const token = await credentials();
        const headers: Record<string, string> = { Authorization: 'Bearer ' + token.access_token };
        if (token.client_id) headers['Client-Id'] = token.client_id;
        if (controllerToken) headers['Link-Controller-Token'] = controllerToken;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(origin.origin + prefix + path, {
            method,
            redirect: 'error',
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!response.ok) {
            const payload = await response.json().catch(() => null);
            const retry = response.headers.get('Retry-After');
            throw new LinkHttpError(response.status, typeof payload?.error === 'string' ? payload.error : 'request_failed',
                retry && /^\d+$/.test(retry) ? Number(retry) : undefined);
        }
        if (response.status === 204) return undefined as T;
        return response.json() as Promise<T>;
    }

    // Mount while the screen is focused and the app is active. Dispose on blur or logout.
    function subscribe(onSnapshot: (value: Snapshot) => void, onState?: (value: ConnectionState) => void): () => void {
        let stopped = false;
        let socket: WebSocket | undefined;
        let retry: ReturnType<typeof setTimeout> | undefined;
        let idle: ReturnType<typeof setTimeout> | undefined;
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
                // The server sends a full snapshot at least every 30s, even with no commands.
                function armTimeout() {
                    clearTimeout(idle);
                    idle = setTimeout(() => {
                        if (stopped || socket !== ws) return;
                        socket = undefined;
                        ws.close();
                        reconnect();
                    }, 40000);
                }
                armTimeout();
                ws.onopen = () => {
                    if (!stopped && socket === ws) ws.send(JSON.stringify({ type: 'subscribe', ...token }));
                };
                ws.onmessage = (event) => {
                    if (stopped || socket !== ws) return;
                    let value: Snapshot;
                    try {
                        value = readSnapshot(JSON.parse(event.data));
                    } catch {
                        ws.close();
                        return;
                    }
                    delayMs = 500;
                    armTimeout();
                    onState?.('live');
                    if (!stopped) onSnapshot(value);
                };
                ws.onerror = () => ws.close();
                ws.onclose = () => {
                    if (socket === ws) {
                        clearTimeout(idle);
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
            clearTimeout(idle);
            socket?.close();
        };
    }

    function sendCommand(deviceId: string, action: Action, requestKey: string, controllerToken?: string) {
        return request<Command>('/v1/commands', {
            device_id: deviceId, action, args: {}, request_key: requestKey,
        }, 'POST', controllerToken);
    }

    return {
        devices: () => request<Snapshot>('/v1/devices').then(readSnapshot),
        previewAccess: async (qr: string, controllerToken?: string) =>
            request<AccessPreview>('/v1/access/preview', { qr: registrationQr(qr) }, 'POST', controllerToken),
        requestAccess: async (qr: string, controllerToken: string) =>
            request<{ state: 'awaiting_pc' | 'pending' }>('/v1/access/request',
                { qr: registrationQr(qr), controller_token: controllerToken }),
        decideAccess: (id: string, decision: 'approve' | 'reject' | 'revoke', controllerToken: string) =>
            request<void>('/v1/access/' + encodeURIComponent(id), { decision }, 'POST', controllerToken),
        previewFirstPc: async (qr: string) => {
            if (!/^uneekor-link:register:v1:[0-9a-f]{64}$/.test(qr)) throw new Error('Invalid Link registration QR');
            return request<FirstPcPreview>('/v1/first-pc/preview', { qr });
        },
        confirmFirstPc: (qr: string, controllerToken: string) =>
            request<{ default_device_id: string }>('/v1/first-pc/confirm', { qr, controller_token: controllerToken }),
        controllerStatus: (controllerToken: string) =>
            request<{ device_id: string | null }>('/v1/first-pc/status', { controller_token: controllerToken }),
        approvePairing: (name: string, code: string) => request<{ approved: true }>('/v1/pairings/approve', { name, code }),
        revokeDevice: (deviceId: string) => request<{ revoked: true }>('/v1/devices/' + encodeURIComponent(deviceId), undefined, 'DELETE'),
        command: (id: string) => request<Command>('/v1/commands/' + encodeURIComponent(id)),
        sendCommand,
        openLauncher: (deviceId: string, requestKey: string, controllerToken?: string) =>
            sendCommand(deviceId, 'launcher.open', requestKey, controllerToken),
        subscribe,
    };
}

export type LinkClient = ReturnType<typeof createLinkClient>;
