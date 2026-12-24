//! In the dark reader words can be read whatever lies behind them. The WebView reader looked at
//! background colours only, so the words it made light for dark paper were lost on a light
//! picture or gradient. Each test holds the words against what was painted under them.

use std::io::Cursor;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyrender::{recording::RenderCommand, Paint};
use image::{ImageFormat, Rgba, RgbaImage};
use kurbo::{Affine, Point, Rect, Shape};
use waftmail_mail_html::peniko::color::Srgb;
use waftmail_mail_html::{
    mail_frame_document, sanitize_email_html, Appearance, FrameTheme, MailDocument, MailDocumentOptions, RemoteFetcher, RemoteRequest,
    ResourcePolicy, SanitizeOptions,
};

type Colour = [f64; 4];

const PAPER: Colour = [23.0 / 255.0, 24.0 / 255.0, 28.0 / 255.0, 1.0];

/// The pictures of `https://news.example.com`.
fn picture(name: &str) -> Vec<u8> {
    let is_tree = |x: u32, y: u32| (x / 3 + y / 2).is_multiple_of(5);
    let paint: &dyn Fn(u32, u32) -> [u8; 4] = match name {
        "white.png" => &|_, _| [255, 255, 255, 255],
        "cream.png" => &|_, _| [250, 243, 226, 255],
        "snow.png" => &|x, y| if is_tree(x, y) { [120, 140, 150, 255] } else { [240, 244, 248, 255] },
        "night.png" => &|x, y| if (x * 7 + y * 13) % 41 == 0 { [230, 230, 200, 255] } else { [14, 20, 48, 255] },
        // A dark wood on the left, a snowy field on the right.
        "edge.png" => &|x, _| if x < 30 { [16, 28, 24, 255] } else { [240, 244, 248, 255] },
        // An ornament, mostly holes.
        "twigs.png" => &|x, y| if (x + y) % 6 == 0 { [190, 160, 90, 255] } else { [0, 0, 0, 0] },
        _ => panic!("no picture {name}"),
    };
    let mut bytes = Cursor::new(Vec::new());
    RgbaImage::from_fn(60, 40, |x, y| Rgba(paint(x, y))).write_to(&mut bytes, ImageFormat::Png).unwrap();
    bytes.into_inner()
}

/// How a mail is shown in the dark reader, with its pictures.
struct Shown {
    /// The colour of each run of letters, and what was painted under it.
    words: Vec<(Colour, Colour)>,
    /// How many pictures were painted.
    pictures: usize,
    /// The gradients that were painted, each as one colour.
    gradients: Vec<Colour>,
    /// The computed colours of its elements.
    colours: Vec<(String, [String; 6])>,
}

impl Shown {
    #[track_caller]
    fn assert_readable(&self) {
        assert!(!self.words.is_empty());
        for (ink, ground) in &self.words {
            let contrast = contrast(over(*ink, *ground), *ground);
            assert!(contrast >= 4.4, "{contrast:.1} : 1, {ink:?} on {ground:?}");
        }
    }
}

/// The mail in the reader.
fn shown(html: &str) -> Shown {
    laid_out(html, |doc, declares_dark_scheme| doc.darken(declares_dark_scheme))
}

/// The mail as the WebView reader showed it, whatever lies behind its words.
fn shown_before(html: &str) -> Shown {
    laid_out(html, |doc, declares_dark_scheme| doc.apply_dark_luminance_inversion(declares_dark_scheme))
}

