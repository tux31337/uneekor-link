// Client-only. This module has no transport, prompt parser, account selector or DB opener.
import type { CalendarDay } from './index';

const clubs = [
    'DRIVER', 'WOOD2', 'WOOD3', 'WOOD4', 'WOOD5', 'WOOD6', 'WOOD7', 'WOOD8', 'WOOD9', 'WOOD11',
    ...Array.from({ length: 9 }, (_, i) => 'HYBRID' + (i + 1)),
    ...Array.from({ length: 9 }, (_, i) => 'IRON' + (i + 1)),
    'WEDGE_P', 'WEDGE_A', 'WEDGE_G', 'WEDGE_S', 'WEDGE_L', 'WEDGE_46', 'WEDGE_48',
    'WEDGE_50', 'WEDGE_52', 'WEDGE_54', 'WEDGE_56', 'WEDGE_58', 'WEDGE_60',
];
const flights = [
    'STRAIGHT', 'DRAW', 'FADE', 'HOOK', 'SLICE',
    'PULL', 'PULL_DRAW', 'PULL_FADE', 'PULL_HOOK', 'PULL_SLICE',
    'PUSH', 'PUSH_DRAW', 'PUSH_FADE', 'PUSH_HOOK', 'PUSH_SLICE',
];

// Explicit column, stored unit and validity. An invalid metric never removes a valid
// measurement of another metric on the same swing. Carry is the eligibility gate.
const metrics = {
    carry: ['carry', 'm', 'positive'],
    total: ['total', 'm', 'positive'],
    ball_speed: ['ball_speed', 'm/s', 'positive'],
    club_speed: ['club_speed', 'm/s', 'positive'],
    launch_angle: ['launch_angle', '°', 'signed'],
    side_angle: ['side_angle', '°', 'signed'],
    back_spin: ['back_spin', 'rpm', 'signed'],
    side_spin: ['side_spin', 'rpm', 'signed'],
    total_spin: ['total_spin', 'rpm', 'nonnegative'],
    smash_factor: ['smash_factor', '', 'positive'],
    attack_angle: ['attack_angle', '°', 'signed'],
    dynamic_loft: ['dynamic_loft', '°', 'signed'],
    club_path: ['club_path', '°', 'signed'],
    club_face_angle: ['club_face_angle', '°', 'signed'],
    face_to_path: ['face_to_path', '°', 'signed'],
    spin_axis: ['spin_axis', '°', 'signed'],
    descent_angle: ['descent_angle', '°', 'signed'],
    club_lie_angle: ['club_lie_angle', '°', 'optix'],
    apex: ['apex', 'm', 'nonnegative'],
    apex_distance: ['apex_distance', 'm', 'nonnegative'],
    flight_time: ['flight_time', 's', 'positive'],
    side_total: ['side_total', 'm', 'signed'],
    side_carry: ['side_carry', 'm', 'signed'],
    run: ['run', 'm', 'signed'],
} as const;
const comparisons = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
const functions = { avg: 'AVG', min: 'MIN', max: 'MAX', sum: 'SUM', count: 'COUNT' } as const;
const speedUnits = ['mph', 'yd/s', 'km/h', 'm/s'] as const;
type Speed = typeof speedUnits[number];
type Units = { distance?: 'meter' | 'yard'; speed?: Speed };
type Metric = keyof typeof metrics;
type Aggregation = { field: Metric; function: keyof typeof functions };
type Category = 'club' | 'ball_flight_type';
type NumericFilter = { field: Metric; unit?: 'display' | 'yd' | Exclude<Speed, 'm/s'> } & (
    | { operator: keyof typeof comparisons; value: number }
    | { operator: 'between'; value: [number, number] }
    | { operator: 'in'; value: number[] }
);
export type ShotFilter = NumericFilter
    | { field: Category; operator: 'eq' | 'neq'; value: string }
    | { field: Category; operator: 'in'; value: string[] };
