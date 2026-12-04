use crate::config::{InternetOptions, ProxyOptions};
use crate::resilience::{execute_resilient_request, ResilienceContext, ResiliencePolicyConfig};
use crate::services_extra::{
    clamp_normalized_bbox, OcrLineBoxDto, OcrNormalizedBbox, OcrStructuredResultDto, OcrWordBoxDto,
};
use crate::system_health::SystemHealthManager;
use crate::token_fetcher::build_http_client_for_url;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const CHROMIUM_LENS_UPLOAD_ENDPOINT: &str = "https://lensfrontend-pa.googleapis.com/v1/crupload";
const CHROMIUM_LENS_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const WIRE_VARINT: u32 = 0;
const WIRE_FIXED64: u32 = 1;
const WIRE_LENGTH_DELIMITED: u32 = 2;
const WIRE_START_GROUP: u32 = 3;
const WIRE_END_GROUP: u32 = 4;
const WIRE_FIXED32: u32 = 5;

const MAX_PROTO_DEPTH: usize = 16;
const MAX_REPEATED_ITEMS: usize = 5_000;
const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;

/* -------------------------------------------------------------------------- */
/*  Zero-Dependency Bounded Protobuf3 Wire Codec                              */
/* -------------------------------------------------------------------------- */

struct ProtoWriter {
    buf: Vec<u8>,
}

impl ProtoWriter {
    fn new() -> Self {
        Self { buf: Vec::new() }
    }

    fn write_varint(&mut self, mut value: u64) {
        while value > 0x7f {
            self.buf.push(((value & 0x7f) as u8) | 0x80);
            value >>= 7;
        }
        self.buf.push((value & 0x7f) as u8);
    }

    fn write_tag(&mut self, field_number: u32, wire_type: u32) {
        self.write_varint(((field_number as u64) << 3) | ((wire_type & 0x07) as u64));
    }

    fn write_uint64_field(&mut self, field_number: u32, value: u64) {
        if value == 0 {
            return;
        }
        self.write_tag(field_number, WIRE_VARINT);
        self.write_varint(value);
    }

    fn write_int32_field(&mut self, field_number: u32, value: i32, write_zero: bool) {
        if value == 0 && !write_zero {
            return;
        }
        self.write_tag(field_number, WIRE_VARINT);
        self.write_varint(value as i64 as u64);
    }

    fn write_bytes_field(&mut self, field_number: u32, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.write_tag(field_number, WIRE_LENGTH_DELIMITED);
        self.write_varint(bytes.len() as u64);
        self.buf.extend_from_slice(bytes);
    }

    fn write_string_field(&mut self, field_number: u32, text: &str) {
        if text.is_empty() {
            return;
        }
        self.write_bytes_field(field_number, text.as_bytes());
    }

    fn write_message_field<F>(&mut self, field_number: u32, build: F)
    where
        F: FnOnce(&mut ProtoWriter),
    {
        let mut sub = ProtoWriter::new();
        build(&mut sub);
        if !sub.buf.is_empty() {
            self.write_bytes_field(field_number, &sub.buf);
        }
    }

    fn finish(self) -> Vec<u8> {
        self.buf
    }
}

