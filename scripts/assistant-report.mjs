// All identities and measurements in these tests are synthetic. Only the loopback relay receives them.
export const reportQuestion = '최근 30일 7번 아이언 Power-U 만들어줘';
export const result = {
    report_id: '123',
    url_key: 'abcdefgh1234',
    report_cnt: 1,
    url: 'https://my.uneekor.com/power-u-report?id=123&key=abcdefgh1234',
};

export async function seedReport(db, count = 320) {
    const now = Date.now() - 3000;
    await db.runAsync('INSERT INTO live_range_sessions(id,started_at,ended_at) VALUES (?,?,?)', 3, now - 60000, now);
    for (let i = 0; i <= count; i++) {
        await db.runAsync(
            `INSERT INTO live_range_shots(session_id,created_at,club_id,is_putt,ball_flight_type,
            ball_speed,club_speed,club_face_angle,side_spin,back_spin,side_angle,launch_angle,dynamic_loft,attack_angle,
            impact_position_x,impact_position_y,club_path,club_lie_angle,carry,total,side_carry,descent_angle,apex,flight_time)
            VALUES(3,?,?,0,'PULL_HOOK',70,50,0,-50,2000,-2,12,15,4,7.7,5.3,-1,6,170,185,-3,40,26,7)`,
            now - count + i,
            i === count ? 'DRIVER' : 'IRON7',
        );
    }
}

export function mockReports() {
    const calls = [],
        shots = [];
    let serial = 0,
        session = 0;
    const mock = {
        calls,
        shots,
        mode: 'ok',
        release: null,
        async relay(req, res) {
            const path = req.url.split('/v2/oldmyuneekor/report')[1];
            if (req.method === 'PUT' && path === `/${result.report_id}/user-info`) {
                const form = await new Response(req, { headers: req.headers }).formData();
                calls.push({ path, body: Object.fromEntries(form) });
                return res.end(JSON.stringify({ report_id: result.report_id }));
            }
            if (!['', '/session', '/session/shots'].includes(path)) return res.writeHead(404).end();
            let text = '';
            for await (const chunk of req) text += chunk;
            const body = JSON.parse(text);
            calls.push({ path, body });
            if (mock.mode === 'hold' && path === '/session/shots' && shots.length === 100) {
                await new Promise((resolve) => {
                    mock.release = resolve;
                });
            }
            if (mock.mode === 'lost') return res.destroy();
            if (mock.mode === 'failed') return res.writeHead(422).end();
            if (mock.mode === 'expired') return res.writeHead(401).end();
            if (mock.mode === 'missing')
                return res.writeHead(404).end(JSON.stringify({ key: 'error-oldmyuneekor-member-not-found' }));
            const value =
                path === '/session/shots'
                    ? {
                          shot_ids: body.shots.map((shot) => {
                              shots.push({ ...shot, id: ++serial });
                              return String(serial);
                          }),
                      }
                    : path === '/session'
                      ? { session_id: String(++session) }
                      : result;
            res.writeHead(201).end(JSON.stringify(value));
        },
    };
    return mock;
}
