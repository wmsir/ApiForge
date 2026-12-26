use super::*;
use flate2::write::GzEncoder;
use flate2::Compression;
use std::io::Write;

fn zigzag(v: i64) -> Vec<u8> {
    let mut u = ((v << 1) ^ (v >> 63)) as u64;
    let mut out = Vec::new();
    loop {
        let mut b = (u & 0x7f) as u8;
        u >>= 7;
        if u != 0 { b |= 0x80; }
        out.push(b);
        if u == 0 { break; }
    }
    out
}

fn build_v2_record(off_delta: i64, key: &[u8], val: &[u8]) -> Vec<u8> {
    let mut body = vec![0u8];
    body.extend_from_slice(&zigzag(0));
    body.extend_from_slice(&zigzag(off_delta));
    body.extend_from_slice(&zigzag(key.len() as i64));
    body.extend_from_slice(key);
    body.extend_from_slice(&zigzag(val.len() as i64));
    body.extend_from_slice(val);
    body.extend_from_slice(&zigzag(0));
    [zigzag(body.len() as i64), body].concat()
}

#[test]
fn decodes_plain_gzip_and_snappy_record_batch_v2() {
    let recs = [build_v2_record(0, b"k1", b"alpha"), build_v2_record(1, b"k2", b"beta")].concat();
    let mut batch = vec![0u8; 49];
    batch[4] = 2;
    batch[45..49].copy_from_slice(&2i32.to_be_bytes());
    let mut plain = batch.clone();
    plain.extend_from_slice(&recs);
    let mut out = Vec::new();
    parse_record_batch_v2(100, &plain, 10, &mut out);
    assert_eq!(out.len(), 2);
    assert_eq!((out[0].offset, out[0].key.as_str(), out[1].offset, out[1].value.as_str()), (100, "k1", 101, "beta"));

    let mut gz = GzEncoder::new(Vec::new(), Compression::default());
    gz.write_all(&recs).expect("gz write");
    let compressed = gz.finish().expect("gz finish");
    batch[9..11].copy_from_slice(&1i16.to_be_bytes());
    batch.extend_from_slice(&compressed);
    let mut out_gz = Vec::new();
    parse_record_batch_v2(200, &batch, 10, &mut out_gz);
    assert_eq!((out_gz.len(), out_gz[0].offset, out_gz[0].value.as_str()), (2, 200, "alpha"));

    let snappy_raw = [14u8, 3 << 2, b'A', b'B', b'C', b'D', 0x01, 4, (3 << 2) | 2, 8, 0, (1 << 2) | 3, 4, 0, 0, 0];
    assert_eq!(decompress_snappy(&snappy_raw).expect("snappy"), b"ABCDABCDABCDAB");

    let mut sblk = vec![recs.len() as u8, ((recs.len() - 1) as u8) << 2];
    sblk.extend_from_slice(&recs);
    let mut sbatch = vec![0u8; 49];
    sbatch[4] = 2;
    sbatch[9..11].copy_from_slice(&2i16.to_be_bytes());
    sbatch[45..49].copy_from_slice(&2i32.to_be_bytes());
    sbatch.extend_from_slice(&sblk);
    let mut out_sn = Vec::new();
    parse_record_batch_v2(300, &sbatch, 10, &mut out_sn);
    assert_eq!((out_sn.len(), out_sn[0].offset, out_sn[1].value.as_str()), (2, 300, "beta"));
}
