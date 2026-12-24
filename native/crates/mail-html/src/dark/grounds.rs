//! What lies behind the words of a dark mail besides a plain colour.
//!
//! Layer 2 (see [`super`]) follows the WebView reader and knows `background-color` only: it
//! makes words light for dark paper and never looks at a picture or a gradient. On a light one
//! those words are lost. [`darken_grounds`] runs after it, and again whenever pictures came in:
//!
//! - the light colours of a gradient are darkened, as a light `background-color` is;
//! - a light picture in a single colour, the paper under a section, gives way to that colour,
//!   darkened;
//! - any other picture that is too light where the words are is dimmed, as far as they need it;
//! - boxes and words in a colour that layer 2 cannot read, such as `oklch()`, a
//!   `-webkit-text-fill-color` or a gradient, are treated as it treats the others.
//!
//! Where the words can be read, or where there are none, everything stays as it was.

use std::collections::{HashMap, HashSet};
use std::ops::Deref;
use std::sync::OnceLock;

use blitz_dom::node::{ImageData, RasterImageData, Status};
use blitz_dom::{BaseDocument, BoundingRect, Node, NodeId};
use regex::Regex;
use style::color::{AbsoluteColor, ColorSpace};
use style::computed_values::visibility::T as Visibility;
use style::properties::{style_structs::Background, ComputedValues};
use style::servo_arc::Arc as ServoArc;
use style::values::computed::{Color, Gradient, Image, Length, LengthPercentage};
use style::values::generics::background::BackgroundSize;
use style::values::generics::image::{GenericGradient, GenericGradientItem};
use style::values::generics::length::GenericLengthPercentageOrAuto as Lpa;
use style::values::specified::background::BackgroundRepeatKeyword;

use super::{
    clamp01, clamp255, composite_over, contrast_ratio, darken_light_background, element_children, format_css_color,
    lift_foreground_for_background, Layer2, Rgba, DEFAULT_DARK_CANVAS,
};

/// The contrast words need to be read (WCAG AA).
const READABLE: f64 = 4.5;

/// What an element stands on.
#[derive(Clone, Copy)]
struct Ground {
    color: Rgba,
    /// Whether layer 2 could read it, and so has seen to the words on it.
    is_known: bool,
    /// Whether words in it would inherit an ink that was made for others.
    passes_new_ink: bool,
}