export const MAX_SHOT_LIST_LIMIT = 50;
export type ShotAggregatePlan = { filters: ShotFilter[]; aggregations: Aggregation[]; group_by?: 'club' };
export type ShotListPlan = {
    filters: ShotFilter[];
    list: { order_by: Metric | 'created_at'; direction: 'asc' | 'desc'; limit: number };
};
export type ShotRatioPlan = { filters: ShotFilter[]; ratio: { numerator_filters: ShotFilter[] }; group_by?: 'club' };
export type ShotPlan = ShotAggregatePlan | ShotListPlan | ShotRatioPlan;
type ShotPeriod =
    | { period_days: number; date?: never; calendar_month?: never; relative_day?: never }
    | { date: CalendarDay; period_days?: never; calendar_month?: never; relative_day?: never }
    | { calendar_month: 'current' | 'previous'; period_days?: never; date?: never; relative_day?: never }
    | { relative_day: 'yesterday'; period_days?: never; date?: never; calendar_month?: never };
type PlanFor<V> = V extends 1 ? ShotAggregatePlan : ShotPlan;
export type ShotQuery = ShotPlan & ShotPeriod;
export type ShotInterpretation<V extends 1 | 2 = 2> =
    | { status: 'ready'; intent: 'query_shots'; args: PlanFor<V> & ShotPeriod }
    | { status: 'clarify'; missing: ['shot_period']; args: PlanFor<V> }
    | { status: 'clarify'; missing: ['distance_metric'] };

function keys(value: unknown, required: string[], optional: string[] = []): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return (proto === Object.prototype || proto === null)
        && required.every(key => Object.hasOwn(value, key))
        && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function list(value: unknown, min: number, max: number): value is unknown[] {
    return Array.isArray(value) && value.length >= min && value.length <= max
        && Object.keys(value).length === value.length;
}

const numeric = (v: unknown): v is number => typeof v === 'number' && Math.abs(v) <= 1_000_000;
const integer = (v: unknown, min: number, max: number): v is number =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

function validFilter(v: unknown): v is ShotFilter {
    if (!keys(v, ['field', 'operator', 'value'], ['unit'])) return false;
    const { field, operator, value, unit } = v;
    if (typeof field !== 'string' || typeof operator !== 'string') return false;
    if (field === 'club' || field === 'ball_flight_type') {
        if ('unit' in v) return false;
        const labels = field === 'club' ? clubs : flights;
        const known = (item: unknown) => typeof item === 'string' && labels.includes(item);
        return operator === 'in'
            ? list(value, 1, 8) && new Set(value).size === value.length && value.every(known)
            : (operator === 'eq' || operator === 'neq') && known(value);
    }
    if (!Object.hasOwn(metrics, field)) return false;
    const base = metrics[field as Metric][1];
    if ('unit' in v && !(base === 'm' && (unit === 'display' || unit === 'yd'))
        && !(base === 'm/s' && (unit === 'display' || unit === 'mph' || unit === 'yd/s' || unit === 'km/h'))) return false;
    if (operator === 'between') return list(value, 2, 2) && value.every(numeric) && value[0] <= value[1];
    if (operator === 'in') return list(value, 1, 8) && new Set(value).size === value.length && value.every(numeric);
    return Object.hasOwn(comparisons, operator) && numeric(value);
}

function validPlan(v: Record<string, unknown>) {
    const { filters, aggregations, list: order, ratio } = v;
    if (('group_by' in v && v.group_by !== 'club') || !list(filters, 0, 6)
        || ['aggregations', 'list', 'ratio'].filter(k => Object.hasOwn(v, k)).length !== 1) return false;
    let predicates = filters;
    if ('ratio' in v) {
        if (!keys(ratio, ['numerator_filters']) || !list(ratio.numerator_filters, 1, 6 - filters.length)) return false;
        predicates = [...filters, ...ratio.numerator_filters];
    }
    const fields = new Set<string>();
    for (const f of predicates) {
        if (!validFilter(f) || fields.has(f.field)) return false;
        fields.add(f.field);
    }
    if ('ratio' in v) return true;
    if ('list' in v) {
        return !('group_by' in v) && keys(order, ['order_by', 'direction', 'limit'])
            && typeof order.order_by === 'string' && (order.order_by === 'created_at' || Object.hasOwn(metrics, order.order_by))
            && (order.direction === 'asc' || order.direction === 'desc') && integer(order.limit, 1, MAX_SHOT_LIST_LIMIT);
    }
    if (!list(aggregations, 1, 8)) return false;
    const pairs = new Set<string>();
    for (const a of aggregations) {
        if (!keys(a, ['field', 'function']) || typeof a.field !== 'string' || !Object.hasOwn(metrics, a.field)
            || typeof a.function !== 'string' || !Object.hasOwn(functions, a.function)) return false;
        const pair = a.field + '/' + a.function;
        if (pairs.has(pair)) return false;
        pairs.add(pair);
    }
    return true;
}

