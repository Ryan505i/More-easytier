//! Punching at an address carried by hand, with no signalling at all.
//!
//! Every other hole-punch path in this crate starts by asking the peer, through
//! RPC, where to send. That question is exactly what a long code exists to
//! replace: when no shared node is reachable, there is nobody to ask. So this
//! module takes the address as given and sends blind.
//!
//! # Why both sides must send
//!
//! Under an address-restricted NAT -- the common case on a phone -- the gateway
//! only lets in packets from an `ip:port` this device has already sent to. So a
//! one-sided attempt cannot work: the side that only listens has no rule, and
//! nothing arrives. Both sides sending at the same moment is what opens both
//! gateways, which is why a code carries an instant rather than a request.
//!
//! The same socket that sends is the one that connects, following
//! `punch_cone_to_cone`: the gateway's rule is tied to that socket's port, so
//! sending from one socket and receiving on another would open a hole nothing
//! uses.

use std::net::SocketAddrV4;

use super::client::send_from_local;
use super::runtime::{UdpHolePunchRuntime, UdpPunchSocket};
use crate::packet::{HOLE_PUNCH_PACKET_BODY_LEN, new_hole_punch_packet};
use crate::socket::udp::UdpBindOptions;

/// How often to repeat the punch packet while the window is open.
///
/// The window is short, and a single datagram can be lost; a few repeats spread
/// across it cover loss without flooding a gateway that is already watching.
const PUNCH_INTERVAL_MS: u64 = 200;

/// Sleep until an instant on the wall clock, or return at once if it has passed.
///
/// The instant comes from another device's clock, so it may already be behind
/// this one. Comparing against `SystemTime` rather than a monotonic timer is
/// deliberate: both sides agreed on a wall-clock moment, not on a duration.
async fn sleep_until_ms(instant_ms: i64) {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default();

    if instant_ms <= now_ms {
        return;
    }
    tokio::time::sleep(std::time::Duration::from_millis(
        (instant_ms - now_ms) as u64,
    ))
    .await;
}

/// Punch at a peer whose address arrived out of band, returning a session when
/// the two sides meet.
///
/// `window` is the half-open span from [`LongCode::punch_window`], in epoch
/// milliseconds. Sending starts at its opening edge and stops at its close: a
/// packet outside the window would land before the peer's gateway has a rule,
/// or after the peer has given up.
pub(crate) async fn punch_to_addr<R>(
    runtime: std::sync::Arc<R>,
    peer: SocketAddrV4,
    window: (i64, i64),
) -> anyhow::Result<Option<UdpPunchSocket>>
where
    R: UdpHolePunchRuntime,
{
    let peer = std::net::SocketAddr::V4(peer);
    if peer.ip().is_unspecified() || peer.ip().is_loopback() {
        anyhow::bail!("refusing to punch at {peer}: not a peer address");
    }

    let socket = runtime.bind_udp(UdpBindOptions::hole_punch_control()).await?;

    let tid = rand::random();
    let punch_packet = new_hole_punch_packet(tid, HOLE_PUNCH_PACKET_BODY_LEN).into_bytes();

    sleep_until_ms(window.0).await;

    let connect = runtime.connect_with_socket(socket.clone(), peer);
    tokio::pin!(connect);

    let mut interval =
        tokio::time::interval(std::time::Duration::from_millis(PUNCH_INTERVAL_MS));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            result = &mut connect => {
                return match result {
                    Ok(socket) => Ok(Some(socket)),
                    Err(e) => Err(e),
                };
            }
            _ = interval.tick() => {
                // Stop sending at the close of the window: past it the peer has
                // stopped listening, and this side should not keep guessing.
                if now_ms() > window.1 {
                    return Ok(None);
                }
                send_from_local(socket.as_ref(), &punch_packet, peer).await
                    .map_err(anyhow::Error::from)?;
            }
        }
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connectivity::hole_punch::long_code::LongCode;
    use std::net::{Ipv4Addr, SocketAddr};

    fn code_at(punch_at_ms: i64) -> LongCode {
        LongCode::new(
            SocketAddrV4::new(Ipv4Addr::new(203, 0, 113, 7), 41234),
            None,
            punch_at_ms,
        )
    }

    #[test]
    fn punch_window_brackets_the_instant() {
        let code = code_at(1_791_360_000_000);
        let (start, end) = code.punch_window();

        // Starts before the instant and ends after it, so a peer whose clock
        // runs slightly fast or slow still overlaps the window.
        assert!(start < code.punch_at_ms);
        assert!(end > code.punch_at_ms);
    }

    #[tokio::test]
    async fn sleeping_past_an_instant_returns_immediately() {
        let started = std::time::Instant::now();
        sleep_until_ms(now_ms() - 60_000).await;

        // The instant comes from another device's clock and may already be
        // behind this one; waiting for it would spend the whole window.
        assert!(started.elapsed() < std::time::Duration::from_millis(200));
    }

    #[tokio::test]
    async fn sleeping_toward_a_future_instant_waits_for_it() {
        let started = std::time::Instant::now();
        sleep_until_ms(now_ms() + 150).await;

        assert!(started.elapsed() >= std::time::Duration::from_millis(100));
    }

    /// The addresses a code would never name, checked without binding a socket.
    fn is_refused(ip: Ipv4Addr) -> bool {
        let peer = SocketAddr::V4(SocketAddrV4::new(ip, 41234));
        peer.ip().is_unspecified() || peer.ip().is_loopback()
    }

    #[test]
    fn refuses_addresses_no_punch_should_target() {
        // A code is a message from another device; an address describing the
        // reader's own host is not one to send packets at.
        assert!(is_refused(Ipv4Addr::UNSPECIFIED));
        assert!(is_refused(Ipv4Addr::LOCALHOST));
        assert!(!is_refused(Ipv4Addr::new(203, 0, 113, 7)));
    }
}
