use super::*;
use axum::{
    extract::{ConnectInfo, Request},
    middleware::{from_fn, Next},
    routing::MethodRouter,
};
use std::net::{IpAddr, SocketAddr};

const WINDOW: Duration = Duration::from_secs(10);
const MAX_COUNTERS: usize = 4096;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Group {
    Create,
    Exchange,
    Approve,
    Revoke,
    Read,
    Assistant,
    Chat,
    Update,
    Installer,
    Submit,
    Media,
    AppSocket,
    AgentSocket,
}

impl Group {
    fn capacity(self) -> u32 {
        match self {
            Self::Create | Self::Installer => 4,
            Self::Exchange => 32,
            Self::Approve | Self::Revoke => 10,
            Self::Read | Self::Update | Self::Assistant | Self::Chat => 40,
            Self::Submit => 12,
            Self::Media => 80,
            Self::AppSocket | Self::AgentSocket => 16,
        }
    }
}

struct Counter {
    until: Instant,
    used: u32,
}

#[derive(Default)]
pub struct Limits {
    trust_proxy: bool,
    counters: Mutex<HashMap<(IpAddr, Group), Counter>>,
}

impl Limits {
    pub fn load(bind: Ipv4Addr) -> anyhow::Result<Self> {
        let trust_proxy = match env::var("LINK_TRUST_PROXY").as_deref() {
            Err(env::VarError::NotPresent) | Ok("0") => false,
            Ok("1") if bind.is_loopback() => true,
            _ => {
                anyhow::bail!("LINK_TRUST_PROXY must be 0 or 1 and requires loopback when enabled")
            }
        };
        Ok(Self {
            trust_proxy,
            ..Self::default()
        })
    }

    fn client_ip(&self, peer: IpAddr, headers: &HeaderMap) -> ApiResult<IpAddr> {
        if !self.trust_proxy || !peer.is_loopback() {
            return Ok(peer.to_canonical());
        }
        let mut values = headers.get_all("x-forwarded-for").iter();
        let ip = values
            .next()
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<IpAddr>().ok())
            .filter(|_| values.next().is_none())
            .ok_or(ApiError::new(
                StatusCode::BAD_REQUEST,
                "invalid_forwarded_for",
            ))?;
        Ok(ip.to_canonical())
    }

    fn check(&self, ip: IpAddr, group: Group, now: Instant) -> ApiResult<()> {
        let mut counters = self.counters.lock().map_err(|_| ApiError::internal())?;
        let key = (ip, group);
        if counters.len() >= MAX_COUNTERS && !counters.contains_key(&key) {
            return Err(ApiError::busy());
        }
        let fresh = || Counter {
            until: now + WINDOW,
            used: 0,
        };
        let counter = counters.entry(key).or_insert_with(fresh);
        if now >= counter.until {
            *counter = fresh();
        }
        if counter.used >= group.capacity() {
            return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited")
                .retry_after(counter.until - now));
        }
        counter.used += 1;
        Ok(())
    }

    pub fn expire(&self, now: Instant) {
        if let Ok(mut counters) = self.counters.lock() {
            counters.retain(|_, counter| now < counter.until);
        }
    }

    // Check before JSON extraction, authentication and the WebSocket handshake.
    pub fn route(self: &Arc<Self>, group: Group, method: MethodRouter<App>) -> MethodRouter<App> {
        let limits = self.clone();
        method.route_layer(from_fn(
            move |ConnectInfo(peer): ConnectInfo<SocketAddr>, req: Request, next: Next| {
                let admission = limits
                    .client_ip(peer.ip(), req.headers())
                    .and_then(|ip| limits.check(ip, group, Instant::now()));
                async move {
                    admission?;
                    Ok::<_, ApiError>(next.run(req).await)
                }
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Group::*;

    #[test]
    fn windows_are_independent_and_rejections_do_not_extend_them() {
        let limits = Limits::default();
        let now = Instant::now();
        let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
        for group in [
            Create,
            Exchange,
            Approve,
            Revoke,
            Read,
            Assistant,
            Update,
            Installer,
            Submit,
            Media,
            AppSocket,
            AgentSocket,
        ] {
            for _ in 0..group.capacity() {
                limits.check(ip, group, now).unwrap();
            }
            let error = limits
                .check(ip, group, now + Duration::from_millis(1))
                .unwrap_err();
            assert_eq!(error.status, StatusCode::TOO_MANY_REQUESTS);
            assert_eq!(error.retry_after, Some(10));
            limits
                .check("192.0.2.1".parse().unwrap(), group, now)
                .unwrap();
            let last = now + WINDOW - Duration::from_nanos(1);
            assert_eq!(
                limits.check(ip, group, last).unwrap_err().retry_after,
                Some(1)
            );
            limits.check(ip, group, now + WINDOW).unwrap();
        }
    }

    #[test]
    fn full_table_preserves_active_limits_and_reclaims_expired_entries() {
        let limits = Limits::default();
        let now = Instant::now();
        for n in 0..MAX_COUNTERS {
            limits
                .check(Ipv4Addr::from(n as u32).into(), Create, now)
                .unwrap();
        }
        let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
        assert_eq!(
            limits.check(ip, Create, now).unwrap_err().code,
            "server_busy"
        );
        limits.check(Ipv4Addr::from(0).into(), Create, now).unwrap();
        limits.expire(now + WINDOW);
        limits.check(ip, Create, now + WINDOW).unwrap();
        assert_eq!(limits.counters.lock().unwrap().len(), 1);
    }

    #[test]
    fn only_an_explicit_loopback_proxy_can_forward_one_address() {
        let local = IpAddr::V4(Ipv4Addr::LOCALHOST);
        let outside = "192.0.2.1".parse().unwrap();
        let mut headers = HeaderMap::new();
        let mut limits = Limits::default();
        let name = "x-forwarded-for";
        headers.insert(name, "::ffff:192.0.2.2".parse().unwrap());
        assert_eq!(limits.client_ip(local, &headers).unwrap(), local);
        limits.trust_proxy = true;
        assert_eq!(limits.client_ip(outside, &headers).unwrap(), outside);
        assert_eq!(
            limits.client_ip(local, &headers).unwrap().to_string(),
            "192.0.2.2"
        );
        headers.append(name, "192.0.2.3".parse().unwrap());
        assert!(limits.client_ip(local, &headers).is_err());
        headers.insert(name, "192.0.2.2, 192.0.2.3".parse().unwrap());
        assert!(limits.client_ip(local, &headers).is_err());
        assert!(limits.client_ip(local, &HeaderMap::new()).is_err());
    }
}