const outputs = ['aggregations', 'list', 'ratio', 'group_by'];
export function isShotPlan(value: unknown): value is ShotPlan {
    return keys(value, ['filters'], outputs) && validPlan(value);
}

export function isShotQuery(value: unknown): value is ShotQuery {
    const periods = ['period_days', 'date', 'calendar_month', 'relative_day'];
    if (!keys(value, ['filters'], [...outputs, ...periods]) || !validPlan(value)
        || periods.filter(k => Object.hasOwn(value, k)).length !== 1) return false;
    if ('period_days' in value) return integer(value.period_days, 1, 90);
    if ('calendar_month' in value) return value.calendar_month === 'current' || value.calendar_month === 'previous';
    if ('relative_day' in value) return value.relative_day === 'yesterday';
    const d = value.date;
    if (!keys(d, ['month', 'day'], ['year']) || !integer(d.month, 1, 12) || !integer(d.day, 1, 31)
        || ('year' in d && !integer(d.year, 1970, 9999))) return false;
    return new Date(Date.UTC(Number(d.year ?? 2000), d.month - 1, d.day)).getUTCDate() === d.day;
}

// This check belongs at the transport boundary. A local picker can supply the same
// query directly, without fabricating an assistant reply.
export function isShotInterpretation(value: unknown, version: 1): value is ShotInterpretation<1>;
export function isShotInterpretation(value: unknown, version?: 1 | 2): value is ShotInterpretation;
export function isShotInterpretation(value: unknown, version: 1 | 2 = 2): value is ShotInterpretation {
    if (version !== 1 && version !== 2) return false;
    if (keys(value, ['status', 'intent', 'args'])) {
        return value.status === 'ready' && value.intent === 'query_shots' && isShotQuery(value.args)
            && (version === 2 || ('aggregations' in value.args && !value.args.relative_day));
    }
    if (!keys(value, ['status', 'missing'], ['args']) || value.status !== 'clarify' || !list(value.missing, 1, 1)) return false;
    if (value.missing[0] === 'distance_metric') return !('args' in value);
    return value.missing[0] === 'shot_period' && isShotPlan(value.args) && (version === 2 || 'aggregations' in value.args);
}

// The host resolves local dates on the same device that supplied time_zone. Calendar arithmetic
// keeps daylight-saving days intact. A yearless leap day can be eight years back at a century.
function rangeOf(query: ShotQuery, now: number) {
    const today = new Date(now);
    const year = today.getFullYear();
    if (!Number.isSafeInteger(now) || !Number.isFinite(year)) throw Error('Invalid query time');
    if (query.date) {
        const { year: explicit, month, day } = query.date;
        for (let y = explicit ?? year; y >= (explicit ?? year - 8); --y) {
            const start = new Date(y, month - 1, day);
            if (start.getTime() <= now && start.getMonth() === month - 1 && start.getDate() === day) {
                return { from: start.getTime(), to: Math.min(now, new Date(y, month - 1, day + 1).getTime() - 1) };
            }
        }
        throw Error('Invalid or future shot date');
    }
    if (query.calendar_month) {
        const month = today.getMonth() - (query.calendar_month === 'previous' ? 1 : 0);
        return { from: new Date(year, month, 1).getTime(), to: Math.min(now, new Date(year, month + 1, 1).getTime() - 1) };
    }
    if (query.relative_day) {
        return {
            from: new Date(year, today.getMonth(), today.getDate() - 1).getTime(),
            to: new Date(year, today.getMonth(), today.getDate()).getTime() - 1,
        };
    }
    return { from: new Date(year, today.getMonth(), today.getDate() - query.period_days + 1).getTime(), to: now };
}

function displayUnit(field: Metric, units: Units) {
    const base = metrics[field][1];
    if (base === 'm') return units.distance === 'yard' ? 'yd' : units.distance === 'meter' ? 'm' : undefined;
    if (base === 'm/s') return units.speed && speedUnits.includes(units.speed) ? units.speed : undefined;
    return base;
}

export class ShotUnitRequired extends Error {
    readonly field: Metric;
    constructor(field: Metric) {
        super('Shot comparison unit required');
        this.field = field;
    }
}

