export type StartAction = `${Product}.start`;
export type Action = 'launcher.open' | 'launcher.minimize' | 'launcher.maximize' | 'launcher.status' | 'device.status'
    | 'launcher.exit' | 'software.status' | 'gameday.status' | StartAction;
export type CommandState = 'accepted' | 'delivered' | 'running' | 'succeeded' | 'failed' | 'expired' | 'unknown';
export type Outcome = 'simulated_window_visible' | 'window_visible' | 'session_locked' | 'simulator_busy'
    | 'window_normal' | 'window_tray' | 'window_minimized' | 'window_maximized' | 'window_state_unconfirmed'
    | 'launcher_exited' | 'launcher_stopped' | 'launcher_already_stopped' | 'launcher_exit_unconfirmed'
    | 'launch_disabled' | 'launcher_not_installed' | 'update_in_progress' | 'software_checked'
    | 'device_connected' | 'device_disconnected'
    | 'device_reachable' | 'device_unreachable' | 'device_not_configured' | 'device_status_unknown'
    | `${Product}_running` | `${Product}_already_running` | SoftwareReason
    | 'conditions_changed' | 'start_failed' | 'start_unconfirmed'
    | 'gameday_stopped' | 'gameday_not_installed' | 'gameday_license_unverified'
    | 'gameday_update_required' | 'gameday_start_failed' | 'gameday_unconfirmed'
    | 'occupancy_unknown' | 'window_not_visible' | 'start_deadline_elapsed' | 'disconnected_before_start' | 'interrupted';

const monitorStates = ['not_configured', 'connected', 'disconnected', 'reachable', 'unreachable', 'unknown'] as const;
export type MonitorState = typeof monitorStates[number];

export interface MonitorStatus {
    state: MonitorState;
    observed_at_ms: number;
}

const launcherStates = ['normal', 'minimized', 'maximized', 'tray', 'stopped', 'unknown'] as const;
export interface LauncherStatus {
    state: typeof launcherStates[number];
    observed_at_ms: number;
    control?: { allow_launch: boolean; installed: boolean; software_revision?: string };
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
    game_install?: boolean;
    game_download?: boolean;
    /** Current session only. Older servers, offline PCs and expired observations yield null. */
    monitor: MonitorStatus | null;
    launcher: LauncherStatus | null;
}

export type DownloadProduct = 'gameday' | 'view' | 'refine' | 'refine_plus';

export interface DownloadOffer {
    product: DownloadProduct;
    state: 'setup' | 'update' | 'current' | 'downloaded' | 'license_required' | 'check_failed';
    release_id: string | null;
    version: string | null;
}

export interface DownloadCatalog {
    pending: boolean;
    products: DownloadOffer[];
}

export type GameInstallRequest =
    | { action: 'start'; request_key: string; release_id: string }
    | { action: 'pause' | 'resume'; request_key: string; job_id: string; seq: number }
    | { action: 'cancel'; request_key: string; job_id: string };

export interface GameInstall {
    device_id: string;
    simulated: boolean;
    install_supported: boolean;
    operation: 'update' | 'setup';
    release_id: string;
    job: null | {
        job_id: string; release_id: string; seq: number; received: number; total: number;
        phase: 'downloading' | 'paused' | 'interrupted' | 'verifying' | 'installing' | 'checking'
            | 'stopped' | 'failed' | 'repair_required' | 'completed';
        reason: string | null; version: string | null; starts: number;
    };
}

export type GameDownload = Omit<GameInstall, 'operation' | 'job'> & {
    simulated: false;
    install_supported: false;
    total: number;
    job: null | (Omit<NonNullable<GameInstall['job']>, 'phase'> & {
        phase: 'downloading' | 'paused' | 'interrupted' | 'verifying' | 'stopped' | 'downloaded';
        starts: 0;
        version: null;
    });
};

export type ViewSetup = { action: 'setup'; request_key: string; release_id: 'view-release-setup-2026.7.30' };
export type RefineUpdate = { action: 'update'; request_key: string; release_id: 'refine_plus-release-update-2.4.3' };
export type SoftwareDownload = Omit<GameDownload, 'release_id' | 'total' | 'job' | 'install_supported'> & {
    install_supported: boolean;
    setup_release?: ViewSetup['release_id'];
    update_release?: RefineUpdate['release_id'];
    job: GameDownload['job'] | GameInstall['job'];
    catalog?: DownloadCatalog;
    release_id: string | null;
    total: number | null;
};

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

const products = ['gameday', 'view', 'refine_plus', 'aimy'] as const;
export type Product = typeof products[number];

