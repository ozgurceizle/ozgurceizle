//! MPEG-TS → MP4 remuxer (H.264 video + AAC audio), pure Rust.
//!
//! HLS downloads arrive as one concatenated `.ts` file (plus optional
//! separate audio renditions, e.g. a Turkish dub). Players and phones prefer
//! MP4, so the streams are copied (no re-encoding) into an MP4 container:
//!
//! * TS packets → PAT/PMT → PES per elementary stream (PTS/DTS, 33-bit wrap)
//! * H.264 Annex-B access units → AVCC (length-prefixed) samples, SPS/PPS
//!   into `avcC`, IDR frames as sync samples, `ctts` for B-frame reordering
//! * AAC ADTS frames → raw AAC samples (1024 samples each), `esds` config
//!
//! Anything else (HEVC, AC-3 …) is reported as unsupported; the caller keeps
//! the original `.ts` file then, which the app can still play.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read};
use std::path::{Path, PathBuf};

use bytes::Bytes;
use mp4::{
    AacConfig, AudioObjectType, AvcConfig, ChannelConfig, MediaConfig, Mp4Config, Mp4Sample,
    Mp4Writer, SampleFreqIndex, TrackConfig, TrackType,
};

const TS_PACKET: usize = 188;
const PTS_WRAP: i64 = 1 << 33;
const AAC_FRAME_SAMPLES: u32 = 1024;
const VIDEO_TIMESCALE: u32 = 90_000;

/// A separate audio rendition (TS with AAC, or raw ADTS `.aac`).
#[derive(Debug, Clone)]
pub struct AudioInput {
    pub path: PathBuf,
    /// ISO 639-2/T three-letter code for the MP4 track ("tur", "eng", "und").
    pub language: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RemuxInfo {
    pub width: u16,
    pub height: u16,
    pub video_samples: u32,
    pub audio_tracks: u32,
}

/* ------------------------------------------------------------------ TS */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    H264,
    Aac,
    Other,
}

struct Pes {
    pts: Option<i64>,
    dts: Option<i64>,
    payload: Vec<u8>,
}

fn read_ts_time(b: &[u8]) -> i64 {
    (((b[0] as i64 >> 1) & 0x07) << 30)
        | ((b[1] as i64) << 22)
        | (((b[2] as i64) >> 1) << 15)
        | ((b[3] as i64) << 7)
        | ((b[4] as i64) >> 1)
}

fn parse_pes(data: &[u8]) -> Option<Pes> {
    if data.len() < 9 || data[0] != 0 || data[1] != 0 || data[2] != 1 {
        return None;
    }
    let flags = data[7];
    let header_len = data[8] as usize;
    let payload_start = 9 + header_len;
    if payload_start > data.len() {
        return None;
    }
    let pts = (flags & 0x80 != 0 && data.len() >= 14).then(|| read_ts_time(&data[9..14]));
    let dts = (flags & 0x40 != 0 && data.len() >= 19).then(|| read_ts_time(&data[14..19]));
    Some(Pes {
        pts,
        dts,
        payload: data[payload_start..].to_vec(),
    })
}