function boundValues(filter: ShotFilter, units: Units): (string | number)[] {
    const values = Array.isArray(filter.value) ? filter.value : [filter.value];
    if (!('unit' in filter)) return values;
    const unit = filter.unit === 'display' ? displayUnit(filter.field, units) : filter.unit;
    if (!unit) throw new ShotUnitRequired(filter.field);
    return (values as number[]).map(value => {
        switch (unit) {
            case 'yd':
            case 'yd/s': return value * 0.9144;
            case 'mph': return value * 0.44704;
            case 'km/h': return value / 3.6;
            default: return value;
        }
    });
}

function display(field: Metric, value: number | null, units: Units) {
    const unit = displayUnit(field, units) ?? metrics[field][1];
    if (value === null) return { unit, value };
    switch (unit) {
        case 'yd':
        case 'yd/s': return { unit, value: value / 0.9144 };
        case 'mph': return { unit, value: value / 0.44704 };
        case 'km/h': return { unit, value: value * 3.6 };
        default: return { unit, value };
    }
}

function measurement(field: Metric) {
    const [name, , rule] = metrics[field];
    const col = 'sh.' + name;
    const extra = { positive: ' > 0', nonnegative: ' >= 0', optix: ' <> 99999', signed: '' }[rule];
    const valid = `typeof(${col}) IN ('integer','real') AND ${col} BETWEEN -${Number.MAX_VALUE} AND ${Number.MAX_VALUE}`;
    return `CASE WHEN ${valid}${extra ? ' AND ' + col + extra : ''} THEN ${col} END AS ${name}`;
}

const slots = (length: number) => Array(length).fill('?').join(', ');

function column(field: ShotFilter['field']) {
    if (field === 'club') return 'club_id';
    if (field === 'ball_flight_type') return 'ball_flight_type';
    return metrics[field][0];
}

function predicate(filter: ShotFilter, units: Units, params: (string | number)[]) {
    const name = column(filter.field);
    const values = boundValues(filter, units);
    params.push(...values);
    const op = filter.operator;
    if (op === 'between') return name + ' BETWEEN ? AND ?';
    if (op === 'in') return `${name} IN (${slots(values.length)})`;
    return `${name} ${comparisons[op]} ?`;
}

function listMetrics(args: ShotListPlan) {
    const fields = new Set<Metric>(['carry', 'total', 'ball_speed', 'smash_factor']);
    if (args.list.order_by !== 'created_at') fields.add(args.list.order_by);
    for (const { field } of args.filters) {
        if (field !== 'club' && field !== 'ball_flight_type') fields.add(field);
    }
    return [...fields];
}