struct ProtoReader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> ProtoReader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn has_more(&self) -> bool {
        self.pos < self.bytes.len()
    }

    fn read_varint(&mut self) -> Result<u64, String> {
        let mut result: u64 = 0;
        let mut shift: u32 = 0;
        for _ in 0..10 {
            if self.pos >= self.bytes.len() {
                return Err("Truncated protobuf while reading varint.".to_string());
            }
            let b = self.bytes[self.pos];
            self.pos += 1;
            result |= ((b & 0x7f) as u64) << shift;
            if (b & 0x80) == 0 {
                return Ok(result);
            }
            shift += 7;
        }
        Err("Invalid protobuf varint (exceeds 64 bits).".to_string())
    }

    fn read_int32(&mut self) -> Result<i32, String> {
        Ok(self.read_varint()? as i32)
    }

    fn read_tag(&mut self) -> Result<(u32, u32), String> {
        let tag = self.read_varint()?;
        let field_number = (tag >> 3) as u32;
        let wire_type = (tag & 0x07) as u32;
        if field_number == 0 {
            return Err("Invalid protobuf tag (fieldNumber == 0).".to_string());
        }
        Ok((field_number, wire_type))
    }

    fn read_float32(&mut self) -> Result<f32, String> {
        if self.pos + 4 > self.bytes.len() {
            return Err("Truncated protobuf while reading float32.".to_string());
        }
        let arr: [u8; 4] = self.bytes[self.pos..self.pos + 4]
            .try_into()
            .map_err(|_| "Error reading float32.".to_string())?;
        self.pos += 4;
        Ok(f32::from_le_bytes(arr))
    }

    fn read_bytes(&mut self) -> Result<&'a [u8], String> {
        let len = self.read_varint()? as usize;
        if len > self.bytes.len().saturating_sub(self.pos) {
            return Err("Length-delimited field exceeds protobuf buffer bounds.".to_string());
        }
        let slice = &self.bytes[self.pos..self.pos + len];
        self.pos += len;
        Ok(slice)
    }

    fn read_string(&mut self) -> Result<String, String> {
        let slice = self.read_bytes()?;
        Ok(String::from_utf8_lossy(slice).into_owned())
    }

    fn skip_field(&mut self, wire_type: u32, depth: usize) -> Result<(), String> {
        if depth > MAX_PROTO_DEPTH {
            return Err("Maximum protobuf nesting depth exceeded.".to_string());
        }
        match wire_type {
            WIRE_VARINT => {
                self.read_varint()?;
                Ok(())
            }
            WIRE_FIXED64 => {
                if self.pos + 8 > self.bytes.len() {
                    return Err("Truncated protobuf while skipping fixed64.".to_string());
                }
                self.pos += 8;
                Ok(())
            }
            WIRE_LENGTH_DELIMITED => {
                self.read_bytes()?;
                Ok(())
            }
            WIRE_FIXED32 => {
                if self.pos + 4 > self.bytes.len() {
                    return Err("Truncated protobuf while skipping fixed32.".to_string());
                }
                self.pos += 4;
                Ok(())
            }
            WIRE_START_GROUP => {
                while self.has_more() {
                    let (_, inner_wt) = self.read_tag()?;
                    if inner_wt == WIRE_END_GROUP {
                        return Ok(());
                    }
                    self.skip_field(inner_wt, depth + 1)?;
                }
                Err("Unclosed protobuf group.".to_string())
            }
            WIRE_END_GROUP => Ok(()),
            _ => Err(format!("Unknown protobuf wire type: {wire_type}")),
        }
    }
}

/* -------------------------------------------------------------------------- */
/*  Chromium Lens Overlay Message Types                                       */
/* -------------------------------------------------------------------------- */

#[derive(Debug, Clone)]
pub struct LensCenterRotatedBox {
    pub center_x: f32,
    pub center_y: f32,
    pub width: f32,
    pub height: f32,
    pub rotation_z: f32,
    pub coordinate_type: i32,
}

#[derive(Debug, Clone)]
pub struct LensWordProto {
    pub plain_text: String,
    pub text_separator: String,
    pub r#box: Option<LensCenterRotatedBox>,
    pub formula_latex: String,
}

#[derive(Debug, Clone)]
pub struct LensLineProto {
    pub words: Vec<LensWordProto>,
    pub r#box: Option<LensCenterRotatedBox>,
}

#[derive(Debug, Clone)]
pub struct LensParagraphProto {
    pub paragraph_id: i32,
    pub lines: Vec<LensLineProto>,
    pub r#box: Option<LensCenterRotatedBox>,
    pub content_language: String,
}

#[derive(Debug, Clone)]
pub struct LensDecodedResponse {
    pub error_type: Option<i32>,
    pub content_language: String,
    pub paragraphs: Vec<LensParagraphProto>,
}

fn pseudo_random_u64() -> u64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(1);
    let mut x = nanos ^ 0x9e37_79b9_7f4a_7c15;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    let out = x.wrapping_mul(0x2545_f491_4f6c_dd1d);
    if out == 0 {
        1
    } else {
        out
    }
}