/// Walks a TS file and calls `on_pes(kind, pes)` for every complete PES of the
/// first H.264 stream and every AAC stream (in file order).
fn for_each_pes(path: &Path, mut on_pes: impl FnMut(Kind, u16, Pes) -> bool) -> Result<(), String> {
    let mut reader =
        BufReader::with_capacity(1 << 20, File::open(path).map_err(|e| e.to_string())?);
    let mut pmt_pid: Option<u16> = None;
    let mut kinds: HashMap<u16, Kind> = HashMap::new();
    let mut buffers: HashMap<u16, Vec<u8>> = HashMap::new();
    let mut pkt = [0u8; TS_PACKET];
    let mut video_pid: Option<u16> = None;

    let flush = |pid: u16,
                 buf: &mut Vec<u8>,
                 kinds: &HashMap<u16, Kind>,
                 on_pes: &mut dyn FnMut(Kind, u16, Pes) -> bool|
     -> bool {
        if buf.is_empty() {
            return true;
        }
        let data = std::mem::take(buf);
        match (kinds.get(&pid), parse_pes(&data)) {
            (Some(&kind), Some(pes)) => on_pes(kind, pid, pes),
            _ => true,
        }
    };

    loop {
        // Read one packet, resyncing on a lost 0x47.
        match reader.read_exact(&mut pkt[..1]) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(e.to_string()),
        }
        if pkt[0] != 0x47 {
            continue;
        }
        if reader.read_exact(&mut pkt[1..]).is_err() {
            break;
        }
        let pusi = pkt[1] & 0x40 != 0;
        let pid = (((pkt[1] & 0x1f) as u16) << 8) | pkt[2] as u16;
        let afc = (pkt[3] >> 4) & 0x03;
        if afc & 0x01 == 0 {
            continue; // no payload
        }
        let mut off = 4usize;
        if afc & 0x02 != 0 {
            off += 1 + pkt[4] as usize;
        }
        if off >= TS_PACKET {
            continue;
        }
        let payload = &pkt[off..];

        if pid == 0 || Some(pid) == pmt_pid {
            // PSI section (PAT or PMT); assumed to fit in one packet.
            let start = if pusi {
                1 + payload[0] as usize
            } else {
                continue;
            };
            let sec = match payload.get(start..) {
                Some(s) if s.len() >= 12 => s,
                _ => continue,
            };
            let section_len = (((sec[1] & 0x0f) as usize) << 8) | sec[2] as usize;
            let end = (3 + section_len).saturating_sub(4).min(sec.len());
            if pid == 0 {
                let mut i = 8;
                while i + 4 <= end {
                    let program = ((sec[i] as u16) << 8) | sec[i + 1] as u16;
                    if program != 0 {
                        pmt_pid = Some((((sec[i + 2] & 0x1f) as u16) << 8) | sec[i + 3] as u16);
                        break;
                    }
                    i += 4;
                }
            } else {
                let info_len = (((sec[10] & 0x0f) as usize) << 8) | sec[11] as usize;
                let mut i = 12 + info_len;
                while i + 5 <= end {
                    let stream_type = sec[i];
                    let es_pid = (((sec[i + 1] & 0x1f) as u16) << 8) | sec[i + 2] as u16;
                    let es_len = (((sec[i + 3] & 0x0f) as usize) << 8) | sec[i + 4] as usize;
                    let kind = match stream_type {
                        0x1b => Kind::H264,
                        0x0f => Kind::Aac,
                        _ => Kind::Other,
                    };
                    if kind == Kind::H264 && video_pid.is_none() {
                        video_pid = Some(es_pid);
                    }
                    if kind != Kind::H264 || video_pid == Some(es_pid) {
                        kinds.entry(es_pid).or_insert(kind);
                    }
                    i += 5 + es_len;
                }
            }
            continue;
        }

        if !kinds.contains_key(&pid) {
            continue;
        }
        let buf = buffers.entry(pid).or_default();
        if pusi {
            if !flush(pid, buf, &kinds, &mut on_pes) {
                return Ok(());
            }
            buf.extend_from_slice(payload);
        } else if !buf.is_empty() {
            buf.extend_from_slice(payload);
        }
    }
    let pids: Vec<u16> = buffers.keys().copied().collect();
    for pid in pids {
        if let Some(buf) = buffers.get_mut(&pid) {
            if !flush(pid, buf, &kinds, &mut on_pes) {
                break;
            }
        }
    }
    Ok(())
}

/// Turns 33-bit wrapping timestamps into a monotonic 64-bit timeline.
#[derive(Default)]
struct Unwrap {
    last: Option<i64>,
    offset: i64,
}

impl Unwrap {
    fn fix(&mut self, raw: i64) -> i64 {
        if let Some(last) = self.last {
            if raw + self.offset < last - PTS_WRAP / 2 {
                self.offset += PTS_WRAP;
            }
        }
        let v = raw + self.offset;
        self.last = Some(v);
        v
    }
}

/* ---------------------------------------------------------------- H.264 */

fn nal_units(data: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut i = 0;
    let mut start: Option<usize> = None;
    while i + 3 <= data.len() {
        if data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 {
            if let Some(s) = start {
                let mut end = i;
                while end > s && data[end - 1] == 0 {
                    end -= 1;
                }
                if end > s {
                    out.push(&data[s..end]);
                }
            }
            i += 3;
            start = Some(i);
        } else {
            i += 1;
        }
    }
    if let Some(s) = start {
        if s < data.len() {
            out.push(&data[s..]);
        }
    }
    out
}

