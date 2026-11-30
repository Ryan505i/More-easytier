//! The long code: what two peers need in order to meet, carried out of band.
//!
//! Hole punching normally leans on signalling -- each side learns the other's
//! public address from a server both can reach. A long code removes that
//! dependency by putting the same facts into text a person can carry, over a
//! chat app or read aloud, so two nodes that share no server can still agree on
//! where and when to send packets.
//!
//! # Wire format
//!
//! Crockford base32 over this byte layout, most significant byte first:
//!
//! ```text
//! offset  size  field
//!      0     1  version
//!      1     1  flags
//!      2     4  public IPv4, network order
//!      6     2  public port, big endian
//!      8     4  private IPv4, network order, zero when absent
//!     12     2  private port, big endian
//!     14     8  punch-at, absolute UTC milliseconds, big endian i64
//!     22     4  CRC-32 of bytes 0..22
//!     26    14  HMAC-SHA256 of bytes 0..26, keyed with the network secret
//! ```
//!
//! Forty bytes is exactly sixty-four base32 characters, so the text carries no
//! padding and a code is the same length whether or not it names a LAN address.
//!
//! [`VERSION`] is the only version a peer accepts. A future layout takes a new
//! number rather than growing this one, so a stale code fails loudly instead of
//! being read as something else.
//!
//! The punch instant is absolute, not a delay. Both sides read the same wall
//! clock and start sending at the same moment, so neither has to learn when the
//! other began -- a delay would have to be told, and that telling is exactly the
//! signalling being removed here. Clocks drift, so a receiver opens its window
//! early rather than late; see [`LongCode::punch_window`].
//!
//! # Signing
//!
//! A code is an instruction to send packets at an address. Unsigned, anyone
//! could write one and make members punch at a stranger. The signature is
//! HMAC-SHA256 keyed with the network secret, which both members already hold, so a
//! usable code can only come from a member of the network.

use std::net::{Ipv4Addr, SocketAddrV4};

use anyhow::{Result, bail};
use hmac::{Hmac, Mac};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

/// The only layout a peer accepts.
pub const VERSION: u8 = 1;

/// Bytes before the CRC: version, flags, both addresses and the instant.
pub const BODY_LEN: usize = 22;

const CRC_LEN: usize = 4;

/// The signature is this many bytes of the HMAC digest. The digest is 32; the
/// carried part is trimmed to keep the text feel of a code rather than a key.
pub const SIGNATURE_LEN: usize = 14;

/// The whole code, signature included.
pub const TOTAL_LEN: usize = BODY_LEN + CRC_LEN + SIGNATURE_LEN;

/// Characters in the text form.
pub const TEXT_LEN: usize = TOTAL_LEN * 8 / 5;

/// Characters per dash-separated group, which is also how many a person recites
/// between breaths.
pub const GROUP_LEN: usize = 8;

const FLAG_PRIVATE_ADDR: u8 = 0b0000_0001;

/// How far a code's instant may be from the local clock and still be honoured.
pub const MAX_CLOCK_DRIFT_MS: i64 = 5 * 60 * 1000;

const WINDOW_LEAD_MS: i64 = 200;
const WINDOW_TAIL_MS: i64 = 800;

/// Crockford base32: no I, L, O or U, so `1`/`I` and `0`/`O` cannot collide when
/// a code is read aloud or copied by hand.
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// One side's meeting instructions, passed out of band.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LongCode {
    /// Where the peer should be reachable from the public internet.
    pub public_addr: SocketAddrV4,
    /// Where the peer may be reachable on its own LAN, when it knows.
    pub private_addr: Option<SocketAddrV4>,
    /// Absolute UTC instant, in milliseconds, to start sending packets.
    pub punch_at_ms: i64,
}

impl LongCode {
    pub fn new(
        public_addr: SocketAddrV4,
        private_addr: Option<SocketAddrV4>,
        punch_at_ms: i64,
    ) -> Self {
        Self {
            public_addr,
            private_addr,
            punch_at_ms,
        }
    }

    /// The span a receiver keeps its socket sending for.
    ///
    /// Starts early and ends early: a late window would miss a peer that
    /// arrived on the nose, while an early one only spends packets nobody
    /// asked for.
    pub fn punch_window(&self) -> (i64, i64) {
        (
            self.punch_at_ms - WINDOW_LEAD_MS,
            self.punch_at_ms + WINDOW_TAIL_MS,
        )
    }

    /// The signed wire bytes.
    ///
    /// The secret keys the signature only, not the addresses: those must be
    /// readable, because the other side has to send packets to them.
    pub fn encode(&self, secret: &[u8]) -> [u8; TOTAL_LEN] {
        let mut out = [0u8; TOTAL_LEN];
        out[0] = VERSION;
        out[1] = if self.private_addr.is_some() {
            FLAG_PRIVATE_ADDR
        } else {
            0
        };
        out[2..6].copy_from_slice(&self.public_addr.ip().octets());
        out[6..8].copy_from_slice(&self.public_addr.port().to_be_bytes());
        if let Some(private) = self.private_addr {
            out[8..12].copy_from_slice(&private.ip().octets());
            out[12..14].copy_from_slice(&private.port().to_be_bytes());
        }
        out[14..22].copy_from_slice(&self.punch_at_ms.to_be_bytes());
        let crc = crc32(&out[..BODY_LEN]);
        out[22..26].copy_from_slice(&crc.to_be_bytes());
        let mac = sign(secret, &out[..BODY_LEN + CRC_LEN]);
        out[26..].copy_from_slice(&mac[..SIGNATURE_LEN]);
        out
    }