// The list, denominator and aggregates share one eligibility gate. Normalize missing
// measurements before applying any predicate, including negative comparisons.
function statement(args: ShotQuery, from: number, to: number, units: Units) {
    const numerator = 'ratio' in args ? args.ratio.numerator_filters : [];
    const filters = [...args.filters, ...numerator];
    const fields = new Set<Metric>(['carry']);
    for (const { field } of filters) {
        if (field !== 'club' && field !== 'ball_flight_type') fields.add(field);
    }
    const params: (string | number)[] = [100];
    const columns = ['sh.club_id'];
    if ('list' in args || filters.some(f => f.field === 'ball_flight_type')) {
        columns.push(`CASE WHEN sh.ball_flight_type IN (${slots(flights.length)}) THEN sh.ball_flight_type END AS ball_flight_type`);
        params.push(...flights);
    }
    params.push(from, to, ...clubs);

    const conditions = ['carry IS NOT NULL'];
    const grouped = 'group_by' in args && args.group_by === 'club';
    const select = grouped ? ['club_id'] : [];
    let tail = grouped ? 'GROUP BY club_id' : '';
    let limit = grouped ? clubs.length : 1;
    if ('list' in args) {
        const { order_by: order, direction } = args.list;
        const projected = listMetrics(args);
        for (const field of projected) fields.add(field);
        columns.push('sh.id AS shot_id', 'sh.session_id', 'sh.created_at');
        select.push('shot_id', 'session_id', 'created_at', 'club_id', 'ball_flight_type', ...projected.map(column));
        const key = order === 'created_at' ? 'created_at' : column(order);
        if (order !== 'created_at' && order !== 'carry') conditions.push(key + ' IS NOT NULL');
        const ties = order === 'created_at' ? 'shot_id DESC' : 'created_at DESC, shot_id DESC';
        tail = `ORDER BY ${key} ${direction === 'asc' ? 'ASC' : 'DESC'}, ${ties}`;
        limit = args.list.limit;
    } else if ('ratio' in args) {
        // SELECT parameters precede WHERE parameters. Keep clubs with no
        // measured shots visible, and count both sets in the same snapshot.
        const measured = numerator.map(f => column(f.field) + ' IS NOT NULL').join(' AND ');
        const matching = numerator.map(f => predicate(f, units, params)).join(' AND ');
        select.push('COUNT(*) AS base_count', `COUNT(CASE WHEN ${measured} THEN 1 END) AS total_count`,
            `COUNT(CASE WHEN ${matching} THEN 1 END) AS matched_count`);
    } else {
        for (const [i, { field, function: fn }] of args.aggregations.entries()) {
            fields.add(field);
            const name = column(field);
            const count = `COUNT(${name}) AS n_${name}`;
            if (!select.includes(count)) select.push(count);
            if (fn !== 'count') select.push(`${functions[fn]}(${name}) AS v${i}`);
        }
    }
    for (const filter of args.filters) conditions.push(predicate(filter, units, params));
    columns.push(...Array.from(fields, measurement));
    let output = `SELECT ${select.join(', ')} FROM swings WHERE ${conditions.join(' AND ')} ${tail} LIMIT ?`;
    if ('ratio' in args) {
        // Use real division on the counts from the same statement. NULLIF
        // distinguishes no measured shots from a measured zero percent.
        const rate = 'CAST(matched_count AS REAL) / NULLIF(total_count, 0)';
        output = `SELECT ${grouped ? 'club_id' : 'NULL AS club_id'}, total_count, matched_count,
            base_count - total_count AS unmeasured_count, ${rate} AS ratio, (${rate}) * 100 AS percentage
            FROM (${output})`;
    }
    const sql = `WITH recent AS (
        SELECT id, mode FROM live_range_sessions ORDER BY started_at DESC, id DESC LIMIT ?
    ), swings AS (
        SELECT ${columns.join(', ')}
        FROM recent s JOIN live_range_shots sh ON sh.session_id = s.id
        WHERE s.mode = 'range' AND sh.is_putt = 0 AND typeof(sh.created_at) = 'integer'
          AND sh.created_at BETWEEN ? AND ? AND sh.club_id IN (${slots(clubs.length)})
    )
    ${output}`;
    params.push(limit);
    return { sql, params };
}

interface ShotDatabase {
    getAllAsync<T>(sql: string, ...bindings: (number | string)[]): Promise<T[]>;
}
export interface ShotContext {
    getAccountScope(): string | null;
    getAuthGeneration(): number;
    getDb(): Promise<ShotDatabase>;
    units(): Units;
    now?(): number;
}
type Row = Record<`n_${string}` | `v${number}`, number | null> & { club_id?: string };

function resultFor(row: Row, args: ShotAggregatePlan, units: Units) {
    const values = args.aggregations.map(({ field, function: fn }, i) => {
        const count = row[`n_${metrics[field][0]}`];
        const value = fn === 'count' ? count : row[`v${i}`];
        if (count === null || !Number.isSafeInteger(count) || count < 0 || (value !== null && !Number.isFinite(value))) {
            throw Error('Invalid shot aggregate');
        }
        return { field, function: fn, count, value, display: fn === 'count' ? { unit: 'count', value } : display(field, value, units) };
    });
    return { club: row.club_id ?? null, values };
}

type ListRow = {
    shot_id: number; session_id: number; created_at: number; club_id: string; ball_flight_type: string | null;
} & Partial<Record<Metric, number | null>>;

function listItem(row: ListRow, projected: Metric[], units: Units) {
    const { shot_id, session_id, created_at, club_id: club, ball_flight_type } = row;
    if (![shot_id, session_id, created_at].every(Number.isSafeInteger) || !clubs.includes(club)
        || (ball_flight_type !== null && !flights.includes(ball_flight_type))) throw Error('Invalid shot identity');
    const values = projected.map(field => {
        const value = row[metrics[field][0]];
        if (value === undefined || (value !== null && !Number.isFinite(value))) throw Error('Invalid shot measurement');
        return { field, value, display: display(field, value, units) };
    });
    return { shot_id, session_id, created_at, club, ball_flight_type, values };
}