/// The properties to set on an element.
type Edit = (NodeId, Vec<(&'static str, String)>);

/// Darkens what is too light behind the words of a document that layer 2 went over and that is
/// laid out. Returns whether anything changed; the caller then lays it out again.
pub(crate) fn darken_grounds(doc: &mut BaseDocument) -> bool {
    let Some(body) = doc.find_body_node().map(|n| n.id) else { return false };
    let mut edits = Vec::new();
    // Every element with what it stands on, each after the one it is in.
    let mut open = vec![(body, Ground { color: DEFAULT_DARK_CANVAS, is_known: true, passes_new_ink: false })];
    while let Some((id, behind)) = open.pop() {
        if let Some(ground) = settle(doc, id, behind, &mut edits) {
            open.extend(element_children(doc, id).into_iter().map(|child| (child, ground)));
        }
    }
    let changed = !edits.is_empty();
    let mut layer = Layer2 { doc, styles: HashMap::new(), pending: HashSet::new(), always: false, has: false };
    for (id, properties) in edits {
        let properties: Vec<(&str, &str)> = properties.iter().map(|(name, value)| (*name, value.as_str())).collect();
        layer.set_style(id, &properties, true);
    }
    changed
}

/// Notes what an element needs for the words on it, and returns what those in it stand on.
/// `None` for one that is not shown.
fn settle(doc: &BaseDocument, id: NodeId, behind: Ground, edits: &mut Vec<Edit>) -> Option<Ground> {
    let node = doc.get_node(id)?;
    let styles = shown_styles(node)?;
    let mut properties = Vec::new();

    let background = background_color(&styles);
    let own = box_color(&styles);
    if !own.same_rgb(&srgb(&background)) {
        properties.push(("background-color", format_css_color(&own)));
    }
    let is_known = is_read(&background) && (behind.is_known || own.a > 0.9);
    let mut color = composite_over(&own, &behind.color);

    if let Some((place, layers)) = layers_behind_words(doc, node, &styles) {
        let words = words_on(doc, id);
        let ground = |place: &BoundingRect, is_dark: bool, veil: &Rgba| {
            // The first layer is on top.
            let seen = layers.iter().rev().fold(color, |below, layer| composite_over(&layer.seen_in(place, is_dark), &below));
            composite_over(veil, &seen)
        };
        let are_read = |is_dark: bool, veil: &Rgba| words.iter().all(|words| words.can_be_read_on(&ground(&words.place, is_dark, veil)));
        if are_read(false, &veil(0)) {
            color = ground(&place, false, &veil(0));
        } else {
            // As much of the dark paper on top as the words need.
            let veil = (0..=20).map(veil).find(|veil| are_read(true, veil)).unwrap_or(veil(20));
            let mut images = listed(&doc.resolved_style_value(id, "background-image"));
            for layer in &layers {
                if let Look::Colour { css, .. } = &layer.look {
                    images[layer.at].clone_from(css);
                }
            }
            if veil.a > 0.0 {
                properties.extend(room_for_another_layer(doc, id, images.len()));
                images.insert(0, filled_with(&veil));
            }
            properties.push(("background-image", images.join(", ")));
            color = ground(&place, true, &veil);
        }
    } else if let Some(gradient) = lifted_gradient(doc, node, &styles, &behind.color) {
        properties.push(("background-image", gradient));
    }

    let mut passes_new_ink = behind.passes_new_ink;
    if has_words(node, &styles) {
        let ink = ink(&styles);
        let text = styles.get_inherited_text();
        let was_seen_to = is_known && is_read(&text.color) && text._webkit_text_fill_color.is_currentcolor();
        let is_lost = !was_seen_to && ink.a > 0.15 && !can_read(&ink, &color);
        let new = if is_lost { lift_foreground_for_background(&ink, &color, None) } else { ink };
        if new != ink || passes_new_ink {
            properties.push(("-webkit-text-fill-color", format_css_color(&new)));
            properties.push(("color", format_css_color(&new)));
        }
        passes_new_ink = new != ink;
    }
    if !properties.is_empty() {
        edits.push((id, properties));
    }
    Some(Ground { color, is_known, passes_new_ink })
}

/// The styles of an element that can be seen.
fn shown_styles(node: &Node) -> Option<impl Deref<Target = ServoArc<ComputedValues>> + '_> {
    node.primary_styles().filter(|styles| !styles.get_box().display.is_none() && styles.get_effects().opacity > 0.0)
}

// ----- words -----------------------------------------------------------------------------------

/// Words of one element.
struct Words {
    ink: Rgba,
    place: BoundingRect,
    /// The translucent boxes under them, on the element they stand on; the lowest first.
    boxes: Vec<Rgba>,
}

impl Words {
    fn can_be_read_on(&self, ground: &Rgba) -> bool {
        can_read(&self.ink, &self.boxes.iter().fold(*ground, |below, color| composite_over(color, &below)))
    }
}

/// The words that stand on an element, its own and those in it with no picture, gradient or solid
/// box of their own behind them. Left out are words that could not even be read on dark paper.
fn words_on(doc: &BaseDocument, id: NodeId) -> Vec<Words> {
    let mut found = Vec::new();
    let mut open = vec![(id, Vec::new())];
    while let Some((at, mut boxes)) = open.pop() {
        let Some(node) = doc.get_node(at) else { continue };
        let Some(styles) = shown_styles(node) else { continue };
        if at != id {
            let own = box_color(&styles);
            if own.a > 0.9 || layers_behind_words(doc, node, &styles).is_some() {
                continue;
            }
            if own.a > 0.0 {
                boxes.push(own);
            }
        }
        open.extend(element_children(doc, at).into_iter().map(|child| (child, boxes.clone())));
        if has_words(node, &styles) {
            let words = doc.get_client_bounding_rect(at).map(|place| Words { ink: ink(&styles), place, boxes });
            found.extend(words.filter(|words| words.can_be_read_on(&DEFAULT_DARK_CANVAS)));
        }
    }
    found
}

/// Whether an element has words of its own that can be seen, or stands for a picture that is not
/// there with the words it has for it.
fn has_words(node: &Node, styles: &ComputedValues) -> bool {
    let is_text = |child: &NodeId| node.with(*child).text_data().is_some_and(|text| !text.content.trim().is_empty());
    let is_alt = || node.element_data().and_then(|element| element.broken_image.as_ref()).is_some_and(|image| image.alt.is_some());
    matches!(styles.get_inherited_box().visibility, Visibility::Visible)
        && styles.get_font().font_size.computed_size().px() > 0.0
        && (node.children.iter().any(is_text) || is_alt())
}

fn ink(styles: &ComputedValues) -> Rgba {
    let text = styles.get_inherited_text();
    srgb(&text._webkit_text_fill_color.resolve_to_absolute(&text.color))
}

fn can_read(ink: &Rgba, ground: &Rgba) -> bool {
    contrast_ratio(&composite_over(ink, ground), ground) >= READABLE
}

// ----- colours ---------------------------------------------------------------------------------

fn background_color(styles: &ComputedValues) -> AbsoluteColor {
    styles.get_background().background_color.resolve_to_absolute(&styles.get_inherited_text().color)
}

/// The background colour of an element, darkened where layer 2 could not read it.
fn box_color(styles: &ComputedValues) -> Rgba {
    let color = background_color(styles);
    if is_read(&color) { srgb(&color) } else { darken_light_background(&srgb(&color)) }
}

/// Whether layer 2 could read a colour, and so has dealt with it.
fn is_read(color: &AbsoluteColor) -> bool {
    color.color_space == ColorSpace::Srgb
}

fn srgb(color: &AbsoluteColor) -> Rgba {
    let [r, g, b, a] = color.to_color_space(ColorSpace::Srgb).raw_components().map(f64::from);
    Rgba { r: clamp255(r * 255.0), g: clamp255(g * 255.0), b: clamp255(b * 255.0), a: clamp01(a) }
}

/// Many colours as one, as if they were seen from afar.
fn blended(colors: &[Rgba]) -> Rgba {
    let a: f64 = colors.iter().map(|c| c.a).sum();
    let mean = |part: fn(&Rgba) -> f64| if a > 0.0 { colors.iter().map(|c| part(c) * c.a).sum::<f64>() / a } else { 0.0 };
    Rgba { r: mean(|c| c.r), g: mean(|c| c.g), b: mean(|c| c.b), a: a / colors.len().max(1) as f64 }
}

/// The dark paper, seen through: nothing of it at 0, all of it at 20.
fn veil(strength: u8) -> Rgba {
    Rgba { a: f64::from(strength) / 20.0, ..DEFAULT_DARK_CANVAS }
}

fn filled_with(color: &Rgba) -> String {
    let color = format_css_color(color);
    format!("linear-gradient({color}, {color})")
}

// ----- pictures and gradients ------------------------------------------------------------------

/// A picture or gradient behind the words of its element.
struct Layer<'a> {
    /// Its place in the element's `background-image`.
    at: usize,
    look: Look<'a>,
}

