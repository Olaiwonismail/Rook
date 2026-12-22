//! An LM-OTS signer (LMOTS_SHA256_N32_W4, RFC 8554) for tests.
use sha2::{Digest, Sha256};

const P: usize = 67;

fn h(parts: &[&[u8]]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    parts.iter().for_each(|p| hasher.update(p));
    hasher.finalize().into()
}

/// A one-time key. `sign` consumes it, so a test cannot reuse one by accident.
pub struct OtsKey {
    id: [u8; 20],
    seed: [u8; 32],
}

impl OtsKey {
    pub fn new(seed: u8) -> Self {
        let mut id = [0u8; 20];
        id[..16].copy_from_slice(&h(&[b"id", &[seed]])[..16]);
        Self { id, seed: h(&[b"seed", &[seed]]) }
    }

    /// `I || q` and the chain secret, for comparing with other signers.
    pub fn parts(&self) -> ([u8; 20], [u8; 32]) {
        (self.id, self.seed)
    }

    /// Private chain starts, derived as in RFC 8554 appendix A.
    fn start(&self, i: usize) -> [u8; 32] {
        h(&[&self.id, &(i as u16).to_be_bytes(), &[0xff], &self.seed])
    }

    fn chain(&self, i: usize, steps: u8) -> [u8; 32] {
        (0..steps)
            .fold(self.start(i), |prev, j| h(&[&self.id, &(i as u16).to_be_bytes(), &[j], &prev]))
    }

    pub fn public(&self) -> [u8; 32] {
        let ends: Vec<u8> = (0..P).flat_map(|i| self.chain(i, 15)).collect();
        h(&[&self.id, &[0x80, 0x80], &ends])
    }

    pub fn sign(self, message: &[u8]) -> Vec<u8> {
        let c = h(&[b"randomizer", &self.seed, message]);
        let q = h(&[&self.id, &[0x81, 0x81], &c, message]);
        let mut digits: Vec<u8> = q.iter().flat_map(|b| [b >> 4, b & 15]).collect();
        let checksum: u16 = digits.iter().map(|d| 15 - *d as u16).sum::<u16>() << 4;
        digits.extend([
            (checksum >> 12) as u8 & 15,
            (checksum >> 8) as u8 & 15,
            (checksum >> 4) as u8 & 15,
        ]);
        let mut sig = [&self.id[..], &c].concat();
        for (i, digit) in digits.iter().enumerate() {
            sig.extend(self.chain(i, *digit));
        }
        sig
    }
}