type RatioRow = {
    club_id: string | null; total_count: number; matched_count: number; unmeasured_count: number;
    ratio: number | null; percentage: number | null;
};

function ratioFor({ club_id: club, total_count, matched_count, unmeasured_count, ratio, percentage }: RatioRow) {
    if (![total_count, matched_count, unmeasured_count].every(n => Number.isSafeInteger(n) && n >= 0)
        || matched_count > total_count || (club !== null && !clubs.includes(club))) throw Error('Invalid shot counts');
    if (total_count === 0 ? ratio !== null || percentage !== null
        : !numeric(ratio) || ratio < 0 || ratio > 1 || percentage !== ratio * 100) throw Error('Invalid shot ratio');
    return { club, total_count, matched_count, unmeasured_count, ratio, percentage };
}

function byClub(a: { club: string | null }, b: { club: string | null }) {
    return clubs.indexOf(a.club!) - clubs.indexOf(b.club!);
}

function copyFilters(filters: ShotFilter[]) {
    return filters.map(f => Array.isArray(f.value) ? { ...f, value: [...f.value] } as ShotFilter : { ...f });
}

function snapshot(input: ShotQuery): ShotQuery {
    const filters = copyFilters(input.filters);
    if ('list' in input) return { ...input, filters, list: { ...input.list } };
    if ('ratio' in input) return { ...input, filters, ratio: { numerator_filters: copyFilters(input.ratio.numerator_filters) } };
    return { ...input, filters, aggregations: input.aggregations.map(a => ({ ...a })) };
}

export type ShotListItem = ReturnType<typeof listItem>;
export type ShotRatioRow = ReturnType<typeof ratioFor>;
type RangeResult<P extends ShotPlan> = { args: P & ShotPeriod; from: number; to: number };
export type ShotAggregateResult = RangeResult<ShotAggregatePlan> & { groups: ReturnType<typeof resultFor>[] };
export type ShotListResult = RangeResult<ShotListPlan> & { shots: ShotListItem[] };
export type ShotRatioResult = RangeResult<ShotRatioPlan> & { ratios: ShotRatioRow[] };
export type ShotResult = ShotAggregateResult | ShotListResult | ShotRatioResult;

/** Capture before sending the message. Abort the signal on cancel, replacement or screen exit.
 * The host's generation also changes on logout and re-login to the same account. */
export function createShotReader(ctx: ShotContext, signal: AbortSignal) {
    const account = ctx.getAccountScope();
    const generation = ctx.getAuthGeneration();
    const current = () => !!account && !signal.aborted && ctx.getAuthGeneration() === generation && ctx.getAccountScope() === account;
    function read(input: ShotAggregatePlan & ShotPeriod): Promise<ShotAggregateResult | undefined>;
    function read(input: ShotListPlan & ShotPeriod): Promise<ShotListResult | undefined>;
    function read(input: ShotRatioPlan & ShotPeriod): Promise<ShotRatioResult | undefined>;
    function read(input: unknown): Promise<ShotResult | undefined>;
    async function read(input: unknown): Promise<ShotResult | undefined> {
        if (!current()) return;
        if (!isShotQuery(input)) throw Error('Invalid shot query');
        // Snapshot the validated JSON before yielding so the displayed conditions match the bound values.
        const args = snapshot(input);
        if (args.date) args.date = { ...args.date };
        const units = { ...ctx.units() };
        const { from, to } = rangeOf(args, ctx.now?.() ?? Date.now());
        const { sql, params } = statement(args, from, to, units);
        if (!current()) return;
        try {
            const db = await ctx.getDb();
            if (!current()) return;
            if ('list' in args) {
                const rows = await db.getAllAsync<ListRow>(sql, ...params);
                if (!current()) return;
                const projected = listMetrics(args);
                return { args, from, to, shots: rows.map(row => listItem(row, projected, units)) };
            }
            if ('ratio' in args) {
                const rows = await db.getAllAsync<RatioRow>(sql, ...params);
                if (!current()) return;
                return { args, from, to, ratios: rows.map(ratioFor).sort(byClub) };
            }
            const rows = await db.getAllAsync<Row>(sql, ...params);
            if (!current()) return;
            const groups = rows.map(row => resultFor(row, args, units));
            if (args.group_by) groups.sort(byClub);
            return { args, from, to, groups };
        } catch (error) {
            if (current()) throw error;
        }
    }
    return read;
}