struct BitReader {
    data: Vec<u8>,
    pos: usize,
}

impl BitReader {
    fn new(nal: &[u8]) -> Self {
        // Drop emulation-prevention bytes (00 00 03 → 00 00).
        let mut data = Vec::with_capacity(nal.len());
        let mut zeros = 0;
        for &b in nal {
            if zeros >= 2 && b == 3 {
                zeros = 0;
                continue;
            }
            zeros = if b == 0 { zeros + 1 } else { 0 };
            data.push(b);
        }
        Self { data, pos: 0 }
    }
    fn bit(&mut self) -> Option<u32> {
        let byte = *self.data.get(self.pos / 8)?;
        let v = (byte >> (7 - self.pos % 8)) & 1;
        self.pos += 1;
        Some(v as u32)
    }
    fn bits(&mut self, n: u32) -> Option<u32> {
        let mut v = 0;
        for _ in 0..n {
            v = (v << 1) | self.bit()?;
        }
        Some(v)
    }
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some(((1u64 << zeros) - 1 + self.bits(zeros)? as u64) as u32)
    }
    fn se(&mut self) -> Option<i32> {
        let k = self.ue()? as i64;
        Some(if k % 2 == 1 {
            ((k + 1) / 2) as i32
        } else {
            -(k / 2) as i32
        })
    }
}

/// Picture size from an SPS NAL (including the header byte).
fn sps_dimensions(sps: &[u8]) -> Option<(u16, u16)> {
    let mut r = BitReader::new(sps.get(1..)?);
    let profile = r.bits(8)?;
    r.bits(16)?; // constraint flags + level
    r.ue()?; // seq_parameter_set_id
    let mut chroma_format = 1;
    if matches!(
        profile,
        100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135
    ) {
        chroma_format = r.ue()?;
        if chroma_format == 3 {
            r.bit()?;
        }
        r.ue()?; // bit_depth_luma
        r.ue()?; // bit_depth_chroma
        r.bit()?; // qpprime
        if r.bit()? == 1 {
            let lists = if chroma_format == 3 { 12 } else { 8 };
            for i in 0..lists {
                if r.bit()? == 1 {
                    let size = if i < 6 { 16 } else { 64 };
                    let (mut last, mut next) = (8i32, 8i32);
                    for _ in 0..size {
                        if next != 0 {
                            next = (last + r.se()? + 256) % 256;
                        }
                        last = if next == 0 { last } else { next };
                    }
                }
            }
        }
    }
    r.ue()?; // log2_max_frame_num
    let poc_type = r.ue()?;
    if poc_type == 0 {
        r.ue()?;
    } else if poc_type == 1 {
        r.bit()?;
        r.se()?;
        r.se()?;
        for _ in 0..r.ue()? {
            r.se()?;
        }
    }
    r.ue()?; // max_num_ref_frames
    r.bit()?;
    let width_mbs = r.ue()? + 1;
    let height_map = r.ue()? + 1;
    let frame_mbs_only = r.bit()?;
    if frame_mbs_only == 0 {
        r.bit()?;
    }
    r.bit()?; // direct_8x8
    let (mut cl, mut cr, mut ct, mut cb) = (0, 0, 0, 0);
    if r.bit()? == 1 {
        cl = r.ue()?;
        cr = r.ue()?;
        ct = r.ue()?;
        cb = r.ue()?;
    }
    let (sub_w, sub_h) = match chroma_format {
        0 | 3 => (1, 1),
        2 => (2, 1),
        _ => (2, 2),
    };
    let crop_x = sub_w * (cl + cr);
    let crop_y = sub_h * (2 - frame_mbs_only) * (ct + cb);
    let width = (width_mbs * 16).checked_sub(crop_x)?;
    let height = ((2 - frame_mbs_only) * height_map * 16).checked_sub(crop_y)?;
    Some((width as u16, height as u16))
}

