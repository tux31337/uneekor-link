use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

// The second column is the Power-U measurement contract. The first is used only
// when reading an older Link DEV request, never to infer a Power-U value.
const METRICS: &[(&str, &str)] = &[
    ("ballSpeed", "ball_speed"),
    ("clubSpeed", "club_speed"),
    ("clubFaceAngle", "club_face_angle"),
    ("sideSpin", "side_spin"),
    ("backSpin", "back_spin"),
    ("sideAngle", "side_angle"),
    ("launchAngle", "launch_angle"),
    ("dynamicLoft", "dynamic_loft"),
    ("attackAngle", "attack_angle"),
    ("impactPositionX", "impact_x"),
    ("impactPositionY", "impact_y"),
    ("clubPath", "club_path"),
    ("clubLieAngle", "club_lie"),
    ("carry", "carry_distance"),
    ("total", "total_distance"),
    ("sideCarry", "side_distance"),
    ("descentAngle", "decent_angle"),
    ("apex", "apex"),
    ("flightTime", "flight_time"),
];

pub(crate) fn club(id: &str) -> Option<(usize, usize, String)> {
    let numbered = |prefix: &str, start: usize, offset: usize| {
        let n = id.strip_prefix(prefix)?.parse::<usize>().ok()?;
        (id == format!("{prefix}{n}") && (start..=9).contains(&n)).then(|| offset + n)
    };
    let wedges = [
        "G", "P", "S", "L", "46", "48", "50", "52", "54", "56", "58", "60",
    ];
    let (kind, code) = match id {
        "DRIVER" => (0, 0),
        "PUTTER" => (5, 40),
        _ if id.starts_with("WOOD") => (1, numbered("WOOD", 2, 0)? - 1),
        _ if id.starts_with("HYBRID") => (2, numbered("HYBRID", 1, 8)?),
        _ if id.starts_with("IRON") => (3, numbered("IRON", 1, 17)?),
        _ => (
            4,
            27 + wedges
                .iter()
                .position(|w| Some(*w) == id.strip_prefix("WEDGE_"))?,
        ),
    };
    let name = match code {
        27 => "WEDGE_GAP",
        28 => "WEDGE_PITCHING",
        29 => "WEDGE_SAND",
        30 => "WEDGE_LOB",
        _ => id,
    };
    Some((kind, code, name.into()))
}

pub(crate) fn date(s: &str) -> bool {
    if s.len() != 10
        || !s.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 => b == b'-',
            _ => b.is_ascii_digit(),
        })
    {
        return false;
    }
    let (Ok(y), Ok(m), Ok(d)) = (
        s[..4].parse::<u32>(),
        s[5..7].parse::<usize>(),
        s[8..].parse::<u32>(),
    ) else {
        return false;
    };
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    (1970..=9999).contains(&y)
        && (1..=12).contains(&m)
        && d > 0
        && d <= [
            0,
            31,
            28 + u32::from(leap),
            31,
            30,
            31,
            30,
            31,
            31,
            30,
            31,
            30,
            31,
        ][m]
}

fn fields(v: &Value, allowed: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str())))
}
fn id(v: &Value) -> Option<u64> {
    v.as_u64().filter(|n| (1..=9007199254740991).contains(n))
}

pub(super) struct Plan {
    pub key: String,
    pub report: Value,
    pub user_info: BTreeMap<String, String>,
    pub groups: Vec<Value>,
    pub total: usize,
    pub files: Vec<super::media::File>,
}

