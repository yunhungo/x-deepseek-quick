// @created 2026-12-10
// @description 校验共享布局配置并按显示器工作区计算窗口几何
// @author yunhungo

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_PRESETS: usize = 24;
const MAX_MARGIN: f64 = 48.0;
const COMPACT_ANCHORS: [Anchor9; 6] = [
    Anchor9::BottomLeft,
    Anchor9::BottomRight,
    Anchor9::CenterLeft,
    Anchor9::CenterRight,
    Anchor9::TopRight,
    Anchor9::Center,
];

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Anchor9 {
    TopLeft,
    TopCenter,
    TopRight,
    CenterLeft,
    Center,
    CenterRight,
    BottomLeft,
    BottomCenter,
    BottomRight,
}

impl Anchor9 {
    fn offsets(self, width: f64, height: f64) -> (f64, f64) {
        use Anchor9::*;
        let x = match self {
            TopLeft | CenterLeft | BottomLeft => 0.0,
            TopCenter | Center | BottomCenter => js_round(width / 2.0),
            TopRight | CenterRight | BottomRight => width,
        };
        let y = match self {
            TopLeft | TopCenter | TopRight => 0.0,
            CenterLeft | Center | CenterRight => js_round(height / 2.0),
            BottomLeft | BottomCenter | BottomRight => height,
        };
        (x, y)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub(super) enum DimensionSpec {
    Ratio { value: f64 },
    Px { value: f64 },
    Keep,
}

impl DimensionSpec {
    fn normalized(self) -> Self {
        match self {
            Self::Ratio { value } => Self::Ratio {
                value: value.clamp(0.15, 1.0),
            },
            Self::Px { value } => Self::Px {
                value: js_round(value).clamp(240.0, 4000.0),
            },
            Self::Keep => Self::Keep,
        }
    }

    fn resolve(self, available: f64, current: f64, minimum: f64) -> f64 {
        let size = match self {
            Self::Ratio { value } => available * value,
            Self::Px { value } => value,
            Self::Keep => current,
        };
        js_round(size).clamp(minimum, available)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LayoutPreset {
    pub id: String,
    name: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    builtin: bool,
    pub visible: bool,
    width: DimensionSpec,
    height: DimensionSpec,
    pub anchor: Anchor9,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub keep_horizontal: bool,
    margin: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub quick_anchors: Vec<Anchor9>,
}

impl LayoutPreset {
    fn fill() -> Self {
        Self::builtin("fill", "填满", 1.0, 1.0, Anchor9::Center)
    }

    fn third(right: bool) -> Self {
        let (id, name, anchor) = if right {
            ("right-third", "右 1/3", Anchor9::TopRight)
        } else {
            ("left-third", "左 1/3", Anchor9::TopLeft)
        };
        let mut preset = Self::builtin(id, name, 1.0 / 3.0, 1.0, anchor);
        preset.visible = !right;
        preset
    }

    fn compact(anchor: Anchor9) -> Self {
        let mut preset = Self::builtin("compact-quarter", "小窗 1/4", 0.25, 1.0, anchor);
        preset.height = DimensionSpec::Px { value: 520.0 };
        preset.margin = 16.0;
        preset.quick_anchors = COMPACT_ANCHORS.to_vec();
        preset
    }

    pub(super) fn default_window() -> Self {
        let mut preset = Self::builtin("center", "居中", 1.0, 1.0, Anchor9::Center);
        preset.width = DimensionSpec::Px { value: 1120.0 };
        preset.height = DimensionSpec::Px { value: 780.0 };
        preset
    }

    fn builtin(id: &str, name: &str, width: f64, height: f64, anchor: Anchor9) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            builtin: true,
            visible: true,
            width: DimensionSpec::Ratio { value: width },
            height: DimensionSpec::Ratio { value: height },
            anchor,
            keep_horizontal: false,
            margin: 0.0,
            quick_anchors: Vec::new(),
        }
    }

    pub(super) fn normalize(mut self) -> Option<Self> {
        // String.trim() uses ECMAScript whitespace, including the byte-order mark.
        fn whitespace(c: char) -> bool {
            (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
        }
        let name = self.name.trim_matches(whitespace);
        if self.id.trim_matches(whitespace).is_empty()
            || name.is_empty()
            || name.chars().count() > 24
            || self.quick_anchors.len() > 9
        {
            return None;
        }
        self.name = name.into();
        self.builtin = matches!(
            self.id.as_str(),
            "center"
                | "fill"
                | "full-height"
                | "left-third"
                | "right-third"
                | "left-half"
                | "right-half"
                | "compact-quarter"
        );
        self.width = self.width.normalized();
        self.height = self.height.normalized();
        self.keep_horizontal &= self.width == DimensionSpec::Keep;
        self.margin = js_round(self.margin).clamp(0.0, MAX_MARGIN);
        if self.id == "compact-quarter" {
            self.quick_anchors = COMPACT_ANCHORS.to_vec();
        } else {
            let mut seen = Vec::new();
            self.quick_anchors.retain(|anchor| {
                if seen.contains(anchor) {
                    return false;
                }
                seen.push(*anchor);
                true
            });
        }
        Some(self)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct WindowLayoutConfig {
    version: u8,
    pub(super) presets: Vec<LayoutPreset>,
}

pub(super) fn default_layout_config() -> WindowLayoutConfig {
    use Anchor9::*;
    let preset = LayoutPreset::builtin;
    let mut full_height = preset("full-height", "高度填满", 1.0, 1.0, TopLeft);
    full_height.width = DimensionSpec::Keep;
    full_height.keep_horizontal = true;
    WindowLayoutConfig {
        version: 1,
        presets: vec![
            preset("center", "居中", 0.6, 0.8, Center),
            LayoutPreset::fill(),
            full_height,
            LayoutPreset::third(false),
            LayoutPreset::third(true),
            preset("left-half", "左半屏", 0.5, 1.0, TopLeft),
            preset("right-half", "右半屏", 0.5, 1.0, TopRight),
            LayoutPreset::compact(BottomRight),
        ],
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub(super) struct Pointer {
    pub x: f64,
    pub y: f64,
}

impl Pointer {
    pub(super) fn clamp(self, area: Rect) -> Self {
        Self {
            x: self.x.clamp(area.left, area.right()),
            y: self.y.clamp(area.top, area.bottom()),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum SnapZone {
    SnapTopLeftThird,
    SnapTopLeftHalf,
    SnapTopRightThird,
    SnapTopRightHalf,
    Fill,
    SnapBottomLeftCompact,
    SnapBottomRightCompact,
    LeftThird,
    RightThird,
}

impl SnapZone {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::SnapTopLeftThird => "左上 1/3",
            Self::SnapTopLeftHalf => "左上 1/2",
            Self::SnapTopRightThird => "右上 1/3",
            Self::SnapTopRightHalf => "右上 1/2",
            Self::Fill => "填满",
            Self::SnapBottomLeftCompact => "左下小窗",
            Self::SnapBottomRightCompact => "右下小窗",
            Self::LeftThird => "左 1/3",
            Self::RightThird => "右 1/3",
        }
    }

    pub(super) fn preset(self) -> LayoutPreset {
        use Anchor9::*;
        let (id, width, anchor) = match self {
            Self::SnapTopLeftThird => ("snap-top-left-third", 1.0 / 3.0, TopLeft),
            Self::SnapTopLeftHalf => ("snap-top-left-half", 0.5, TopLeft),
            Self::SnapTopRightThird => ("snap-top-right-third", 1.0 / 3.0, TopRight),
            Self::SnapTopRightHalf => ("snap-top-right-half", 0.5, TopRight),
            Self::Fill => return LayoutPreset::fill(),
            Self::SnapBottomLeftCompact => return LayoutPreset::compact(BottomLeft),
            Self::SnapBottomRightCompact => return LayoutPreset::compact(BottomRight),
            Self::LeftThird => return LayoutPreset::third(false),
            Self::RightThird => return LayoutPreset::third(true),
        };
        let mut preset = LayoutPreset::builtin(id, self.label(), width, 0.5, anchor);
        preset.builtin = false;
        preset
    }
}

fn hit_snap_zone(x: f64, y: f64, width: f64, height: f64, edge: f64) -> Option<SnapZone> {
    use SnapZone::*;
    let corner_y = 140.0_f64.min(height * 0.22);
    let tight_x = (width * 0.14).min(180.0);
    let third_x = width / 3.0;
    let bottom_x = (width * 0.22).min(240.0);
    let left = x <= edge;
    let right = x >= width - edge;
    let top = y <= edge;
    let bottom = y >= height - edge;
    let lower_corner = y >= height - corner_y;
    if (top && x <= tight_x) || (left && y <= corner_y) {
        Some(SnapTopLeftThird)
    } else if (top && x >= width - tight_x) || (right && y <= corner_y) {
        Some(SnapTopRightThird)
    } else if top && x <= third_x {
        Some(SnapTopLeftHalf)
    } else if top && x >= width - third_x {
        Some(SnapTopRightHalf)
    } else if top {
        Some(Fill)
    } else if (left && lower_corner) || (bottom && x <= bottom_x) {
        Some(SnapBottomLeftCompact)
    } else if (right && lower_corner) || (bottom && x >= width - bottom_x) {
        Some(SnapBottomRightCompact)
    } else if y > corner_y && !lower_corner && left {
        Some(LeftThird)
    } else if y > corner_y && !lower_corner && right {
        Some(RightThird)
    } else {
        None
    }
}

pub(super) fn detect_edge_snap_zone(
    area: Rect,
    pointer: Pointer,
    current_zone: Option<SnapZone>,
) -> Option<SnapZone> {
    if !area.is_valid() || !pointer.x.is_finite() || !pointer.y.is_finite() {
        return None;
    }
    let tolerance = 8.0;
    let rx = pointer.x - area.left;
    let ry = pointer.y - area.top;
    if rx < -tolerance
        || rx > area.width + tolerance
        || ry < -tolerance
        || ry > area.height + tolerance
    {
        return None;
    }
    let x = rx.clamp(0.0, area.width);
    let y = ry.clamp(0.0, area.height);
    let edge = if current_zone.is_some() { 38.0 } else { 24.0 };
    hit_snap_zone(x, y, area.width, area.height, edge)
}

fn config_entries(raw: &Value) -> Option<&[Value]> {
    if raw.get("version")?.as_f64()? != 1.0 {
        return None;
    }
    Some(raw.get("presets")?.as_array()?.as_slice())
}

fn parse_preset(raw: &Value) -> Option<LayoutPreset> {
    LayoutPreset::deserialize(raw).ok()?.normalize()
}

pub(super) fn normalize_layout_config(raw: &Value) -> WindowLayoutConfig {
    let defaults = default_layout_config();
    let Some(entries) = config_entries(raw) else {
        return defaults;
    };
    merge_presets(entries.iter().filter_map(parse_preset), defaults)
}

pub(super) fn validate_layout_config(raw: &Value) -> Result<WindowLayoutConfig, String> {
    let entries = config_entries(raw).ok_or("无效的窗口布局配置")?;
    if entries.len() > MAX_PRESETS {
        return Err("窗口布局数量超出上限".into());
    }
    let presets = entries
        .iter()
        .map(parse_preset)
        .collect::<Option<Vec<_>>>()
        .ok_or("无效的窗口布局")?;
    Ok(merge_presets(presets, default_layout_config()))
}

fn merge_presets(
    entries: impl IntoIterator<Item = LayoutPreset>,
    defaults: WindowLayoutConfig,
) -> WindowLayoutConfig {
    let mut presets = Vec::new();
    let mut seen = HashSet::new();
    let mut custom_count = 0;
    for preset in entries {
        if !preset.builtin && custom_count >= MAX_PRESETS - defaults.presets.len() {
            continue;
        }
        if seen.insert(preset.id.clone()) {
            custom_count += usize::from(!preset.builtin);
            presets.push(preset);
            if presets.len() == MAX_PRESETS {
                break;
            }
        }
    }
    presets.extend(
        defaults
            .presets
            .into_iter()
            .filter(|preset| !seen.contains(&preset.id)),
    );
    WindowLayoutConfig {
        version: 1,
        presets,
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub(super) struct Rect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub(super) fn right(self) -> f64 {
        self.left + self.width
    }

    pub(super) fn bottom(self) -> f64 {
        self.top + self.height
    }

    pub(super) fn is_valid(self) -> bool {
        self.left.is_finite()
            && self.top.is_finite()
            && self.right().is_finite()
            && self.bottom().is_finite()
            && self.width > 0.0
            && self.height > 0.0
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Constraints {
    pub min_width: f64,
    pub min_height: f64,
}

// Split off the fractional part so adding 0.5 cannot round the value twice.
pub(super) fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    floor + if value - floor >= 0.5 { 1.0 } else { 0.0 }
}

pub(super) fn resolve_layout_rect(
    preset: &LayoutPreset,
    area: Rect,
    current: Rect,
    constraints: Constraints,
) -> Rect {
    let area_left = area.left.ceil();
    let area_top = area.top.ceil();
    let area_width = (area.right().floor() - area_left).max(1.0);
    let area_height = (area.bottom().floor() - area_top).max(1.0);
    let min_width = constraints.min_width.ceil().clamp(1.0, area_width);
    let min_height = constraints.min_height.ceil().clamp(1.0, area_height);
    let margin_limit = ((area_width - min_width).min(area_height - min_height) / 2.0).floor();
    let margin = js_round(preset.margin).clamp(0.0, margin_limit);
    let usable_width = area_width - margin * 2.0;
    let usable_height = area_height - margin * 2.0;
    let width = preset.width.resolve(usable_width, current.width, min_width);
    let height = preset
        .height
        .resolve(usable_height, current.height, min_height);
    let (x, y) = preset
        .anchor
        .offsets(usable_width - width, usable_height - height);
    let left = if preset.keep_horizontal {
        js_round(current.left)
    } else {
        area_left + margin + x
    };
    Rect {
        left: left.clamp(area_left + margin, area_left + area_width - margin - width),
        top: area_top + margin + y,
        width,
        height,
    }
}

pub(super) fn rects_match(a: Rect, b: Rect, tolerance: f64) -> bool {
    [
        a.left - b.left,
        a.top - b.top,
        a.width - b.width,
        a.height - b.height,
    ]
    .iter()
    .all(|delta| delta.abs() <= tolerance)
}

pub(super) fn nearest_anchor(area: Rect, rect: Rect) -> (Anchor9, u8) {
    use Anchor9::*;
    let anchors = [
        Center,
        TopCenter,
        CenterLeft,
        CenterRight,
        BottomCenter,
        TopLeft,
        TopRight,
        BottomLeft,
        BottomRight,
    ];
    let mut best = (Center, 0, f64::INFINITY);
    for anchor in anchors {
        for margin in 0..=MAX_MARGIN as u8 {
            let inset = f64::from(margin);
            let (x, y) = anchor.offsets(
                area.width - rect.width - 2.0 * inset,
                area.height - rect.height - 2.0 * inset,
            );
            let distance =
                (area.left + inset + x - rect.left).hypot(area.top + inset + y - rect.top);
            if distance < best.2 {
                best = (anchor, margin, distance);
            }
        }
    }
    (best.0, best.1)
}