/// Annex-B access unit → (AVCC sample, is IDR). SPS/PPS/AUD are dropped.
fn to_avcc(au: &[u8], sps: &mut Option<Vec<u8>>, pps: &mut Option<Vec<u8>>) -> (Vec<u8>, bool) {
    let mut out = Vec::with_capacity(au.len() + 16);
    let mut idr = false;
    for nal in nal_units(au) {
        match nal[0] & 0x1f {
            7 => {
                if sps.is_none() {
                    *sps = Some(nal.to_vec());
                }
            }
            8 => {
                if pps.is_none() {
                    *pps = Some(nal.to_vec());
                }
            }
            9 => {}
            t => {
                if t == 5 {
                    idr = true;
                }
                out.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                out.extend_from_slice(nal);
            }
        }
    }
    (out, idr)
}

/* ------------------------------------------------------------------ AAC */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct AdtsConfig {
    object_type: u8,
    freq_index: u8,
    channels: u8,
}

const SAMPLE_RATES: [u32; 13] = [
    96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

impl AdtsConfig {
    fn sample_rate(&self) -> u32 {
        SAMPLE_RATES
            .get(self.freq_index as usize)
            .copied()
            .unwrap_or(44100)
    }
}

/// Splits ADTS frames: (config, raw AAC payload) for each frame.
fn adts_frames(data: &[u8]) -> Vec<(AdtsConfig, &[u8])> {
    let mut out = Vec::new();
    let mut i = 0;
    while i + 7 <= data.len() {
        if data[i] != 0xff || data[i + 1] & 0xf6 != 0xf0 {
            i += 1;
            continue;
        }
        let protection_absent = data[i + 1] & 0x01;
        let header = if protection_absent == 1 { 7 } else { 9 };
        let frame_len = (((data[i + 3] & 0x03) as usize) << 11)
            | ((data[i + 4] as usize) << 3)
            | ((data[i + 5] as usize) >> 5);
        if frame_len < header || i + frame_len > data.len() {
            break;
        }
        let cfg = AdtsConfig {
            object_type: ((data[i + 2] >> 6) & 0x03) + 1,
            freq_index: (data[i + 2] >> 2) & 0x0f,
            channels: ((data[i + 2] & 0x01) << 2) | (data[i + 3] >> 6),
        };
        out.push((cfg, &data[i + header..i + frame_len]));
        i += frame_len;
    }
    out
}

fn skip_id3(data: &[u8]) -> &[u8] {
    if data.len() > 10 && &data[..3] == b"ID3" {
        let size = ((data[6] as usize & 0x7f) << 21)
            | ((data[7] as usize & 0x7f) << 14)
            | ((data[8] as usize & 0x7f) << 7)
            | (data[9] as usize & 0x7f);
        return data.get(10 + size..).unwrap_or(&[]);
    }
    data
}

fn aac_track(cfg: AdtsConfig, language: &str) -> Result<TrackConfig, String> {
    Ok(TrackConfig {
        track_type: TrackType::Audio,
        timescale: cfg.sample_rate(),
        language: language.to_string(),
        media_conf: MediaConfig::AacConfig(AacConfig {
            bitrate: 128_000,
            profile: AudioObjectType::try_from(cfg.object_type).map_err(|e| e.to_string())?,
            freq_index: SampleFreqIndex::try_from(cfg.freq_index).map_err(|e| e.to_string())?,
            chan_conf: ChannelConfig::try_from(cfg.channels.max(1)).map_err(|e| e.to_string())?,
        }),
    })
}

/// True for a raw ADTS (`.aac`, possibly with an ID3 header) file.
fn is_raw_adts(path: &Path) -> bool {
    let mut head = [0u8; 4096];
    let Ok(mut f) = File::open(path) else {
        return false;
    };
    let n = f.read(&mut head).unwrap_or(0);
    let data = skip_id3(&head[..n]);
    data.len() >= 2 && data[0] == 0xff && data[1] & 0xf6 == 0xf0
}

/// First ADTS config of an audio input (TS or raw ADTS).
fn probe_audio(path: &Path) -> Option<AdtsConfig> {
    if is_raw_adts(path) {
        let data = std::fs::read(path).ok()?;
        return adts_frames(skip_id3(&data)).first().map(|f| f.0);
    }
    let mut found = None;
    let _ = for_each_pes(path, |kind, _, pes| {
        if kind == Kind::Aac {
            found = adts_frames(&pes.payload).first().map(|f| f.0);
        }
        found.is_none()
    });
    found
}

/* ---------------------------------------------------------------- remux */

/// Copies the H.264 video and AAC audio of `video_ts` (plus `extra_audio`
/// renditions) into `out`. Fails without touching the input when the video
/// is not H.264 (HEVC etc.).
pub fn remux_to_mp4(
    video_ts: &Path,
    main_language: &str,
    extra_audio: &[AudioInput],
    out: &Path,
) -> Result<RemuxInfo, String> {
    // Pass 1: codec configuration.
    let (mut sps, mut pps): (Option<Vec<u8>>, Option<Vec<u8>>) = (None, None);
    let mut main_audio: Option<(u16, AdtsConfig)> = None;
    let mut first_video_pts: Option<i64> = None;
    for_each_pes(video_ts, |kind, pid, pes| {
        match kind {
            Kind::H264 => {
                if first_video_pts.is_none() {
                    first_video_pts = pes.pts;
                }
                let _ = to_avcc(&pes.payload, &mut sps, &mut pps);
            }
            Kind::Aac if main_audio.is_none() => {
                if let Some((cfg, _)) = adts_frames(&pes.payload).first() {
                    main_audio = Some((pid, *cfg));
                }
            }
            _ => {}
        }
        !(sps.is_some() && pps.is_some() && main_audio.is_some())
    })?;
    let (sps, pps) = match (sps, pps) {
        (Some(s), Some(p)) => (s, p),
        _ => return Err("video H.264 değil (HEVC vb.); dosya .ts olarak kalıyor".into()),
    };
    let (width, height) = sps_dimensions(&sps).unwrap_or((1280, 720));

    let writer = BufWriter::with_capacity(1 << 20, File::create(out).map_err(|e| e.to_string())?);
    let config = Mp4Config {
        major_brand: "isom".parse().map_err(|e: mp4::Error| e.to_string())?,
        minor_version: 512,
        compatible_brands: ["isom", "iso2", "avc1", "mp41"]
            .iter()
            .filter_map(|b| b.parse().ok())
            .collect(),
        timescale: 1000,
    };
    let mut mp4 = Mp4Writer::write_start(writer, &config).map_err(|e| e.to_string())?;
    mp4.add_track(&TrackConfig {
        track_type: TrackType::Video,
        timescale: VIDEO_TIMESCALE,
        language: "und".into(),
        media_conf: MediaConfig::AvcConfig(AvcConfig {
            width,
            height,
            seq_param_set: sps.clone(),
            pic_param_set: pps.clone(),
        }),
    })
    .map_err(|e| e.to_string())?;
    let mut next_track = 2u32;
    let main_audio_track = match main_audio {
        Some((pid, cfg)) => {
            mp4.add_track(&aac_track(cfg, main_language)?)
                .map_err(|e| e.to_string())?;
            next_track += 1;
            Some((pid, next_track - 1, cfg))
        }
        None => None,
    };
    let mut extras = Vec::new();
    for input in extra_audio {
        if let Some(cfg) = probe_audio(&input.path) {
            mp4.add_track(&aac_track(cfg, &input.language)?)
                .map_err(|e| e.to_string())?;
            extras.push((input.path.clone(), next_track, cfg));
            next_track += 1;
        }
    }

    // Pass 2: samples.
    let mut info = RemuxInfo {
        width,
        height,
        audio_tracks: (main_audio_track.is_some() as u32) + extras.len() as u32,
        ..Default::default()
    };
    let (mut sps_slot, mut pps_slot) = (Some(sps), Some(pps));
    let mut dts_clock = Unwrap::default();
    let mut pts_clock = Unwrap::default();
    let mut audio_clock = Unwrap::default();
    let mut base_dts: Option<i64> = None;
    let mut pending: Option<(i64, i64, Vec<u8>, bool)> = None;
    let mut last_duration: u32 = 3003;
    let mut audio_count: u64 = 0;
    let mut error: Option<String> = None;
    let video_start_pts = first_video_pts.unwrap_or(0);

    for_each_pes(video_ts, |kind, pid, pes| {
        match kind {
            Kind::H264 => {
                let Some(pts_raw) = pes.pts else { return true };
                let pts = pts_clock.fix(pts_raw);
                let dts = dts_clock.fix(pes.dts.unwrap_or(pts_raw));
                let (sample, idr) = to_avcc(&pes.payload, &mut sps_slot, &mut pps_slot);
                if sample.is_empty() {
                    return true;
                }
                let base = *base_dts.get_or_insert(dts);
                if let Some((pdts, ppts, bytes, sync)) = pending.take() {
                    let dur = (dts - pdts).clamp(1, 90_000) as u32;
                    last_duration = dur;
                    let s = Mp4Sample {
                        start_time: (pdts - base) as u64,
                        duration: dur,
                        rendering_offset: (ppts - pdts) as i32,
                        is_sync: sync,
                        bytes: Bytes::from(bytes),
                    };
                    if let Err(e) = mp4.write_sample(1, &s) {
                        error = Some(e.to_string());
                        return false;
                    }
                    info.video_samples += 1;
                }
                pending = Some((dts, pts, sample, idr));
            }
            Kind::Aac => {
                if let Some((main_pid, track, cfg)) = main_audio_track {
                    if pid != main_pid {
                        return true;
                    }
                    let start = pes.pts.map(|p| audio_clock.fix(p));
                    for (n, (_, frame)) in adts_frames(&pes.payload).into_iter().enumerate() {
                        // Audio that starts before the first picture is dropped (keeps A/V in sync).
                        if let Some(s) = start {
                            let at = s + n as i64 * AAC_FRAME_SAMPLES as i64 * 90_000
                                / cfg.sample_rate() as i64;
                            if audio_count == 0 && at + 90_000 / 50 < video_start_pts {
                                continue;
                            }
                        }
                        let s = Mp4Sample {
                            start_time: audio_count * AAC_FRAME_SAMPLES as u64,
                            duration: AAC_FRAME_SAMPLES,
                            rendering_offset: 0,
                            is_sync: true,
                            bytes: Bytes::copy_from_slice(frame),
                        };
                        if let Err(e) = mp4.write_sample(track, &s) {
                            error = Some(e.to_string());
                            return false;
                        }
                        audio_count += 1;
                    }
                }
            }
            Kind::Other => {}
        }
        true
    })?;
    if let Some(e) = error {
        return Err(e);
    }
    if let Some((pdts, ppts, bytes, sync)) = pending.take() {
        let base = base_dts.unwrap_or(pdts);
        let s = Mp4Sample {
            start_time: (pdts - base) as u64,
            duration: last_duration,
            rendering_offset: (ppts - pdts) as i32,
            is_sync: sync,
            bytes: Bytes::from(bytes),
        };
        mp4.write_sample(1, &s).map_err(|e| e.to_string())?;
        info.video_samples += 1;
    }

    for (path, track, _) in extras {
        let mut count: u64 = 0;
        let mut write = |frame: &[u8]| -> Result<(), String> {
            let s = Mp4Sample {
                start_time: count * AAC_FRAME_SAMPLES as u64,
                duration: AAC_FRAME_SAMPLES,
                rendering_offset: 0,
                is_sync: true,
                bytes: Bytes::copy_from_slice(frame),
            };
            count += 1;
            mp4.write_sample(track, &s).map_err(|e| e.to_string())
        };
        if is_raw_adts(&path) {
            let data = std::fs::read(&path).map_err(|e| e.to_string())?;
            // Packed audio segments each start with an ID3 tag; strip them all.
            let mut rest: &[u8] = &data;
            while !rest.is_empty() {
                rest = skip_id3(rest);
                let frames = adts_frames(rest);
                let Some(&(_, last)) = frames.last() else {
                    break;
                };
                for (_, f) in &frames {
                    write(f)?;
                }
                let consumed = (last.as_ptr() as usize + last.len()) - rest.as_ptr() as usize;
                rest = &rest[consumed..];
            }
        } else {
            let mut err = None;
            for_each_pes(&path, |kind, _, pes| {
                if kind == Kind::Aac {
                    for (_, f) in adts_frames(&pes.payload) {
                        if let Err(e) = write(f) {
                            err = Some(e);
                            return false;
                        }
                    }
                }
                true
            })?;
            if let Some(e) = err {
                return Err(e);
            }
        }
    }

    mp4.write_end().map_err(|e| e.to_string())?;
    Ok(info)
}

/// ISO 639-1 ("tr") or a label ("Türkçe Dublaj") → ISO 639-2/T for MP4 tracks.
pub fn mp4_language(code_or_label: &str) -> String {
    let l = code_or_label.to_lowercase();
    let pairs = [
        ("tr", "tur", ["türk", "turk"]),
        ("en", "eng", ["ingiliz", "english"]),
        ("de", "deu", ["almanca", "german"]),
        ("fr", "fra", ["fransız", "french"]),
        ("es", "spa", ["ispanyol", "spanish"]),
        ("ja", "jpn", ["japon", "japanese"]),
        ("ko", "kor", ["kore", "korean"]),
        ("ar", "ara", ["arap", "arabic"]),
        ("ru", "rus", ["rusça", "russian"]),
    ];
    for (two, three, words) in pairs {
        if l == two
            || l == three
            || l.starts_with(&format!("{two}-"))
            || words.iter().any(|w| l.contains(w))
        {
            return three.to_string();
        }
    }
    if l.contains("dublaj") {
        return "tur".into();
    }
    "und".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sps_1080p_with_cropping() {
        // High profile 1920x1080 (1088 coded, 8 rows cropped) from a real stream.
        let sps = [
            0x67, 0x64, 0x00, 0x28, 0xac, 0xd9, 0x40, 0x78, 0x02, 0x27, 0xe5, 0xc0, 0x44, 0x00,
            0x00, 0x03, 0x00, 0x04, 0x00, 0x00, 0x03, 0x00, 0xf0, 0x3c, 0x60, 0xc6, 0x58,
        ];
        assert_eq!(sps_dimensions(&sps), Some((1920, 1080)));
    }

    #[test]
    fn adts_frames_are_split() {
        // Two silent ADTS frames (LC, 44.1 kHz, stereo), 9 bytes each with header.
        let frame = [0xff, 0xf1, 0x50, 0x80, 0x01, 0x3f, 0xfc, 0xde, 0xad];
        let mut data = frame.to_vec();
        data.extend_from_slice(&frame);
        let frames = adts_frames(&data);
        assert_eq!(frames.len(), 2);
        assert_eq!(
            frames[0].0,
            AdtsConfig {
                object_type: 2,
                freq_index: 4,
                channels: 2
            }
        );
        assert_eq!(frames[0].1, &[0xde, 0xad]);
    }

    #[test]
    fn annexb_to_avcc_strips_parameter_sets() {
        let au = [
            0, 0, 0, 1, 0x09, 0xf0, 0, 0, 0, 1, 0x67, 0xaa, 0, 0, 1, 0x68, 0xbb, 0, 0, 1, 0x65,
            0x11, 0x22,
        ];
        let (mut sps, mut pps) = (None, None);
        let (avcc, idr) = to_avcc(&au, &mut sps, &mut pps);
        assert!(idr);
        assert_eq!(sps.as_deref(), Some(&[0x67, 0xaa][..]));
        assert_eq!(pps.as_deref(), Some(&[0x68, 0xbb][..]));
        assert_eq!(avcc, vec![0, 0, 0, 3, 0x65, 0x11, 0x22]);
    }

    #[test]
    fn languages() {
        assert_eq!(mp4_language("tr"), "tur");
        assert_eq!(mp4_language("Türkçe Dublaj"), "tur");
        assert_eq!(mp4_language("English"), "eng");
        assert_eq!(mp4_language("?"), "und");
    }
}

/// End-to-end check against real encoder output (needs ffmpeg; skipped otherwise):
///   cargo test --lib remux_real_ts -- --ignored --nocapture
#[cfg(test)]
mod real_ts {
    use super::*;

    #[test]
    #[ignore]
    fn remux_real_ts() {
        let dir = std::env::var("REMUX_TEST_DIR").expect("REMUX_TEST_DIR");
        let dir = Path::new(&dir);
        let extra = [
            AudioInput {
                path: dir.join("dub.ts"),
                language: "tur".into(),
            },
            AudioInput {
                path: dir.join("dub.aac"),
                language: "eng".into(),
            },
        ];
        let info = remux_to_mp4(&dir.join("main.ts"), "eng", &extra, &dir.join("out.mp4")).unwrap();
        println!("{info:?}");
        assert_eq!((info.width, info.height), (1280, 720));
        assert_eq!(info.audio_tracks, 3);
    }
}