pub(super) fn plan(body: &Value) -> Result<Plan, String> {
    let key = body["request_key"]
        .as_str()
        .and_then(|s| s.parse::<uuid::Uuid>().ok())
        .filter(|k| !k.is_nil())
        .ok_or("request_key")?
        .to_string();
    let sessions = body["sessions"]
        .as_array()
        .filter(|s| !s.is_empty() && s.len() <= 100)
        .ok_or("sessions")?;
    let requested = body.get("report_request_id").is_some();
    for (i, s) in sessions.iter().enumerate() {
        if s.get("ended_date").is_some() != requested
            || requested && !s["ended_date"].as_str().is_some_and(date)
        {
            return Err(format!("sessions[{i}].ended_date"));
        }
    }
    // Select a single format for the entire job. Never retry a malformed
    // Power-U request through the mobile converter.
    let mobile = sessions[0].get("id").is_some();
    let mut user_info = BTreeMap::new();
    for (field, value) in body.as_object().ok_or("body")? {
        let text = match (field.as_str(), value.as_str()) {
            ("request_key" | "report_request_id" | "name" | "sessions", _) => continue,
            ("webcam" | "swingoptix" | "uid", _) if !mobile => continue,
            ("user_hand", Some(s @ ("L" | "R"))) => s,
            ("user_gender", Some(s @ ("M" | "F" | "N"))) => s,
            ("user_name", Some(s))
                if !s.trim().is_empty()
                    && s.chars().count() <= 255
                    && !s.contains(char::is_control) =>
            {
                s.trim()
            }
            ("user_hand" | "user_gender" | "user_name", _) => return Err(field.clone()),
            _ => return Err("body".into()),
        };
        user_info.insert(field.clone(), text.to_owned());
    }
    if mobile {
        return mobile_plan(body, key, sessions, user_info);
    }
    let mut report = json!({});
    for field in ["name", "webcam", "swingoptix", "uid"] {
        if let Some(value) = body.get(field) {
            let text = value.as_str().ok_or(field)?;
            if text.chars().count() > 255 || field == "swingoptix" && !matches!(text, "O" | "X") {
                return Err(field.into());
            }
            report[field] = value.clone();
        }
    }
    if requested
        && !report["name"]
            .as_str()
            .is_some_and(|n| !n.trim().is_empty() && n.len() <= 256)
    {
        return Err("name".into());
    }
    let mut session_ids = HashSet::new();
    let mut shot_ids = HashSet::new();
    let mut groups = Vec::with_capacity(sessions.len());
    let mut files = Vec::new();
    for (i, s) in sessions.iter().enumerate() {
        let p = format!("sessions[{i}]");
        if !fields(
            s,
            &[
                "client_created_date",
                "client_session_id",
                "name",
                "show",
                "color",
                "club_type",
                "club",
                "club_name",
                "ball_type",
                "ball_name",
                "ended_date",
                "shots",
            ],
        ) {
            return Err(p);
        }
        let sid = client_id(&s["client_session_id"])
            .filter(|id| session_ids.insert(*id))
            .ok_or_else(|| format!("{p}.client_session_id"))?;
        if !s["client_created_date"].as_str().is_some_and(date) {
            return Err(format!("{p}.client_created_date"));
        }
        if !matches!(s["show"].as_u64(), Some(0 | 1)) {
            return Err(format!("{p}.show"));
        }
        for field in [
            "name",
            "color",
            "club_type",
            "club",
            "club_name",
            "ball_type",
            "ball_name",
        ] {
            let max = if field == "color" { 50 } else { 255 };
            if !s[field]
                .as_str()
                .is_some_and(|t| !t.trim().is_empty() && t.chars().count() <= max)
            {
                return Err(format!("{p}.{field}"));
            }
        }
        let shots = s["shots"]
            .as_array()
            .filter(|a| !a.is_empty() && shot_ids.len() + a.len() <= 2000)
            .ok_or_else(|| format!("{p}.shots"))?;
        let mut batch = Vec::with_capacity(shots.len());
        for (j, v) in shots.iter().enumerate() {
            let q = format!("{p}.shots[{j}]");
            const OPTIONAL: &[&str] = &[
                "optix_x",
                "optix_y",
                "lie_angle",
                "sensor_name",
                "shot_type",
            ];
            if !v.as_object().is_some_and(|o| {
                o.keys().all(|k| {
                    matches!(
                        k.as_str(),
                        "client_shot_id" | "client_session_id" | "show" | "type" | "media"
                    ) || OPTIONAL.contains(&k.as_str())
                        || METRICS.iter().any(|(_, dest)| dest == k)
                })
            }) {
                return Err(q);
            }
            let shot = client_id(&v["client_shot_id"])
                .filter(|id| shot_ids.insert(*id))
                .ok_or_else(|| format!("{q}.client_shot_id"))?;
            if v["client_session_id"] != sid {
                return Err(format!("{q}.client_session_id"));
            }
            if !matches!(v["show"].as_u64(), Some(0 | 1)) {
                return Err(format!("{q}.show"));
            }
            if !v["type"]
                .as_str()
                .is_some_and(|t| !t.trim().is_empty() && t.chars().count() <= 20)
            {
                return Err(format!("{q}.type"));
            }
            for &(_, field) in METRICS {
                if !v[field].is_number() {
                    return Err(format!("{q}.{field}"));
                }
            }
            for &field in OPTIONAL {
                if v.get(field)
                    .is_some_and(|x| !x.as_str().is_some_and(|s| s.chars().count() <= 50))
                {
                    return Err(format!("{q}.{field}"));
                }
            }
            let mut item = v.clone();
            if let Some(media) = item.as_object_mut().unwrap().remove("media") {
                super::media::power_u(shot, media, &mut files)
                    .ok_or_else(|| format!("{q}.media"))?;
            }
            batch.push(item);
        }
        let session: serde_json::Map<_, _> = s
            .as_object()
            .unwrap()
            .iter()
            .filter(|(k, _)| !matches!(k.as_str(), "ended_date" | "shots"))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        groups.push(json!({"session":session, "shots":batch}));
    }
    Ok(Plan {
        key,
        report,
        user_info,
        groups,
        files,
        total: shot_ids.len(),
    })
}

