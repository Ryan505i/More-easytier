//! Which addrs a punch should try, and in what order.
//!
//! A phone is rarely reachable at one address. The same node may sit behind
//! `100.64.0.0/10` (a carrier NAT, i.e. "big intranet"), behind a home router,
//! on a LAN, and on an IPv6 ULA -- sometimes several at once. The punch does not
//! learn the better one from signalling, because the whole point of the long
//! code is that no signaller is reachable. It tries them in an order that costs
//! cheap attempts first, and it grades the failure so a miss on one addres
//! family does not shut down the others.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// What kind of address a candidate is, which decides the order and whether a
/// miss is worth remembering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum CandidateKind {
    /// An address on the LAN both peers share: the cheapest and most likely win.
    Lan,
    /// An IPv6 ULA (`fd00::/8`). Reachable without a public address, but only
    /// within the same site, so a miss says nothing about the peer.
    Ula,
    /// A carrier NAT address (`100.64.0.0/10`). Two phones under the same
    /// carrier may reach each other, and a miss is common.
    CarrierNat,
    /// The addresses signalling would have given, tried last because they are
    /// the only ones that need the network to help.
    Public,
}

/// Whether a miss is expected often enough that it must not be treated as
/// evidence against the peer.
///
/// A LAN and a ULA only exist when both nodes are on the same side of the
/// network, and a carrier NAT addr only routes within one carrier. A public
/// address is the one a miss says something about, so it is the only kind whose
/// failure is worth reconsidering before the next attempt.
impl CandidateKind {
    pub const fn miss_is_normal(self) -> bool {
        matches!(self, CandidateKind::Lan | CandidateKind::Ula)
    }
}

/// The kind an address belongs to, or `None` for one no punch should target.
///
/// Unspecified, multicast guidance and loopback are refused: a long code is a
/// message from another device, and those addresses describe one that is not
/// on the way. Documentation ranges are allowed, so a test can write a code
/// whose address would never appear in production.
pub fn classify(addr: IpAddr) -> Option<CandidateKind> {
    match addr {
        IpAddr::V4(v4) => {
            if v4.is_unspecified() || v4.is_loopback() || v4.is_multicast() || v4.is_broadcast() {
                None
            } else if is_carrier_nat(v4) {
                Some(CandidateKind::CarrierNat)
            } else if v4.is_private() || v4.is_link_local() {
                Some(CandidateKind::Lan)
            } else {
                Some(CandidateKind::Public)
            }
        }
        IpAddr::V6(v6) => {
            if v6.is_unspecified() || v6.is_loopback() || v6.is_multicast() {
                None
            } else if is_ula(v6) {
                Some(CandidateKind::Ula)
            } else {
                Some(CandidateKind::Public)
            }
        }
    }
}

/// `100.64.0.0/10`, the block RFC 6598 carves out of `10.0.0.0/8` for carrier
/// grade NAT. Phone carriers put subscribers here, so both ends of a link can
/// hold one while neither holds a private address in the usual sense.
fn is_carrier_nat(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 100 && (64..=127).contains(&b)
}

/// `fd00::/8`, the locally assigned half of the IPv6 unique local space. `fc00::/8`
/// is reserved for a global authority that does not exist, so only `fd00::/8` is
/// ever seen in practice.
fn is_ula(ip: Ipv6Addr) -> bool {
    ip.octets()[0] == 0xfd
}

/// The order a punch tries candidate kinds in, cheapest and most local first.
///
/// A LAN address needs no NAT traversal at all, a ULA needs no public address at all,
/// and a carrier NAT pair may be routing inside one operator. The public
/// addresses come last because they are the only ones that need the network or a
/// signaller to help, and they are what the old path tried first.
pub const ATTEMPT_ORDER: [CandidateKind; 4] = [
    CandidateKind::Lan,
    CandidateKind::Ula,
    CandidateKind::CarrierNat,
    CandidateKind::Public,
];

/// Every address worth trying, best first, with unusable ones dropped.
///
/// Duplicates are removed: a phone that reports the same address on two
/// interfaces should be punched at once, not twice.
pub fn plan(addrs: impl IntoIterator<Item = IpAddr>) -> Vec<(CandidateKind, IpAddr)> {
    let mut out: Vec<(CandidateKind, IpAddr)> = addrs
        .into_iter()
        .filter_map(|addr| classify(addr).map(|kind| (kind, addr)))
        .collect();

    out.sort_by_key(|(kind, _)| {
        ATTEMPT_ORDER
            .iter()
            .position(|ordered| ordered == kind)
            .unwrap_or(ATTEMPT_ORDER.len())
    });
    out.dedup_by_key(|(_, addr)| *addr);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    fn ip(text: &str) -> IpAddr {
        IpAddr::from_str(text).expect("test address parses")
    }

    #[test]
    fn classifies_the_four_families() {
        assert_eq!(classify(ip("192.168.1.9")), Some(CandidateKind::Lan));
        assert_eq!(classify(ip("10.0.0.1")), Some(CandidateKind::Lan));
        assert_eq!(classify(ip("100.64.3.7")), Some(CandidateKind::CarrierNat));
        assert_eq!(classify(ip("100.127.255.1")), Some(CandidateKind::CarrierNat));
        assert_eq!(classify(ip("fd00::1")), Some(CandidateKind::Ula));
        assert_eq!(classify(ip("203.0.113.7")), Some(CandidateKind::Public));
    }

    #[test]
    fn rejects_addresses_no_punch_should_target() {
        assert_eq!(classify(ip("0.0.0.0")), None);
        assert_eq!(classify(ip("127.0.0.1")), None);
        assert_eq!(classify(ip("::")), None);
        assert_eq!(classify(ip("::1")), None);
    }

    #[test]
    fn carrier_block_edges_do_not_leak_into_lan() {
        assert_eq!(classify(ip("100.63.255.255")), Some(CandidateKind::Public));
        assert_eq!(classify(ip("100.128.0.1")), Some(CandidateKind::Public));
    }

    #[test]
    fn plan_orders_lan_before_ula_before_carrier_before_public() {
        let plan = plan([
            ip("203.0.113.7"),
            ip("100.64.3.7"),
            ip("fd00::1"),
            ip("192.168.1.9"),
        ]);

        let kinds: Vec<_> = plan.iter().map(|(kind, _)| *kind).collect();
        assert_eq!(
            kinds,
            vec![
                CandidateKind::Lan,
                CandidateKind::Ula,
                CandidateKind::CarrierNat,
                CandidateKind::Public
            ]
        );
    }

    #[test]
    fn plan_drops_duplicates_and_unusable_addresses() {
        let plan = plan([
            ip("192.168.1.9"),
            ip("192.168.1.9"),
            ip("0.0.0.0"),
            ip("127.0.0.1"),
        ]);

        assert_eq!(plan, vec![(CandidateKind::Lan, ip("192.168.1.9"))]);
    }

    #[test]
    fn lan_and_ula_misses_are_not_evidence() {
        assert!(CandidateKind::Lan.miss_is_normal());
        assert!(CandidateKind::Ula.miss_is_normal());
        assert!(!CandidateKind::CarrierNat.miss_is_normal());
        assert!(!CandidateKind::Public.miss_is_normal());
    }
}