fn map_ocr_code_to_locale(raw_code: &str) -> (&'static str, &'static str) {
    match raw_code.trim().to_ascii_lowercase().as_str() {
        "por" | "pt" | "pt-br" => ("pt-BR", "BR"),
        "spa" | "es" => ("es-ES", "ES"),
        "jpn" | "ja" => ("ja-JP", "JP"),
        "kor" | "ko" => ("ko-KR", "KR"),
        "chs" | "zh" | "zh-cn" => ("zh-CN", "CN"),
        "cht" | "zh-tw" => ("zh-TW", "TW"),
        "fre" | "fra" | "fr" => ("fr-FR", "FR"),
        "ger" | "deu" | "de" => ("de-DE", "DE"),
        "ita" | "it" => ("it-IT", "IT"),
        "rus" | "ru" => ("ru-RU", "RU"),
        _ => ("en-US", "US"),
    }
}

pub fn encode_lens_overlay_request(
    image_bytes: &[u8],
    image_width: u32,
    image_height: u32,
    language: &str,
    region: &str,
) -> Vec<u8> {
    let uuid = pseudo_random_u64();
    let mut analytics_id = [0u8; 16];
    let a = pseudo_random_u64().to_be_bytes();
    let b = pseudo_random_u64().wrapping_add(17).to_be_bytes();
    analytics_id[..8].copy_from_slice(&a);
    analytics_id[8..].copy_from_slice(&b);

    let width = image_width.max(1) as i32;
    let height = image_height.max(1) as i32;

    let mut root = ProtoWriter::new();
    root.write_message_field(1, |objects_req| {
        objects_req.write_message_field(1, |req_ctx| {
            req_ctx.write_message_field(3, |req_id| {
                req_id.write_uint64_field(1, uuid);
                req_id.write_int32_field(2, 1, false);
                req_id.write_int32_field(3, 1, false);
                req_id.write_bytes_field(4, &analytics_id);
            });
            req_ctx.write_message_field(4, |client_ctx| {
                client_ctx.write_int32_field(1, 3, false); // PLATFORM_WEB
                client_ctx.write_int32_field(2, 4, false); // SURFACE_CHROMIUM
                client_ctx.write_message_field(4, |locale| {
                    locale.write_string_field(1, language);
                    locale.write_string_field(2, region);
                    locale.write_string_field(3, "UTC");
                });
                client_ctx.write_string_field(6, "com.google.chrome");
                client_ctx.write_message_field(17, |filters| {
                    filters.write_message_field(1, |filter| {
                        filter.write_int32_field(1, 0, true); // AUTO_FILTER
                    });
                });
                client_ctx.write_message_field(20, |rendering| {
                    rendering.write_int32_field(1, 1, false); // RENDERING_ENV_LENS_OVERLAY
                });
            });
        });
        objects_req.write_message_field(3, |image_data| {
            image_data.write_message_field(1, |payload| {
                payload.write_bytes_field(1, image_bytes);
            });
            image_data.write_message_field(3, |meta| {
                meta.write_int32_field(1, width, false);
                meta.write_int32_field(2, height, false);
            });
        });
    });
    root.finish()
}

fn decode_center_rotated_box(bytes: &[u8], depth: usize) -> Result<LensCenterRotatedBox, String> {
    let mut reader = ProtoReader::new(bytes);
    let mut b = LensCenterRotatedBox {
        center_x: 0.0,
        center_y: 0.0,
        width: 0.0,
        height: 0.0,
        rotation_z: 0.0,
        coordinate_type: 1,
    };
    while reader.has_more() {
        let (field_num, wt) = reader.read_tag()?;
        match (field_num, wt) {
            (1, WIRE_FIXED32) => b.center_x = reader.read_float32()?,
            (2, WIRE_FIXED32) => b.center_y = reader.read_float32()?,
            (3, WIRE_FIXED32) => b.width = reader.read_float32()?,
            (4, WIRE_FIXED32) => b.height = reader.read_float32()?,
            (5, WIRE_FIXED32) => b.rotation_z = reader.read_float32()?,
            (6, WIRE_VARINT) => b.coordinate_type = reader.read_int32()?,
            _ => reader.skip_field(wt, depth + 1)?,
        }
    }
    Ok(b)
}

fn decode_geometry(bytes: &[u8], depth: usize) -> Result<Option<LensCenterRotatedBox>, String> {
    if depth > MAX_PROTO_DEPTH {
        return Ok(None);
    }
    let mut reader = ProtoReader::new(bytes);
    let mut out = None;
    while reader.has_more() {
        let (field_num, wt) = reader.read_tag()?;
        if field_num == 1 && wt == WIRE_LENGTH_DELIMITED {
            out = Some(decode_center_rotated_box(reader.read_bytes()?, depth + 1)?);
        } else {
            reader.skip_field(wt, depth + 1)?;
        }
    }
    Ok(out)
}