    /// Parse and authenticate a wire code.
    ///
    /// Checks run cheapest first and no field is trusted until the fields
    /// before it held: length, version, CRC, MAC, then the addresses the MAC
    /// was computed over.
    pub fn decode(bytes: &[u8; TOTAL_LEN], secret: &[u8], now_ms: i64) -> Result<Self> {
        if bytes[0] != VERSION {
            bail!("long code version {} is not {}", bytes[0], VERSION);
        }

        let expected = crc32(&bytes[..BODY_LEN]);
        let found = u32::from_be_bytes(bytes[22..26].try_into().expect("four bytes"));
        if expected != found {
            bail!("long code is corrupted");
        }

        let mac = sign(secret, &bytes[..BODY_LEN + CRC_LEN]);
        if mac[..SIGNATURE_LEN] != bytes[26..] {
            bail!("long code is not signed with this network secret");
        }

        let flags = bytes[1];
        if flags & !FLAG_PRIVATE_ADDR != 0 {
            bail!("long code sets flags this version does not know");
        }

        let public_ip = Ipv4Addr::new(bytes[2], bytes[3], bytes[4], bytes[5]);
        if public_ip.is_unspecified() || public_ip.is_loopback() {
            bail!("long code carries {} as the public address", public_ip);
        }
        let public_port = u16::from_be_bytes([bytes[6], bytes[7]]);
        let public_addr = SocketAddrV4::new(public_ip, public_port);

        let private_addr = if flags & FLAG_PRIVATE_ADDR != 0 {
            let private_ip = Ipv4Addr::new(bytes[8], bytes[9], bytes[10], bytes[11]);
            let private_port = u16::from_be_bytes([bytes[12], bytes[13]]);
            is_private_ipv4(private_ip)
                .then(|| SocketAddrV4::new(private_ip, private_port))
        } else {
            None
        };

        let punch_at_ms = i64::from_be_bytes(bytes[14..22].try_into().expect("eight bytes"));
        // A code is a moment, not a standing invitation: one from another
        // day either expired or arrived from a device whose clock is wrong, and
        // punching on it would waste the peer's time.
        if (now_ms - punch_at_ms).abs() > MAX_CLOCK_DRIFT_MS {
            bail!(
                "long code punch time is {} ms away from now, outside the {} ms a code lasts",
                now_ms - punch_at_ms,
                MAX_CLOCK_DRIFT_MS
            );
        }

        Ok(Self {
            public_addr,
            private_addr,
            punch_at_ms,
        })
    }
}

impl LongCode {
    /// The code as text, ready to paste into a chat.
    pub fn to_text(&self, secret: &[u8]) -> String {
        text_encode(&self.encode(secret))
    }

    /// Read a code pasted from a chat, refusing it if `now_ms` says it is stale.
    pub fn from_text(text: &str, secret: &[u8], now_ms: i64) -> Result<Self> {
        let bytes = text_decode(text)?;
        Self::decode(&bytes, secret, now_ms)
    }
}

/// The text form: Crockford base32 in dash-separated groups.
pub fn text_encode(bytes: &[u8; TOTAL_LEN]) -> String {
    let mut out = String::with_capacity(TEXT_LEN + TEXT_LEN / GROUP_LEN);
    let mut accumulator: u32 = 0;
    let mut bits: u32 = 0;

    for &byte in bytes.iter() {
        accumulator = (accumulator << 8) | u32::from(byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let index = ((accumulator >> bits) & 0x1f) as usize;
            out.push(ALPHABET[index] as char);
            if out.len() % (GROUP_LEN + 1) == GROUP_LEN {
                out.push('-');
            }
        }
    }

    // Forty bytes end on a group boundary; a trailing dash would only confuse
    // whoever copies the code.
    if out.ends_with('-') {
        out.pop();
    }
    out
}

/// Read the text form back, ignoring case, dashes and the characters
/// Crockford lets a reader mistype as a digit.
pub fn text_decode(text: &str) -> Result<[u8; TOTAL_LEN]> {
    let mut accumulator: u32 = 0;
    let mut bits: u32 = 0;
    let mut bytes = [0u8; TOTAL_LEN];
    let mut written = 0usize;

    for raw in text.chars() {
        if raw == '-' || raw.is_whitespace() {
            continue;
        }
        let fold = match raw.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            'U' => 'V',
            other => other,
        };
        let Some(value) = ALPHABET.iter().position(|&known| known == fold as u8) else {
            bail!("long code has a character outside base32: {:?}", raw);
        };
        accumulator = (accumulator << 5) | value as u32;
        bits += 5;
        while bits >= 8 {
            bits -= 8;
            if written == TOTAL_LEN {
                bail!("long code is longer than {} bytes", TOTAL_LEN);
            }
            bytes[written] = ((accumulator >> bits) & 0xff) as u8;
            written += 1;
        }
    }

    if written != TOTAL_LEN {
        bail!("long code is {} bytes, expected {}", written, TOTAL_LEN);
    }
    Ok(bytes)
}