// Power-U stores both IDs in BIGINT. Do not round them through a JS number
// or allow two spellings of the same ID to claim different attachments.
fn client_id(v: &Value) -> Option<&str> {
    let s = v.as_str()?;
    let id = s.parse::<i64>().ok()?;
    (id >= 0 && id.to_string() == s).then_some(s)
}

fn mobile_plan(
    body: &Value,
    key: String,
    sessions: &[Value],
    user_info: BTreeMap<String, String>,
) -> Result<Plan, String> {
    let name = body["name"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 256)
        .ok_or("name")?;
    let mut session_ids = HashSet::new();
    let mut shot_ids = HashSet::new();
    let mut groups: Vec<Value> = vec![];
    let mut files = Vec::new();
    for (i, s) in sessions.iter().enumerate() {
        let p = format!("sessions[{i}]");
        if !fields(s, &["id", "date", "ball", "shots", "ended_date"]) {
            return Err(p);
        }
        let sid = id(&s["id"])
            .filter(|n| session_ids.insert(*n))
            .ok_or_else(|| format!("{p}.id"))?;
        let day = s["date"]
            .as_str()
            .filter(|s| date(s))
            .ok_or_else(|| format!("{p}.date"))?;
        let ball = match s["ball"].as_str() {
            Some("PREMIUM") => "0",
            Some("MEDIUM") => "3",
            _ => return Err(format!("{p}.ball")),
        };
        let mut by_club = HashMap::new();
        let shots = s["shots"]
            .as_array()
            .filter(|a| !a.is_empty())
            .ok_or_else(|| format!("{p}.shots"))?;
        if shot_ids.len() + shots.len() > 2000 {
            return Err(format!("{p}.shots"));
        }
        for (j, v) in shots.iter().enumerate() {
            let q = format!("{p}.shots[{j}]");
            if !v.as_object().is_some_and(|o| {
                o.keys().all(|k| {
                    matches!(
                        k.as_str(),
                        "id" | "clubId" | "ballFlightType" | "isPutt" | "media"
                    ) || METRICS.iter().any(|(a, _)| a == k)
                })
            }) {
                return Err(q);
            }
            let shot = id(&v["id"])
                .filter(|n| shot_ids.insert(*n))
                .ok_or_else(|| format!("{q}.id"))?;
            let c = v["clubId"].as_str().unwrap_or_default();
            let (kind, code, label) = club(c).ok_or_else(|| format!("{q}.clubId"))?;
            // Both Power-U columns are BIGINT. The source ID is at most 2^53-1 and
            // the stable club codes occupy two digits, so the pair fits in i64.
            let client = format!("{sid}{code:02}");
            let shape = v["ballFlightType"].as_str().unwrap_or_default();
            if !matches!(
                shape,
                "STRAIGHT"
                    | "DRAW"
                    | "FADE"
                    | "HOOK"
                    | "SLICE"
                    | "PULL"
                    | "PUSH"
                    | "PULL_HOOK"
                    | "PULL_DRAW"
                    | "PULL_FADE"
                    | "PULL_SLICE"
                    | "PUSH_HOOK"
                    | "PUSH_DRAW"
                    | "PUSH_FADE"
                    | "PUSH_SLICE"
            ) {
                return Err(format!("{q}.ballFlightType"));
            }
            let putt = v["isPutt"].as_bool().ok_or_else(|| format!("{q}.isPutt"))?;
            let mut item = json!({
                "client_shot_id": shot.to_string(), "client_session_id": client,
                "show": 1, "type": shape.replace('_',"").to_ascii_lowercase(),
                "shot_type": if putt {"putting"} else {"normal"}
            });
            if let Some(media) = v.get("media") {
                let model = super::media::plan(shot, media, &mut files)
                    .ok_or_else(|| format!("{q}.media"))?;
                if let Some(model) = model {
                    item["sensor_name"] = json!(model.to_string());
                }
            }
            for &(src, dest) in METRICS {
                if !v[src].is_number() {
                    return Err(format!("{q}.{src}"));
                }
                item[dest] = v[src].clone();
            }
            let index = *by_club.entry(c).or_insert_with(|| {
                let colors = ["7EB1E7", "E5A970", "42A96F", "E56060", "9B69D8", "86DAE2"];
                groups.push(json!({
                    "session": {
                        "client_created_date": day, "client_session_id": client,
                        "name": format!("{day} {label}"), "show": 1,
                        "color": colors[groups.len()%colors.len()],
                        "club_type": kind.to_string(), "club": code.to_string(),
                        "club_name": label, "ball_type": ball, "ball_name": s["ball"]
                    },
                    "shots": []
                }));
                groups.len() - 1
            });
            groups[index]["shots"].as_array_mut().unwrap().push(item);
        }
    }
    let mut report = json!({"name": name});
    if files.iter().any(|f| f.endpoint == "videos") {
        report["swingoptix"] = json!("O");
    }
    Ok(Plan {
        key,
        report,
        user_info,
        groups,
        files,
        total: shot_ids.len(),
    })
}