fn decode_word(bytes: &[u8], depth: usize) -> Result<LensWordProto, String> {
    let mut reader = ProtoReader::new(bytes);
    let mut word = LensWordProto {
        plain_text: String::new(),
        text_separator: String::new(),
        r#box: None,
        formula_latex: String::new(),
    };
    while reader.has_more() {
        let (field_num, wt) = reader.read_tag()?;
        match (field_num, wt) {
            (1, WIRE_LENGTH_DELIMITED) => word.plain_text = reader.read_string()?,
            (2, WIRE_LENGTH_DELIMITED) => word.text_separator = reader.read_string()?,
            (3, WIRE_LENGTH_DELIMITED) => {
                word.r#box = decode_geometry(reader.read_bytes()?, depth + 1)?;
            }
            (5, WIRE_LENGTH_DELIMITED) => {
                let mut sub = ProtoReader::new(reader.read_bytes()?);
                while sub.has_more() {
                    let (inner_f, inner_wt) = sub.read_tag()?;
                    if inner_f == 1 && inner_wt == WIRE_LENGTH_DELIMITED {
                        word.formula_latex = sub.read_string()?;
                    } else {
                        sub.skip_field(inner_wt, depth + 2)?;
                    }
                }
            }
            _ => reader.skip_field(wt, depth + 1)?,
        }
    }
    Ok(word)
}

fn decode_line(bytes: &[u8], depth: usize) -> Result<LensLineProto, String> {
    let mut reader = ProtoReader::new(bytes);
    let mut line = LensLineProto {
        words: Vec::new(),
        r#box: None,
    };
    while reader.has_more() {
        let (field_num, wt) = reader.read_tag()?;
        match (field_num, wt) {
            (1, WIRE_LENGTH_DELIMITED) => {
                if line.words.len() < MAX_REPEATED_ITEMS {
                    line.words.push(decode_word(reader.read_bytes()?, depth + 1)?);
                } else {
                    reader.skip_field(wt, depth + 1)?;
                }
            }
            (2, WIRE_LENGTH_DELIMITED) => {
                line.r#box = decode_geometry(reader.read_bytes()?, depth + 1)?;
            }
            _ => reader.skip_field(wt, depth + 1)?,
        }
    }
    Ok(line)
}

fn decode_paragraph(bytes: &[u8], depth: usize) -> Result<LensParagraphProto, String> {
    let mut reader = ProtoReader::new(bytes);
    let mut para = LensParagraphProto {
        paragraph_id: 0,
        lines: Vec::new(),
        r#box: None,
        content_language: String::new(),
    };
    while reader.has_more() {
        let (field_num, wt) = reader.read_tag()?;
        match (field_num, wt) {
            (1, WIRE_VARINT) => para.paragraph_id = reader.read_int32()?,
            (2, WIRE_LENGTH_DELIMITED) => {
                if para.lines.len() < MAX_REPEATED_ITEMS {
                    para.lines.push(decode_line(reader.read_bytes()?, depth + 1)?);
                } else {
                    reader.skip_field(wt, depth + 1)?;
                }
            }
            (3, WIRE_LENGTH_DELIMITED) => {
                para.r#box = decode_geometry(reader.read_bytes()?, depth + 1)?;
            }
            (5, WIRE_LENGTH_DELIMITED) => para.content_language = reader.read_string()?,
            _ => reader.skip_field(wt, depth + 1)?,
        }
    }
    Ok(para)
}

fn decode_text_layout(bytes: &[u8], depth: usize) -> Result<Vec<LensParagraphProto>, String> {
    let mut reader = ProtoReader::new(bytes);
    let mut out = Vec::new();
    while reader.has_more() {
        let (field_num, wt) = reader.read_tag()?;
        if field_num == 1 && wt == WIRE_LENGTH_DELIMITED {
            if out.len() < MAX_REPEATED_ITEMS {
                out.push(decode_paragraph(reader.read_bytes()?, depth + 1)?);
            } else {
                reader.skip_field(wt, depth + 1)?;
            }
        } else {
            reader.skip_field(wt, depth + 1)?;
        }
    }
    Ok(out)
}