export function startAction(product: Product): StartAction {
    if (!products.includes(product)) throw new Error('Invalid Link product');
    return `${product}.start`;
}
export type SoftwareReason = 'login_required' | 'account_mismatch' | 'license_required' | 'refine_only'
    | 'not_installed' | 'update_required' | 'update_in_progress' | 'device_not_configured' | 'device_disconnected'
    | 'registration_required' | 'calibration_required' | 'dual_display_required' | 'session_locked'
    | 'simulator_busy' | 'occupancy_unknown' | 'check_failed';
export interface SoftwareProduct {
    product: Product;
    license: 'valid' | 'missing' | 'refine_only' | 'unknown';
    state: 'ready' | 'blocked' | 'running' | 'starting' | 'unknown';
    reason: SoftwareReason | null;
}

export interface SoftwareReport {
    revision: string;
    expires_at_ms: number;
    products: SoftwareProduct[];
}

export interface CommandPage {
    commands: Command[];
    next_cursor: string | null;
}

/** Only available on a fresh, authenticated single-command GET. Never cache on a device or history row. */
export interface CommandDetail extends Command {
    software?: SoftwareReport;
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function readDetail(cmd: CommandDetail): CommandDetail {
    const report = cmd.software;
    if (report === undefined) return cmd;
    if (cmd.action !== 'software.status' || cmd.state !== 'succeeded' || cmd.outcome !== 'software_checked'
        || !report || !uuid.test(report.revision) || !Number.isSafeInteger(report.expires_at_ms)
        || !Array.isArray(report.products) || report.products.length !== products.length
        || !products.every((product, i) => {
            const row = report.products[i];
            return row?.product === product && ['valid', 'missing', 'refine_only', 'unknown'].includes(row.license)
                && (['ready', 'running', 'starting'].includes(row.state)
                    ? row.license === 'valid' && row.reason === null
                    : ['blocked', 'unknown'].includes(row.state) && typeof row.reason === 'string');
        })) throw new Error('Invalid Link software result');
    return cmd;
}

export interface DeviceSelection {
    selected_device_id: string | null;
}

export interface Snapshot {
    /** Absent on servers predating account selection. */
    selected_device_id?: string | null;
    devices: Device[];
    recent_commands: Command[];
    access?: AccessRequest[];
}

export type AccessDecision = 'approve' | 'reject' | 'revoke' | 'withdraw' | 'leave';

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

export interface UnlinkPreview {
    device_id: string;
    name: string;
    member_count: number;
    pending_count: number;
    confirmation_id: string;
    expires_in: number;
}

export interface Controller {
    id: string;
    name: string;
    last_used_ms: number | null;
}

export interface ControllerList {
    controllers: Controller[];
    current_id: string | null;
    registered_before: boolean;
    otp_available: boolean;
    limit: number;
}

export type ControllerOperation =
    | { purpose: 'register'; name: string }
    | { purpose: 'replace'; target_id: string; name: string }
    | { purpose: 'unlink'; target_id: string };

export interface ControllerChallenge {
    challenge_id: string;
    email_hint: string;
    /** Keep separate from the active credential until confirmation. Null for unlink. */
    controller_token: string | null;
    expires_in: number;
    resend_after: number;
}

export interface ControllerChallengeStatus {
    confirmed: boolean;
    controller_id: string | null;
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
        const control = window?.control;
        if (pc.launcher && typeof control?.allow_launch === 'boolean' && typeof control.installed === 'boolean') {
            pc.launcher.control = { allow_launch: control.allow_launch, installed: control.installed };
            if (pc.launcher.state !== 'stopped' && control.software_revision && uuid.test(control.software_revision)
                && pc.supported_actions.includes('software.status')) {
                pc.launcher.control.software_revision = control.software_revision;
            }
        }
        if (pc.launcher?.state === 'stopped') pc.monitor = null;
    }
    return value;
}

export interface FirstPcPreview {
    name: string;
    controller_token: string;
}

export type ConnectionState = 'connecting' | 'live' | 'disconnected';

export interface ReportShot {
    id: number;
    clubId: string | null;
    isPutt: boolean;
    ballFlightType: string | null;
    ballSpeed: number | null;
    clubSpeed: number | null;
    clubFaceAngle: number | null;
    sideSpin: number | null;
    backSpin: number | null;
    sideAngle: number | null;
    launchAngle: number | null;
    dynamicLoft: number | null;
    attackAngle: number | null;
    impactPositionX: number | null;
    impactPositionY: number | null;
    clubPath: number | null;
    clubLieAngle: number | null;
    carry: number | null;
    total: number | null;
    sideCarry: number | null;
    descentAngle: number | null;
    apex: number | null;
    flightTime: number | null;
}