enum Look<'a> {
    /// A gradient, or a picture in a single colour: its colour from afar, that colour once it is
    /// darkened, and the `background-image` for it.
    Colour { shade: Rgba, darkened: Rgba, css: String },
    /// A picture that is more than a colour.
    Picture(Picture<'a>),
}

impl Layer<'_> {
    /// Its colour from afar in one part of the page.
    fn seen_in(&self, place: &BoundingRect, is_dark: bool) -> Rgba {
        match &self.look {
            Look::Colour { darkened, .. } if is_dark => *darkened,
            Look::Colour { shade, .. } => *shade,
            Look::Picture(picture) => blended(&picture.pixels_in(place).map(|pixel| pixel.unwrap_or(veil(0))).collect::<Vec<_>>()),
        }
    }
}

/// The pictures and gradients behind the words of an element, and its place on the page. `None`
/// where there are none.
fn layers_behind_words<'a>(
    doc: &BaseDocument,
    node: &'a Node,
    styles: &ComputedValues,
) -> Option<(BoundingRect, Vec<Layer<'a>>)> {
    let background = styles.get_background();
    let images = &background.background_image.0;
    if !has_images(styles) || shows_in_words(doc, node.id) {
        return None;
    }
    let place = doc.get_client_bounding_rect(node.id).filter(|place| place.width >= 1.0 && place.height >= 1.0)?;
    let written = listed(&doc.resolved_style_value(node.id, "background-image"));
    let look = |at: usize, image: &Image| match image {
        Image::Gradient(gradient) => {
            let stops = stops(gradient, styles);
            let darkened: Vec<Rgba> = stops.iter().map(darken_light_background).collect();
            let css = with_stops(written.get(at)?, &darkened)?;
            Some(Look::Colour { shade: blended(&stops), darkened: blended(&darkened), css })
        }
        Image::Url(_) => {
            let loaded = node.element_data()?.background_images.get(at)?.as_ref()?;
            match &loaded.image {
                ImageData::Raster(image) if loaded.status == Status::Ok => {
                    look_at(Picture::placed(image, &place, background, at), &place)
                }
                _ => None,
            }
        }
        _ => None,
    };
    let layer = |(at, image)| Some(Layer { at, look: look(at, image)? });
    let layers: Vec<Layer> = images.iter().enumerate().filter_map(layer).collect();
    (!layers.is_empty()).then_some((place, layers))
}