fn decode_text_message(bytes: &[u8], depth: usize) -> Result<(String, Vec<LensParagraphProto>), String> {
    let mut reader = ProtoReader::new(bytes);
    let mut content_language = String::new();
    let mut paragraphs = Vec::new();
    while reader.has_more() {
        let (field_num, wt) = reader.read_tag()?;
        match (field_num, wt) {
            (1, WIRE_LENGTH_DELIMITED) => {
                paragraphs = decode_text_layout(reader.read_bytes()?, depth + 1)?;
            }
            (2, WIRE_LENGTH_DELIMITED) => content_language = reader.read_string()?,
            _ => reader.skip_field(wt, depth + 1)?,
        }
    }
    Ok((content_language, paragraphs))
}

pub fn decode_lens_overlay_response(bytes: &[u8]) -> Result<LensDecodedResponse, String> {
    let mut reader = ProtoReader::new(bytes);
    let mut error_type: Option<i32> = None;
    let mut content_language = String::new();
    let mut paragraphs = Vec::new();

    while reader.has_more() {
        let (field_num, wt) = reader.read_tag()?;
        if field_num == 1 && wt == WIRE_LENGTH_DELIMITED {
            let mut err_reader = ProtoReader::new(reader.read_bytes()?);
            while err_reader.has_more() {
                let (ef, ewt) = err_reader.read_tag()?;
                if ef == 1 && ewt == WIRE_VARINT {
                    error_type = Some(err_reader.read_int32()?);
                } else {
                    err_reader.skip_field(ewt, 2)?;
                }
            }
        } else if field_num == 2 && wt == WIRE_LENGTH_DELIMITED {
            let mut obj_reader = ProtoReader::new(reader.read_bytes()?);
            while obj_reader.has_more() {
                let (of, owt) = obj_reader.read_tag()?;
                if of == 2 && owt == WIRE_LENGTH_DELIMITED {
                    let (lang, paras) = decode_text_message(obj_reader.read_bytes()?, 2)?;
                    if !lang.is_empty() {
                        content_language = lang;
                    }
                    paragraphs = paras;
                } else {
                    obj_reader.skip_field(owt, 2)?;
                }
            }
        } else {
            reader.skip_field(wt, 1)?;
        }
    }

    Ok(LensDecodedResponse {
        error_type,
        content_language,
        paragraphs,
    })
}

fn lens_box_to_normalized(
    b: &LensCenterRotatedBox,
    image_width: u32,
    image_height: u32,
) -> OcrNormalizedBbox {
    let img_w = image_width.max(1) as f64;
    let img_h = image_height.max(1) as f64;
    let is_image_space = b.coordinate_type == 2;

    let cx = if is_image_space {
        (b.center_x as f64) / img_w
    } else {
        b.center_x as f64
    };
    let cy = if is_image_space {
        (b.center_y as f64) / img_h
    } else {
        b.center_y as f64
    };
    let mut w = if is_image_space {
        (b.width as f64) / img_w
    } else {
        b.width as f64
    };
    let mut h = if is_image_space {
        (b.height as f64) / img_h
    } else {
        b.height as f64
    };

    let rot = b.rotation_z as f64;
    if rot.abs() > 0.01 {
        let cos_a = rot.cos().abs();
        let sin_a = rot.sin().abs();
        let aabb_w = w * cos_a + h * sin_a;
        let aabb_h = w * sin_a + h * cos_a;
        w = aabb_w;
        h = aabb_h;
    }

    clamp_normalized_bbox(cx - w / 2.0, cy - h / 2.0, w, h)
}