/// CRC-32/ISO-HDLC, the one Ethernet and zlib use.
fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn sign(secret: &[u8], message: &[u8]) -> [u8; 32] {
    let mut mac = HmacSha256::new_from_slice(secret).expect("HMAC takes any key length");
    mac.update(message);
    mac.finalize().into_bytes().into()
}

fn is_private_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 10
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 169 && b == 254)
}


#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &[u8] = b"correct horse battery staple";
    const NOW: i64 = 1_791_360_000_000;

    fn sample(private_addr: Option<SocketAddrV4>) -> LongCode {
        LongCode::new(
            SocketAddrV4::new(Ipv4Addr::new(203, 0, 113, 7), 41234),
            private_addr,
            NOW,
        )
    }

    fn roundtrip(code: &LongCode) -> Result<LongCode> {
        let bytes = code.encode(SECRET);
        LongCode::decode(&bytes, SECRET, NOW)
    }

    #[test]
    fn roundtrips_through_the_wire_bytes() {
        let code = sample(Some(SocketAddrV4::new(Ipv4Addr::new(192, 168, 1, 9), 5555)));

        assert_eq!(roundtrip(&code).expect("code must read back"), code);
    }

    #[test]
    fn roundtrips_without_a_private_address() {
        let code = sample(None);

        assert_eq!(roundtrip(&code).expect("code without LAN addr"), code);
    }

    #[test]
    fn text_is_ascii_and_sixty_four_characters() {
        let text = text_encode(&sample(None).encode(SECRET));

        // Sixty-four characters in eight groups: seven dashes, seventy-one
        // in all. The digits matter to a parser, the total to an eye.
        assert_eq!(text.matches('-').count(), 7);
        assert_eq!(text.len(), 64 + 7);
        assert_eq!(text.replace('-', "").len(), 64);
        assert!(text.is_ascii());
    }

    #[test]
    fn roundtrips_through_the_text_form() {
        let code = sample(Some(SocketAddrV4::new(Ipv4Addr::new(10, 0, 0, 5), 6001)));
        let text = text_encode(&code.encode(SECRET));
        let bytes = text_decode(&text).expect("text must read back");

        assert_eq!(LongCode::decode(&bytes, SECRET, NOW).expect("code"), code);
    }

    #[test]
    fn text_tolerates_lowercase_and_the_lookalike_letters() {
        let code = sample(None);
        let text = text_encode(&code.encode(SECRET)).to_lowercase();

        let bytes = text_decode(&text).expect("lower case is still base32");
        assert_eq!(LongCode::decode(&bytes, SECRET, NOW).expect("code"), code);
    }

    #[test]
    fn rejects_a_wrong_secret() {
        let bytes = sample(None).encode(SECRET);

        assert!(LongCode::decode(&bytes, b"another secret", NOW).is_err());
    }

    #[test]
    fn rejects_any_flipped_byte() {
        let good = sample(None).encode(SECRET);

        for index in 0..TOTAL_LEN {
            let mut tampered = good;
            tampered[index] ^= 0b0000_0001;
            assert!(
                LongCode::decode(&tampered, SECRET, NOW).is_err(),
                "byte {index} flipped but the code decoded"
            );
        }
    }

    #[test]
    fn rejects_a_code_from_another_day() {
        let bytes = sample(None).encode(SECRET);

        assert!(LongCode::decode(&bytes, SECRET, NOW + MAX_CLOCK_DRIFT_MS + 1).is_err());
    }

    #[test]
    fn drops_a_private_address_that_is_not_private() {
        let mut code = sample(None);
        code.private_addr = Some(SocketAddrV4::new(Ipv4Addr::new(203, 0, 113, 9), 1234));
        code.punch_at_ms = NOW;
        let mut bytes = code.encode(SECRET);
        bytes[1] = FLAG_PRIVATE_ADDR;
        let crc = crc32(&bytes[..BODY_LEN]);
        bytes[22..26].copy_from_slice(&crc.to_be_bytes());
        let mac = sign(SECRET, &bytes[..BODY_LEN + CRC_LEN]);
        bytes[26..].copy_from_slice(&mac[..SIGNATURE_LEN]);

        let decoded = LongCode::decode(&bytes, SECRET, NOW).expect("valid bytes");
        assert_eq!(decoded.private_addr, None);
    }

    #[test]
    fn punch_window_opens_before_the_instant() {
        let (start, end) = sample(None).punch_window();

        assert!(start < NOW);
        assert!(end > NOW);
    }
}