fn has_images(styles: &ComputedValues) -> bool {
    styles.get_background().background_image.0.iter().any(|image| !matches!(image, Image::None))
}

/// Whether the background of an element is seen through its words only, and so is their ink.
fn shows_in_words(doc: &BaseDocument, id: NodeId) -> bool {
    doc.resolved_style_value(id, "background-clip").contains("text")
}

/// The `background-image` for words that are written in a gradient which cannot be read on their
/// ground. `None` for all others.
fn lifted_gradient(doc: &BaseDocument, node: &Node, styles: &ComputedValues, ground: &Rgba) -> Option<String> {
    if !has_images(styles) || !shows_in_words(doc, node.id) {
        return None;
    }
    let mut images = listed(&doc.resolved_style_value(node.id, "background-image"));
    let mut is_lifted = false;
    for (image, written) in styles.get_background().background_image.0.iter().zip(&mut images) {
        let Image::Gradient(gradient) = image else { continue };
        let stops = stops(gradient, styles);
        if !stops.iter().all(|stop| can_read(stop, ground)) {
            let lifted: Vec<Rgba> = stops.iter().map(|stop| lift_foreground_for_background(stop, ground, None)).collect();
            *written = with_stops(written, &lifted)?;
            is_lifted = true;
        }
    }
    is_lifted.then(|| images.join(", "))
}

/// What a picture is for the words in its box. `None` for one that is beside them.
fn look_at<'a>(picture: Picture<'a>, place: &BoundingRect) -> Option<Look<'a>> {
    let points: Vec<Option<Rgba>> = picture.pixels_in(place).collect();
    let pixels: Vec<Rgba> = points.iter().copied().flatten().collect();
    if pixels.len() * 2 <= points.len() {
        return None;
    }
    let shade = blended(&pixels);
    let has_many = |test: &dyn Fn(&&Rgba) -> bool| pixels.iter().filter(test).count() * 100 > pixels.len() * 3;
    let has_holes = has_many(&|p| (p.a - shade.a).abs() > 0.2);
    let has_colors = has_many(&|p| {
        [p.r - shade.r, p.g - shade.g, p.b - shade.b].iter().any(|part| part.abs() * p.a > 30.0)
    });
    if has_holes || has_colors {
        return Some(Look::Picture(picture));
    }
    let darkened = darken_light_background(&shade);
    Some(Look::Colour { shade, darkened, css: filled_with(&darkened) })
}

/// A picture as it lies on the page.
struct Picture<'a> {
    image: &'a RasterImageData,
    /// Where it lies, or one of its copies.
    tile: BoundingRect,
    /// Whether there are copies beside it, and whether there are above and below.
    repeats: [bool; 2],
}

impl<'a> Picture<'a> {
    /// The picture of a background's layer in a box.
    fn placed(image: &'a RasterImageData, place: &BoundingRect, background: &Background, at: usize) -> Self {
        fn layer<T>(list: &[T], at: usize) -> &T {
            &list[at % list.len()]
        }
        let length = |length: &LengthPercentage, whole: f64| f64::from(length.resolve(Length::new(whole as f32)).px());
        let [width, height] = [image.width, image.height].map(f64::from);
        let scaled = |scale: f64| (width * scale, height * scale);
        let (across, down) = (place.width / width, place.height / height);
        let (width, height) = match layer(&background.background_size.0, at) {
            BackgroundSize::Cover => scaled(across.max(down)),
            BackgroundSize::Contain => scaled(across.min(down)),
            BackgroundSize::ExplicitSize { width: across, height: down } => match (across, down) {
                (Lpa::Auto, Lpa::Auto) => (width, height),
                (Lpa::LengthPercentage(across), Lpa::Auto) => scaled(length(&across.0, place.width) / width),
                (Lpa::Auto, Lpa::LengthPercentage(down)) => scaled(length(&down.0, place.height) / height),
                (Lpa::LengthPercentage(across), Lpa::LengthPercentage(down)) => {
                    (length(&across.0, place.width), length(&down.0, place.height))
                }
            },
        };
        let tile = BoundingRect {
            x: place.x + length(layer(&background.background_position_x.0, at), place.width - width),
            y: place.y + length(layer(&background.background_position_y.0, at), place.height - height),
            width,
            height,
        };
        let repeat = layer(&background.background_repeat.0, at);
        Self { image, tile, repeats: [repeat.0, repeat.1].map(|along| along != BackgroundRepeatKeyword::NoRepeat) }
    }