fn union_bboxes(boxes: &[OcrNormalizedBbox]) -> Option<OcrNormalizedBbox> {
    if boxes.is_empty() {
        return None;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = 0.0_f64;
    let mut max_y = 0.0_f64;
    for b in boxes {
        min_x = min_x.min(b.x);
        min_y = min_y.min(b.y);
        max_x = max_x.max(b.x + b.w);
        max_y = max_y.max(b.y + b.h);
    }
    Some(clamp_normalized_bbox(
        min_x,
        min_y,
        (max_x - min_x).max(0.005),
        (max_y - min_y).max(0.005),
    ))
}

fn join_words(words: &[LensWordProto]) -> String {
    let mut out = String::new();
    for (idx, w) in words.iter().enumerate() {
        let tok = if !w.plain_text.is_empty() {
            w.plain_text.as_str()
        } else {
            w.formula_latex.as_str()
        };
        if tok.is_empty() {
            continue;
        }
        out.push_str(tok);
        if idx + 1 < words.len() && !w.text_separator.is_empty() {
            out.push_str(&w.text_separator);
        }
    }
    out.trim().to_string()
}

pub fn lens_response_to_ocr_structured(
    decoded: &LensDecodedResponse,
    image_width: u32,
    image_height: u32,
    language_code: &str,
    elapsed_ms: u64,
) -> OcrStructuredResultDto {
    let mut lines: Vec<OcrLineBoxDto> = Vec::new();
    let mut full_text = String::new();
    let mut line_counter: usize = 0;

    for para in &decoded.paragraphs {
        for ln in &para.lines {
            let line_text = join_words(&ln.words);
            if line_text.is_empty() {
                continue;
            }

            let mut words: Vec<OcrWordBoxDto> = Vec::new();
            for (wi, wd) in ln.words.iter().enumerate() {
                let word_text = if !wd.plain_text.trim().is_empty() {
                    wd.plain_text.trim()
                } else {
                    wd.formula_latex.trim()
                };
                if word_text.is_empty() {
                    continue;
                }
                if let Some(wb) = &wd.r#box {
                    words.push(OcrWordBoxDto {
                        id: format!("lens-w-{line_counter}-{wi}"),
                        text: word_text.to_string(),
                        bbox: lens_box_to_normalized(wb, image_width, image_height),
                        confidence: 0.96,
                    });
                }
            }

            let word_bboxes: Vec<OcrNormalizedBbox> = words.iter().map(|w| w.bbox.clone()).collect();
            let line_bbox = ln
                .r#box
                .as_ref()
                .map(|b| lens_box_to_normalized(b, image_width, image_height))
                .or_else(|| union_bboxes(&word_bboxes))
                .or_else(|| {
                    para.r#box
                        .as_ref()
                        .map(|b| lens_box_to_normalized(b, image_width, image_height))
                });

            let Some(bbox) = line_bbox else {
                continue;
            };

            if !full_text.is_empty() {
                full_text.push('\n');
            }
            let text_start = full_text.chars().count();
            full_text.push_str(&line_text);
            let text_end = full_text.chars().count();

            line_counter += 1;
            lines.push(OcrLineBoxDto {
                id: format!("lens-line-{line_counter}"),
                line_index: lines.len(),
                text: line_text,
                bbox,
                confidence: 0.96,
                words,
                text_start,
                text_end,
            });
        }
    }

    let resolved_lang = if !decoded.content_language.is_empty() {
        decoded.content_language.clone()
    } else if !language_code.is_empty() {
        language_code.to_string()
    } else {
        "auto".to_string()
    };

    OcrStructuredResultDto {
        text: full_text,
        lines,
        provider_id: "google-lens".to_string(),
        provider_label: "Google Lens (Chromium Proto)".to_string(),
        language_code: resolved_lang,
        image_width: image_width.max(1),
        image_height: image_height.max(1),
        elapsed_ms: elapsed_ms.max(1),
        engine_kind: "google-lens".to_string(),
        geometry_source: "real".to_string(),
    }
}