fn laid_out(html: &str, darken: fn(&mut MailDocument, bool)) -> Shown {
    let clean = sanitize_email_html(html, &SanitizeOptions { allow_remote_images: true, block_trackers: true, attachments: &[] });
    let fetcher: RemoteFetcher = Arc::new(|request: RemoteRequest| {
        let name = request.url.path().trim_start_matches('/').to_owned();
        std::thread::spawn(move || request.finish(Ok(picture(&name).into())));
    });
    let mut doc = MailDocument::new(
        &mail_frame_document(&clean, FrameTheme::DarkDimmed, 1.0, true),
        MailDocumentOptions {
            appearance: Appearance::Dark,
            policy: ResourcePolicy { allow_remote: true, ..Default::default() },
            fetcher: Some(fetcher),
            on_resource: Arc::new(|| {}),
        },
    );
    darken(&mut doc, clean.declares_dark_scheme);
    let started = Instant::now();
    doc.layout(600.0);
    while doc.remote_image_answers() < doc.remote_image_requests() {
        assert!(started.elapsed() < Duration::from_secs(10), "the pictures never all came");
        std::thread::sleep(Duration::from_millis(2));
        // The pictures come in one after the other, each with a layout of its own.
        doc.poll_resources();
        doc.layout(600.0);
    }
    doc.poll_resources();
    doc.layout(600.0);

    let scene = doc.scene();
    let (mut painted, mut words) = (Vec::new(), Vec::new());
    for command in &scene.commands {
        match command {
            RenderCommand::Fill(fill) => painted.push((fill.transform.transform_rect_bbox(fill.shape.bounding_box()), fill.transform, &fill.brush)),
            RenderCommand::GlyphRun(run) => {
                let [first, last] = [run.glyphs.first(), run.glyphs.last()].map(|glyph| glyph.unwrap());
                let size = f64::from(run.font_size);
                let letters = Rect::new(first.x.into(), f64::from(first.y) - size * 0.6, f64::from(last.x) + size * 0.4, first.y.into());
                let letters = run.transform.transform_rect_bbox(letters);
                let under = painted.iter().filter(|(place, ..)| place.contains(letters.center()));
                let ground = under.fold(PAPER, |ground, (_, placed, brush)| over(colour(brush, *placed, letters), ground));
                words.push((colour(&run.brush, run.transform, letters), ground));
            }
            _ => {}
        }
    }
    let pictures = painted.iter().filter(|(.., brush)| matches!(brush, Paint::Image(_))).count();
    let gradients = painted.iter().filter(|(.., brush)| matches!(brush, Paint::Gradient(_)));
    let gradients = gradients.map(|(place, placed, brush)| colour(brush, *placed, *place)).collect();
    Shown { words, pictures, gradients, colours: doc.element_colors() }
}

/// The colour of a brush in one place: of a picture the mean there, of a gradient that of its stops.
fn colour(brush: &Paint, placed: Affine, place: Rect) -> Colour {
    let mean = |parts: Vec<Colour>| [0, 1, 2, 3].map(|n| parts.iter().map(|part| part[n]).sum::<f64>() / parts.len() as f64);
    match brush {
        Paint::Solid(color) => color.components.map(f64::from),
        Paint::Gradient(gradient) => mean(gradient.stops.iter().map(|stop| stop.color.to_alpha_color::<Srgb>().components.map(f64::from)).collect()),
        Paint::Image(brush) => {
            let (width, height) = (brush.image.width, brush.image.height);
            let pixel = |n: u32| {
                let at = Point::new(place.x0 + place.width() * f64::from(n % 20) / 19.0, place.y0 + place.height() * f64::from(n / 20) / 19.0);
                let at = placed.inverse() * at;
                let [x, y] = [(at.x, width), (at.y, height)].map(|(at, count)| at.rem_euclid(f64::from(count)) as usize);
                [0, 1, 2, 3].map(|part| f64::from(brush.image.data.data()[(y * width as usize + x) * 4 + part]) / 255.0)
            };
            mean((0..400).map(pixel).collect())
        }
        _ => panic!("another brush"),
    }
}

fn over(top: Colour, below: Colour) -> Colour {
    let mixed = |n: usize| top[n] * top[3] + below[n] * (1.0 - top[3]);
    [mixed(0), mixed(1), mixed(2), 1.0]
}