export interface ReportInput {
    request_key: string;
    name: string;
    sessions: { id: number; date: string; ball: 'PREMIUM' | 'MEDIUM'; shots: ReportShot[] }[];
}

export interface ReportResult {
    report_id: string;
    url_key: string;
    url: string;
    report_cnt: number;
}

export interface ReportStatus {
    job_id: string;
    state: 'queued' | 'sending' | 'stopping' | 'paused' | 'auth_required' | 'unknown' | 'failed' | 'profile_missing' | 'done';
    phase: 'report' | 'session' | 'shots' | 'done';
    sent: number;
    total: number;
    result?: ReportResult;
}

export class LinkHttpError extends Error {
    readonly field?: string;
    readonly status: number;
    readonly code: string;
    readonly retryAfterSeconds?: number;

    constructor(status: number, code: string, retryAfterSeconds?: number, field?: string) {
        super(code);
        this.field = field;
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

function sharedOrigin(baseUrl: string) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.port || ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
        || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        throw new Error('Expected the configured public HTTPS origin');
    }
    return url.origin;
}

/** Only use with a /shared deployment configured for the existing accounts/info API. */
export function createSharedAccountClient(trustedOrigin: string, login: () => Promise<{ access_token: string; client_id: string }>) {
    return clientFor(sharedOrigin(trustedOrigin), async () => {
        const { access_token, client_id } = await login();
        if (!client_id || !access_token || /^[a-f0-9]{64}$/i.test(access_token)) {
            throw new Error('Expected an app login for shared PC access');
        }
        return { access_token, client_id };
    }, '/shared');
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

/** Issued separately from the SDK. Never use the launcher's login or the app's account token. */
export interface SharedTestSession {
    role: 'shared-test';
    test_client_id: string;
    test_token: string;
}

/** Supply the trusted HTTPS origin from the build. No URL is read from the session or registration QR. */
export function createSharedTestClient(trustedOrigin: string, session: SharedTestSession) {
    const { test_client_id, test_token } = session;
    if (session.role !== 'shared-test' || typeof test_client_id !== 'string' || !/^[a-f0-9]{32}$/.test(test_client_id)
        || typeof test_token !== 'string' || !/^[a-f0-9]{64}$/.test(test_token)) {
        throw new Error('Expected a public HTTPS origin and a separate shared test session');
    }
    return clientFor(sharedOrigin(trustedOrigin), () => ({ client_id: test_client_id, access_token: test_token }), '/shared');
}

function clientFor(baseUrl: string, accessToken: () => Credentials | Promise<Credentials>, prefix: '' | '/pilot' | '/shared') {
    const origin = new URL(baseUrl);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
    if (origin.protocol !== 'https:' && !(loopback && origin.protocol === 'http:')) {
        throw new Error('HTTPS is required outside loopback');
    }
    if (origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
        throw new Error('Expected a server origin');
    }
    const eventsUrl = new URL(prefix + '/v1/app/events', origin);
    let version = '6';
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
        if (path.endsWith('/gameday-update?catalog=true')) {
            headers['Link-Refine-Update'] = '1';
            headers['Link-View-Setup'] = '1';
        }
        if (prefix !== '/pilot' && (path === '/v1/devices' || path.startsWith('/v1/commands'))) headers['Link-Protocol'] = version;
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
                retry && /^\d+$/.test(retry) ? Number(retry) : undefined,
                typeof payload?.field === 'string' ? payload.field : undefined);
        }
        if (response.status === 204) return undefined as T;
        // Old servers interpret an unknown version as v4. Discover v7 via the normal first GET.
        if (prefix !== '/pilot' && path === '/v1/devices') {
            version = response.headers.get('Link-Protocol') === '7' ? '7' : '6';
        }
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
                if (prefix !== '/pilot') eventsUrl.search = '?version=' + version;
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
        createReportJob: (input: ReportInput) => request<ReportStatus>('/v1/report-jobs', input),
        reportJobByKey: (requestKey: string) => request<ReportStatus>('/v1/report-jobs/by-key/' + encodeURIComponent(requestKey)),
        reportJob: (jobId: string) => request<ReportStatus>('/v1/report-jobs/' + encodeURIComponent(jobId)),
        stopReportJob: (jobId: string) => request<ReportStatus>('/v1/report-jobs/' + encodeURIComponent(jobId) + '/stop', {}),
        resumeReportJob: (jobId: string) => request<ReportStatus>('/v1/report-jobs/' + encodeURIComponent(jobId) + '/resume', {}),
        selectedDevice: () => request<DeviceSelection>('/v1/selected-device'),
        selectDevice: (deviceId: string) => request<DeviceSelection>('/v1/selected-device', { device_id: deviceId }, 'PUT'),
        clearSelectedDevice: () => request<DeviceSelection>('/v1/selected-device', undefined, 'DELETE'),
        devices: async () => {
            const previous = version;
            const snapshot = await request<Snapshot>('/v1/devices');
            return readSnapshot(previous === version ? snapshot : await request<Snapshot>('/v1/devices'));
        },
        previewAccess: async (qr: string, controllerToken?: string, controllerName?: string) =>
            request<AccessPreview>('/v1/access/preview', { qr: registrationQr(qr), controller_name: controllerName },
                'POST', controllerToken),
        controllers: (controllerToken?: string) =>
            request<ControllerList>('/v1/controllers', undefined, 'GET', controllerToken),
        gameDownload: (deviceId: string, controllerToken: string, control?: GameInstallRequest) =>
            request<GameDownload>('/v1/devices/' + encodeURIComponent(deviceId) + '/gameday-update',
                control, control ? 'POST' : 'GET', controllerToken),
        softwareDownload: (deviceId: string, controllerToken: string, control?: GameInstallRequest | RefineUpdate | ViewSetup) =>
            request<SoftwareDownload>('/v1/devices/' + encodeURIComponent(deviceId) + '/gameday-update?catalog=true',
                control, control ? 'POST' : 'GET', controllerToken),
        gameInstall: (deviceId: string, controllerToken: string, control?: GameInstallRequest) =>
            request<GameInstall>('/v1/devices/' + encodeURIComponent(deviceId) + '/gameday-install',
                control, control ? 'POST' : 'GET', controllerToken),
        requestControllerChallenge: (operation: ControllerOperation) =>
            request<ControllerChallenge>('/v1/controllers/challenges', operation),
        confirmControllerChallenge: (id: string, code: string, controllerToken: string | null) =>
            request<void>('/v1/controllers/challenges/' + encodeURIComponent(id) + '/confirm',
                { code, controller_token: controllerToken ?? undefined }),
        controllerChallenge: (id: string) =>
            request<ControllerChallengeStatus>('/v1/controllers/challenges/' + encodeURIComponent(id)),
        cancelControllerChallenge: (id: string) =>
            request<void>('/v1/controllers/challenges/' + encodeURIComponent(id), undefined, 'DELETE'),
        requestAccess: async (qr: string, controllerToken: string) =>
            request<{ state: 'awaiting_pc' | 'pending' }>('/v1/access/request',
                { qr: registrationQr(qr), controller_token: controllerToken }),
        decideAccess: (id: string, decision: AccessDecision, controllerToken: string) =>
            request<void>('/v1/access/' + encodeURIComponent(id), { decision }, 'POST', controllerToken),
        previewUnlink: (deviceId: string, controllerToken: string) =>
            request<UnlinkPreview>('/v1/devices/' + encodeURIComponent(deviceId) + '/unlink/preview',
                {}, 'POST', controllerToken),
        unlinkDevice: (deviceId: string, confirmationId: string, controllerToken: string) =>
            request<void>('/v1/devices/' + encodeURIComponent(deviceId) + '/unlink',
                { confirmation_id: confirmationId }, 'POST', controllerToken),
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
        commandHistory: ({ cursor, limit }: { cursor?: string; limit?: number } = {}) => {
            const query: string[] = [];
            if (cursor !== undefined) query.push('cursor=' + encodeURIComponent(cursor));
            if (limit !== undefined) query.push('limit=' + encodeURIComponent(String(limit)));
            return request<CommandPage>('/v1/commands' + (query.length ? '?' + query.join('&') : ''));
        },
        command: (id: string, controllerToken?: string) =>
            request<CommandDetail>('/v1/commands/' + encodeURIComponent(id), undefined, 'GET', controllerToken).then(readDetail),
        softwareStatus: (deviceId: string, requestKey: string, controllerToken: string) =>
            sendCommand(deviceId, 'software.status', requestKey, controllerToken),
        startSoftware: (deviceId: string, product: Product, requestKey: string, controllerToken: string) => {
            if (version !== '7') throw new LinkHttpError(409, 'unsupported_action');
            return sendCommand(deviceId, startAction(product), requestKey, controllerToken);
        },
        sendCommand,
        openLauncher: (deviceId: string, requestKey: string, controllerToken?: string) =>
            sendCommand(deviceId, 'launcher.open', requestKey, controllerToken),
        /** Call only after the Owner confirms the PC name and remote launch policy. */
        exitLauncher: (deviceId: string, requestKey: string, controllerToken: string) =>
            sendCommand(deviceId, 'launcher.exit', requestKey, controllerToken),
        subscribe,
    };
}

export type LinkClient = ReturnType<typeof createLinkClient>;
