use crate::{config::PeerId, proto::common::NatType};

/// How long a peer stays out of the punch rotation.
///
/// The only reason a peer is blacklisted is
/// [`UdpHolePunchSignalError::InvalidServiceKey`], ie. the peer answered that it
/// has no such RPC service registered. That is a version/compatibility fact,
/// not a transient network failure: the peer will keep saying the same thing
/// until one side is upgraded, and the punch may otherwise retry every second
/// forever. An hour is therefore cheap, and the timer is per peer.
pub const BLACKLIST_TIMEOUT_SEC: u64 = 3600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UdpPunchClientMethod {
    None,
    ConeToCone,
    SymToCone,
    EasySymToEasySym,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UdpNatType {
    Unknown,
    Open(NatType),
    Cone(NatType),
    EasySymmetric(NatType, bool),
    HardSymmetric(NatType),
}

impl From<NatType> for UdpNatType {
    fn from(nat_type: NatType) -> Self {
        match nat_type {
            NatType::Unknown => UdpNatType::Unknown,
            NatType::OpenInternet => UdpNatType::Open(nat_type),
            NatType::NoPat | NatType::FullCone | NatType::Restricted | NatType::PortRestricted => {
                UdpNatType::Cone(nat_type)
            }
            NatType::Symmetric | NatType::SymUdpFirewall => UdpNatType::HardSymmetric(nat_type),
            NatType::SymmetricEasyInc => UdpNatType::EasySymmetric(nat_type, true),
            NatType::SymmetricEasyDec => UdpNatType::EasySymmetric(nat_type, false),
        }
    }
}

impl From<UdpNatType> for NatType {
    fn from(val: UdpNatType) -> Self {
        match val {
            UdpNatType::Unknown => NatType::Unknown,
            UdpNatType::Open(nat_type) => nat_type,
            UdpNatType::Cone(nat_type) => nat_type,
            UdpNatType::EasySymmetric(nat_type, _) => nat_type,
            UdpNatType::HardSymmetric(nat_type) => nat_type,
        }
    }
}

impl UdpNatType {
    pub fn is_open(&self) -> bool {
        matches!(self, UdpNatType::Open(_))
    }

    pub fn is_unknown(&self) -> bool {
        matches!(self, UdpNatType::Unknown)
    }

    pub fn is_sym(&self) -> bool {
        self.is_hard_sym() || self.is_easy_sym()
    }

    pub fn is_hard_sym(&self) -> bool {
        matches!(self, UdpNatType::HardSymmetric(_))
    }

    pub fn is_easy_sym(&self) -> bool {
        matches!(self, UdpNatType::EasySymmetric(_, _))
    }

    pub fn is_cone(&self) -> bool {
        matches!(self, UdpNatType::Cone(_))
    }

    pub fn get_inc_of_easy_sym(&self) -> Option<bool> {
        match self {
            UdpNatType::EasySymmetric(_, inc) => Some(*inc),
            _ => None,
        }
    }

    /// Pick the punch method for the `(self, other)` NAT-type pair.
    ///
    /// The method is a property of the **pair**, not of this side: it is derived
    /// from a symmetric classification, so both peers compute the same answer
    /// no matter which one is `self` and which is `other`.
    ///
    /// Policy: try unless both sides are hard symmetric. Only
    /// `HardSymmetric x HardSymmetric` has no usable hole-punching technique
    /// (neither side can predict the other's mapped port), so it is the sole
    /// `None`. Everything else, including `Unknown` peers, falls back to at
    /// least `ConeToCone` blind probing, which is cheap and sometimes works.
    pub fn get_punch_hole_method(
        &self,
        other: Self,
        disable_sym_hole_punching: bool,
    ) -> UdpPunchClientMethod {
        // Open internet / no PAT on either side needs no punching at all.
        if self.is_open() || other.is_open() {
            return UdpPunchClientMethod::None;
        }

        // Neither side can predict the other's mapped port: no technique works.
        if self.is_hard_sym() && other.is_hard_sym() {
            return UdpPunchClientMethod::None;
        }

        let both_easy_sym = self.is_easy_sym() && other.is_easy_sym();
        if both_easy_sym {
            return if disable_sym_hole_punching {
                UdpPunchClientMethod::ConeToCone
            } else {
                UdpPunchClientMethod::EasySymToEasySym
            };
        }

        // Mixed symmetric/cone: the symmetric side would normally reach out.
        // The disable flag forbids symmetric punching entirely, so degrade to
        // the deterministic blind probe instead of skipping the pair.
        if self.is_sym() || other.is_sym() {
            return if disable_sym_hole_punching {
                UdpPunchClientMethod::ConeToCone
            } else {
                UdpPunchClientMethod::SymToCone
            };
        }

        UdpPunchClientMethod::ConeToCone
    }

    pub fn can_punch_hole_as_client(
        &self,
        other: Self,
        my_peer_id: PeerId,
        dst_peer_id: PeerId,
        disable_sym_hole_punching: bool,
    ) -> bool {
        match self.get_punch_hole_method(other, disable_sym_hole_punching) {
            UdpPunchClientMethod::None => false,
            UdpPunchClientMethod::ConeToCone | UdpPunchClientMethod::SymToCone => true,
            UdpPunchClientMethod::EasySymToEasySym => my_peer_id < dst_peer_id,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nat(nat_type: NatType) -> UdpNatType {
        nat_type.into()
    }

    #[test]
    fn nat_type_classification_matches_proto_values() {
        assert_eq!(nat(NatType::Unknown), UdpNatType::Unknown);
        assert_eq!(
            nat(NatType::OpenInternet),
            UdpNatType::Open(NatType::OpenInternet)
        );
        assert_eq!(nat(NatType::FullCone), UdpNatType::Cone(NatType::FullCone));
        assert_eq!(
            nat(NatType::Symmetric),
            UdpNatType::HardSymmetric(NatType::Symmetric)
        );
        assert_eq!(
            nat(NatType::SymmetricEasyInc),
            UdpNatType::EasySymmetric(NatType::SymmetricEasyInc, true)
        );
        assert_eq!(
            nat(NatType::SymmetricEasyDec),
            UdpNatType::EasySymmetric(NatType::SymmetricEasyDec, false)
        );
    }

    #[test]
    fn punch_method_preserves_current_nat_matrix() {
        let cone = nat(NatType::FullCone);
        let hard_sym = nat(NatType::Symmetric);
        let easy_sym = nat(NatType::SymmetricEasyInc);
        let open = nat(NatType::OpenInternet);
        let unknown = nat(NatType::Unknown);

        assert_eq!(
            cone.get_punch_hole_method(cone, false),
            UdpPunchClientMethod::ConeToCone
        );
        assert_eq!(
            hard_sym.get_punch_hole_method(cone, false),
            UdpPunchClientMethod::SymToCone
        );
        // Symmetric on either side means symmetric side can reach cone's listener:
        // the method is pair-symmetric, so cone x hard_sym must also be SymToCone.
        assert_eq!(
            cone.get_punch_hole_method(hard_sym, false),
            UdpPunchClientMethod::SymToCone
        );
        assert_eq!(
            easy_sym.get_punch_hole_method(easy_sym, false),
            UdpPunchClientMethod::EasySymToEasySym
        );
        // easy_sym x hard_sym is not a hard pair, so it degrades to SymToCone.
        assert_eq!(
            easy_sym.get_punch_hole_method(hard_sym, false),
            UdpPunchClientMethod::SymToCone
        );
        assert_eq!(
            hard_sym.get_punch_hole_method(unknown, false),
            UdpPunchClientMethod::SymToCone
        );
        // Unknown is symmetric-in-pair with cone's missing info; must not silently skip.
        assert_eq!(
            unknown.get_punch_hole_method(hard_sym, false),
            UdpPunchClientMethod::SymToCone
        );
        assert_eq!(
            open.get_punch_hole_method(cone, false),
            UdpPunchClientMethod::None
        );
    }

    #[test]
    fn disabled_sym_punching_degrades_to_cone_probe_when_winnable() {
        let cone = nat(NatType::FullCone);
        let easy_sym = nat(NatType::SymmetricEasyInc);
        // EasySym x Cone is still a symmetric pair, but disable flag falls back
        // to deterministic blind probe so the cone side keeps a chance.
        assert_eq!(
            easy_sym.get_punch_hole_method(cone, true),
            UdpPunchClientMethod::ConeToCone
        );
        assert_eq!(
            easy_sym.get_punch_hole_method(easy_sym, false),
            UdpPunchClientMethod::EasySymToEasySym
        );
        assert_eq!(
            easy_sym.get_punch_hole_method(easy_sym, true),
            UdpPunchClientMethod::ConeToCone
        );
    }

    #[test]
    fn punch_method_is_symmetric_for_every_nat_pair() {
        let all = [
            NatType::Unknown,
            NatType::OpenInternet,
            NatType::NoPat,
            NatType::FullCone,
            NatType::Restricted,
            NatType::PortRestricted,
            NatType::Symmetric,
            NatType::SymUdpFirewall,
            NatType::SymmetricEasyInc,
            NatType::SymmetricEasyDec,
        ];
        for a in all {
            for b in all {
                let (ua, ub) = (nat(a), nat(b));
                for disable in [false, true] {
                    assert_eq!(
                        ua.get_punch_hole_method(ub, disable),
                        ub.get_punch_hole_method(ua, disable),
                        "asymmetric method for {a:?} x {b:?} (disable_sym={disable})"
                    );
                }
            }
        }
    }

    #[test]
    fn only_double_hard_symmetric_gives_up() {
        let hard = nat(NatType::Symmetric);
        let cone = nat(NatType::FullCone);
        let unknown = nat(NatType::Unknown);
        assert_eq!(
            hard.get_punch_hole_method(hard, false),
            UdpPunchClientMethod::None
        );
        assert_ne!(
            hard.get_punch_hole_method(cone, false),
            UdpPunchClientMethod::None
        );
        assert_ne!(
            cone.get_punch_hole_method(hard, false),
            UdpPunchClientMethod::None
        );
        assert_ne!(
            hard.get_punch_hole_method(unknown, false),
            UdpPunchClientMethod::None
        );
    }

    #[test]
    fn easy_sym_to_easy_sym_uses_lower_peer_id_as_client() {
        let easy_sym = nat(NatType::SymmetricEasyInc);

        assert!(easy_sym.can_punch_hole_as_client(easy_sym, 1, 2, false));
        assert!(!easy_sym.can_punch_hole_as_client(easy_sym, 2, 1, false));
    }
}