    /// What is seen of it at points spread evenly over a part of the page; `None` beside it.
    fn pixels_in(&self, place: &BoundingRect) -> impl Iterator<Item = Option<Rgba>> + '_ {
        const SIDE: usize = 24;
        // The row or column of pixels at a point so far into the picture.
        let pixel_at = |distance: f64, length: f64, repeats: bool, count: u32| {
            let share = if repeats { (distance / length).rem_euclid(1.0) } else { distance / length };
            (0.0..1.0).contains(&share).then_some((share * f64::from(count)) as usize)
        };
        let BoundingRect { x, y, width, height } = *place;
        (0..SIDE * SIDE).map(move |n| {
            let [across, down] = [n % SIDE, n / SIDE].map(|n| (n as f64 + 0.5) / SIDE as f64);
            let column = pixel_at(x + width * across - self.tile.x, self.tile.width, self.repeats[0], self.image.width)?;
            let row = pixel_at(y + height * down - self.tile.y, self.tile.height, self.repeats[1], self.image.height)?;
            let pixel = self.image.data.data().get((row * self.image.width as usize + column) * 4..)?;
            let [r, g, b, a] = pixel.first_chunk::<4>()?.map(f64::from);
            Some(Rgba { r, g, b, a: a / 255.0 })
        })
    }
}

/// The colours of a gradient, in the order they are written in.
fn stops(gradient: &Gradient, styles: &ComputedValues) -> Vec<Rgba> {
    fn colors<T>(items: &[GenericGradientItem<Color, T>], text: &AbsoluteColor) -> Vec<Rgba> {
        let color = |item: &GenericGradientItem<Color, T>| match item {
            GenericGradientItem::SimpleColorStop(color) | GenericGradientItem::ComplexColorStop { color, .. } => {
                Some(srgb(&color.resolve_to_absolute(text)))
            }
            GenericGradientItem::InterpolationHint(_) => None,
        };
        items.iter().filter_map(color).collect()
    }
    let text = &styles.get_inherited_text().color;
    match gradient {
        GenericGradient::Linear { items, .. } | GenericGradient::Radial { items, .. } => colors(items, text),
        GenericGradient::Conic { items, .. } => colors(items, text),
    }
}

/// A gradient in other colours. `None` when its own cannot be found in it.
fn with_stops(gradient: &str, stops: &[Rgba]) -> Option<String> {
    static COLOR: OnceLock<Regex> = OnceLock::new();
    let color = COLOR.get_or_init(|| Regex::new(r"\b(?:rgba?|lab|lch|oklab|oklch|color)\([^()]*\)").unwrap());
    let mut new = stops.iter().map(format_css_color);
    let changed = color.replace_all(gradient, |_: &regex::Captures<'_>| new.next().unwrap_or_default());
    (color.find_iter(gradient).count() == stops.len()).then(|| changed.into_owned())
}

/// The other lists of a background with `count` layers, once one that fills the box is put on top.
fn room_for_another_layer(doc: &BaseDocument, id: NodeId, count: usize) -> Vec<(&'static str, String)> {
    let others = [("background-size", "auto"), ("background-repeat", "repeat"), ("background-position", "0% 0%")];
    others
        .into_iter()
        .map(|(property, first)| {
            let values = listed(&doc.resolved_style_value(id, property));
            let layers = (0..count).map(|n| values[n % values.len()].as_str());
            (property, std::iter::once(first).chain(layers).collect::<Vec<_>>().join(", "))
        })
        .collect()
}

/// A list in a style value, taken apart at the commas that are not inside of anything.
fn listed(value: &str) -> Vec<String> {
    let mut parts = vec![String::new()];
    let (mut depth, mut is_quoted, mut is_escaped) = (0, false, false);
    for c in value.chars() {
        match c {
            _ if is_escaped => is_escaped = false,
            '\\' => is_escaped = true,
            '"' => is_quoted = !is_quoted,
            '(' if !is_quoted => depth += 1,
            ')' if !is_quoted => depth -= 1,
            ',' if !is_quoted && depth == 0 => {
                parts.push(String::new());
                continue;
            }
            _ => {}
        }
        if let Some(part) = parts.last_mut() {
            part.push(c);
        }
    }
    parts.into_iter().map(|part| part.trim().to_owned()).collect()
}