fn contrast(one: Colour, other: Colour) -> f64 {
    let light = |c: Colour| {
        let part = |v: f64| if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
        0.2126 * part(c[0]) + 0.7152 * part(c[1]) + 0.0722 * part(c[2]) + 0.05
    };
    light(one).max(light(other)) / light(one).min(light(other))
}

/// What is right already stays: the same words, pictures and colours as without looking at grounds.
#[track_caller]
fn assert_untouched(html: &str) {
    let (before, after) = (shown_before(html), shown(html));
    assert_eq!(before.colours, after.colours);
    assert_eq!(before.words, after.words);
    assert_eq!((before.pictures, &before.gradients), (after.pictures, &after.gradients));
}

#[test]
fn a_white_picture_under_a_section_turns_dark() {
    let html = r#"<div style="background:#ffffff url(https://news.example.com/white.png) center top / auto repeat;padding:20px">
        <p style="color:#00000f">The winter fair opens on Friday.</p><p>From noon to eight.</p></div>"#;
    // The reason for all this: light words on a white picture.
    let before = shown_before(html);
    assert!(before.words.iter().all(|(ink, ground)| contrast(*ink, *ground) < 3.5), "{:?}", before.words);

    let after = shown(html);
    after.assert_readable();
    assert_eq!(after.pictures, 0, "its paper gave way to a colour");
}

