// Only resolved by the disposable Android trial, never by the mobile project itself.
const React = require('react');
const { Button, Text, View } = require('react-native');
const { default: Config } = require('@/utils/config');
const { getAccountScope } = require('@/data/account-scope');
const db = require('@/data/local-db');
const Agent = require('./original-agent').default;
const seoul = Config.LINK_API_ENDPOINT === 'https://54.180.163.150/shared/027' &&
    Config.REST_API_ENDPOINT?.replace(/\/$/, '') === 'https://api-v2.golfsvc.com/v2';
const { useChatSync } = require('@/features/agent/agent-chats-store');
const { linkClient } = require('@/data/client/link');

async function populate() {
    const uid = getAccountScope();
    const check = () => {
        if (!uid || getAccountScope() !== uid) throw Error('Account changed');
        if (seoul) return;
        if (
            !__DEV__ ||
            uid !== 'synthetic027' ||
            Config.REST_API_ENDPOINT !== 'https://localhost:18444' ||
            Config.LINK_API_ENDPOINT !== 'https://localhost:18443'
        )
            throw Error('Wrong test account or build');
    };
    check();
    if (seoul) {
        const inbox = await linkClient.reportRequests(uid, new AbortController().signal);
        if (!inbox.receiving) throw Error('Trial source phone only');
        check();
    }
    if ((await db.countSessions()) || (await db.getSetting('trial.027'))) throw Error('Not an empty database');
    const ids = [];
    for (const day of [19, 20]) {
        check();
        const at = new Date(seoul ? 2026 : 2024, 11, day, 12).getTime();
        const sessionId = await db.createSession(at);
        ids.push(sessionId);
        await db.setSetting('trial.027', JSON.stringify(ids));
        for (let i = 0; i < (day === 19 ? 2 : 15); i++) {
            check();
            const delta = day === 19 ? 50 : i;
            await db.insertShot({
                sessionId,
                createdAt: at + 1000 * (i + 1),
                clubId: i < 12 ? 'IRON7' : 'DRIVER',
                clubName: null,
                isPutt: false,
                color: null,
                ballSpeed: 47 + delta,
                clubSpeed: 37 + delta,
                launchAngle: 15,
                sideAngle: -2,
                backSpin: 5000,
                sideSpin: -50,
                totalSpin: null,
                carry: 135.25 + delta,
                total: 147.75 + delta,
                sideCarry: i - 6,
                sideTotal: i - 5,
                apex: 26,
                flightTime: 6,
                descentAngle: 40,
                run: 12.5,
                smashFactor: null,
                attackAngle: 4,
                dynamicLoft: 15,
                clubFaceAngle: 0,
                clubPath: -1,
                clubLieAngle: 6,
                spinAxis: null,
                faceToPath: null,
                ballFlightType: 'PULL_HOOK',
                apexDistance: null,
                impactPositionX: 7.7,
                impactPositionY: 5.3,
                landingX: null,
                landingZ: null,
                stopX: null,
                stopZ: null,
                greenStimp: null,
            });
        }
        check();
        await db.finalizeSession(sessionId, at + 20000);
    }
}
module.exports = function TrialPractice(props) {
    const sync = useChatSync();
    const [count, setCount] = React.useState(-1);
    const read = async () => {
        const sessions = await db.listSessions();
        const shots = await Promise.all(sessions.map((s) => db.getSessionShots(s.id)));
        setCount(shots.flat().length);
    };
    React.useEffect(() => {
        if (getAccountScope() && (seoul || getAccountScope() === 'synthetic027')) void read();
    }, []);
    return React.createElement(
        View,
        { style: { flex: 1 } },
        React.createElement(View, { style: { flex: 1 } }, React.createElement(Agent, props)),
        count === 0 && (!seoul || (sync.receiving && sync.inbox?.receiving)) &&
            React.createElement(Button, {
                title: 'Seed trial practice',
                onPress: () => {
                    setCount(-1);
                    void populate().then(read);
                },
            }),
        React.createElement(Text, { style: { color: 'white', marginBottom: 32, textAlign: 'center' } }, (seoul ? 'Link 027 DEV · ' : '') + 'Trial shots ' + count),
    );
};