/// Runs OCR natively in Rust via Chromium's Google Lens Overlay binary protobuf protocol
/// (`lensfrontend-pa.googleapis.com/v1/crupload`) through the unified resilience engine.
#[allow(clippy::too_many_arguments)]
pub async fn run_google_lens_proto_ocr(
    image_bytes: &[u8],
    image_width: u32,
    image_height: u32,
    language_code: &str,
    api_key: Option<&str>,
    internet: &InternetOptions,
    proxy: &ProxyOptions,
    health: &Arc<SystemHealthManager>,
) -> Result<OcrStructuredResultDto, String> {
    if image_bytes.len() < 16 || image_bytes.len() > MAX_IMAGE_BYTES {
        return Err("Invalid image or exceeds the allowed size limit for Google Lens OCR.".to_string());
    }

    let started = Instant::now();
    let (locale_lang, locale_region) = map_ocr_code_to_locale(language_code);
    let payload = encode_lens_overlay_request(
        image_bytes,
        image_width.max(1),
        image_height.max(1),
        locale_lang,
        locale_region,
    );

    let resilience = ResilienceContext {
        policy: ResiliencePolicyConfig::from_internet_options(internet)
            .with_fallback_timeout(internet.timeout.max(18_000)),
        health: Arc::clone(health),
    };
    let (client, _) = build_http_client_for_url(CHROMIUM_LENS_UPLOAD_ENDPOINT, internet, proxy)
        .map_err(|e| e.to_string())?;
    let optional_api_key = api_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut req = client
        .post(CHROMIUM_LENS_UPLOAD_ENDPOINT)
        .header("Content-Type", "application/x-protobuf")
        .header("Accept", "application/x-protobuf")
        .header("User-Agent", CHROMIUM_LENS_USER_AGENT)
        .header("Accept-Language", format!("{locale_lang},en;q=0.9"))
        .body(payload);

    if let Some(ref key) = optional_api_key {
        req = req.header("X-Goog-Api-Key", key);
    }

    let resp = execute_resilient_request(
        &client,
        req,
        &resilience,
        "google-lens",
        Some("google-lens"),
    )
    .await
    .map_err(|e| format!("Google Lens OCR: {e}"))?;

    if resp.status == 429 {
        return Err(
            "Google Lens (Chromium Proto) reached the request limit (HTTP 429). Try again shortly."
                .to_string(),
        );
    }
    if resp.status == 401 || resp.status == 403 {
        return Err(format!(
            "Google Lens (Chromium Proto) rejected credentials/session (HTTP {}). Configure a Google Lens API key in Settings > Services, or use native OCR / a BYOK provider.",
            resp.status
        ));
    }
    if !resp.is_success() {
        return Err(format!(
            "Google Lens (Chromium Proto) returned HTTP {}.",
            resp.status
        ));
    }

    let decoded = decode_lens_overlay_response(&resp.bytes)?;
    if let Some(err_code) = decoded.error_type {
        if err_code != 0 {
            return Err(format!(
                "Google Lens (Chromium Proto) returned LensOverlayServerError (code {err_code})."
            ));
        }
    }

    let elapsed = started.elapsed().as_millis().max(1) as u64;
    Ok(lens_response_to_ocr_structured(
        &decoded,
        image_width,
        image_height,
        language_code,
        elapsed,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_non_empty_lens_protobuf_request() {
        let fake_png = [0x89u8, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1, 2, 3, 4, 5];
        let encoded = encode_lens_overlay_request(&fake_png, 800, 600, "pt-BR", "BR");
        assert!(encoded.len() > fake_png.len());
    }

    #[test]
    fn decodes_minimal_lens_text_response() {
        // Build a synthetic LensOverlayServerResponse with 1 paragraph, 1 line, 1 word
        let mut resp = ProtoWriter::new();
        resp.write_message_field(2, |obj| {
            obj.write_message_field(2, |txt| {
                txt.write_message_field(1, |layout| {
                    layout.write_message_field(1, |para| {
                        para.write_int32_field(1, 1, false);
                        para.write_message_field(2, |line| {
                            line.write_message_field(1, |word| {
                                word.write_string_field(1, "Olá");
                                word.write_message_field(3, |geom| {
                                    geom.write_message_field(1, |b| {
                                        b.write_tag(1, WIRE_FIXED32);
                                        b.buf.extend_from_slice(&0.5f32.to_le_bytes());
                                        b.write_tag(2, WIRE_FIXED32);
                                        b.buf.extend_from_slice(&0.25f32.to_le_bytes());
                                        b.write_tag(3, WIRE_FIXED32);
                                        b.buf.extend_from_slice(&0.2f32.to_le_bytes());
                                        b.write_tag(4, WIRE_FIXED32);
                                        b.buf.extend_from_slice(&0.1f32.to_le_bytes());
                                        b.write_int32_field(6, 1, false);
                                    });
                                });
                            });
                        });
                    });
                });
                txt.write_string_field(2, "pt");
            });
        });

        let decoded = decode_lens_overlay_response(&resp.finish()).expect("decode response");
        assert_eq!(decoded.content_language, "pt");
        let ocr = lens_response_to_ocr_structured(&decoded, 1000, 1000, "por", 42);
        assert_eq!(ocr.text, "Olá");
        assert_eq!(ocr.lines.len(), 1);
        assert_eq!(ocr.engine_kind, "google-lens");
        assert_eq!(ocr.geometry_source, "real");
    }
}