#[test]
fn so_does_one_that_is_an_attribute_and_keeps_its_hue() {
    let after = shown(r#"<table width="100%"><tr><td background="https://news.example.com/cream.png">Two small gifts</td></tr></table>"#);
    after.assert_readable();
    let [r, _, b, _] = after.words[0].1;
    assert!(r > b && r < 0.25, "a dark cream: {:?}", after.words[0].1);
}

#[test]
fn a_light_photo_is_dimmed_behind_its_words() {
    let photo = "background-image:url(https://news.example.com/snow.png)";
    let after = shown(&format!(
        r#"<div style="{photo};background-size:cover;padding:30px"><h1 style="color:#223344">Snow until Sunday</h1><a href="https://news.example.com">Read on</a></div>"#
    ));
    after.assert_readable();
    assert_eq!(after.pictures, 1, "the photo is still there");
    // Every picture that comes in later has the mail laid out again: this one is dimmed no further.
    let again = shown(&format!(
        r#"<div style="{photo};background-size:cover;padding:30px"><h1 style="color:#223344">Snow until Sunday</h1><a href="https://news.example.com">Read on</a></div>
           <div style="background:url(https://news.example.com/night.png)">Stars</div>"#
    ));
    assert_eq!(after.words, again.words[..after.words.len()]);
}

#[test]
fn only_the_part_of_a_photo_under_the_words_counts() {
    let banner = |left: &str, right: &str| {
        format!(
            r#"<table width="100%" style="background:url(https://news.example.com/edge.png) center / 100% 100%;color:#ffffff"><tr>
               <td width="50%" height="200" valign="bottom">{left}</td><td width="50%">{right}</td></tr></table>"#
        )
    };
    assert_untouched(&banner("Into the woods", ""));
    shown(&banner("", "Over the field")).assert_readable();
}

#[test]
fn pictures_side_by_side_keep_their_places() {
    let side_by_side = "url(https://news.example.com/night.png) left / 50% 100% no-repeat, url(https://news.example.com/cream.png) right / 40% 100% no-repeat, url(https://news.example.com/snow.png)";
    let after = shown(&format!(r#"<table width="100%" style="background:{side_by_side}"><tr><td width="50%">Evening</td><td>Morning</td></tr></table>"#));
    after.assert_readable();
    let [evening, morning] = [after.words[0].1, after.words[1].1];
    assert!(evening[0] < morning[0] / 2.0, "{evening:?} beside {morning:?}");
}

#[test]
fn light_gradients_turn_dark_and_strong_ones_stay() {
    shown(r#"<div style="background:linear-gradient(180deg,#ffffff,#e8eef7);color:#333">Your statement is ready.</div>"#).assert_readable();
    shown(
        r#"<p>Hello!</p><style>.new { background: radial-gradient(circle at 20% 30%, oklch(0.99 0.01 90) 10%, lab(92 2 8)) }</style>
           <div class="new">New colours</div>"#,
    )
    .assert_readable();
    shown(r#"<div style="background:linear-gradient(rgba(255,255,255,.8),rgba(255,255,255,.8)),url(https://news.example.com/snow.png)">Milk glass</div>"#)
        .assert_readable();
    assert_untouched(r#"<div style="background:linear-gradient(90deg,#0b3d91,#5b2a86);color:#ffffff">Open your account</div>"#);
}

#[test]
fn what_is_written_for_a_blocked_picture_can_be_read() {
    let after = shown(r#"<div style="background:linear-gradient(#ffffff,#e8eef7)"><img src="cid:logo" alt="The winter fair"></div>"#);
    after.assert_readable();
}

#[test]
fn colours_written_in_new_ways_are_read() {
    let after = shown(r#"<div style="background-color:oklch(0.98 0.01 90);color:lab(20 10 10)">Written in new colours</div>"#);
    after.assert_readable();
    assert!(after.words[0].1[0] < 0.2, "on a dark ground: {:?}", after.words[0].1);
    shown(r#"<p style="color:#222;-webkit-text-fill-color:#222">Filled words</p>"#).assert_readable();
    let gradient = "background:linear-gradient(90deg,#1e1b4b,#6d28d9);-webkit-background-clip:text;-webkit-text-fill-color:transparent";
    let after = shown(&format!(r#"<h1 style="{gradient}">Written in a gradient</h1>"#));
    assert!(contrast(after.gradients[0], PAPER) > 4.5, "{:?}", after.gradients);
    // A strong colour stays, and is no dark paper: the words on it need to be lighter still.
    shown(r#"<p style="background-color:oklch(0.5 0.12 160);color:#0a3d91">Renew in January</p>"#).assert_readable();
    // Dark words can be read on this one, and stay dark in the middle of others that get light.
    shown(r#"<p style="-webkit-text-fill-color:#111">Filled words, <b style="background:#00a050">some <i>marked</i></b> in green</p>"#)
        .assert_readable();
}

#[test]
fn what_can_be_read_stays_as_it_is() {
    // Light words on a photo of the night.
    assert_untouched(r#"<div style="background:url(https://news.example.com/night.png) center / cover;color:#ffffff">Stars over the lake</div>"#);
    // Beside the words, or an ornament that takes nothing from them.
    assert_untouched(r#"<div style="background:url(https://news.example.com/white.png) no-repeat left top;padding-left:70px;height:200px">One of three</div>"#);
    assert_untouched(r#"<div style="background:url(https://news.example.com/twigs.png)">Holidays</div>"#);
    // Nothing to read on it.
    assert_untouched(
        r#"<div style="background:url(https://news.example.com/snow.png);height:90px"><div style="display:none">Only for the list</div></div><p>Below the picture</p>"#,
    );
    // Its words have a ground of their own, solid or like milk glass.
    for card in ["#ffffff", "rgba(255,255,255,.85)"] {
        assert_untouched(&format!(
            r#"<div style="background:url(https://news.example.com/snow.png);padding:30px"><div style="background:{card};color:#111">On a card</div></div>"#
        ));
    }
    // No pictures, no gradients.
    assert_untouched(
        r##"<div style="background:#f4f4f4"><h2 style="color:#1a2b3c">Order 1042</h2><p style="color:#666">On its way</p><a href="https://news.example.com">Track it</a></div>"##,
    );
    // A mail with a dark design of its own.
    assert_untouched(
        r#"<meta name="color-scheme" content="light dark"><style>@media (prefers-color-scheme: dark) { .page { background: #101010 !important; color: #eee !important } }</style>
           <div class="page" style="background:#fff;color:#111"><div style="background:linear-gradient(#f0f0f0,#fff)"><b style="color:#eee">Its own dark design</b></div></div>"#,
    );
}
