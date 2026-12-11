// The native side of Waft's macOS menu bar item: whether macOS really shows it, a watch on
// where it sits, and the one-time bubble that points at it. Called on the main thread.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>

/// In Rust: the item moved, changed size or changed screen.
extern void waft_menu_bar_item_moved(void);

/// How much free menu bar there must be between the camera housing and the item. A full menu
/// bar parks the items that do not fit right beside the housing (or under it, or off screen),
/// hidden, and still reports them as visible; only an item with room to spare is surely shown.
static const CGFloat kRoomBesideHousing = 40;

static NSMutableArray *watching;

static NSString *text(const char *value) {
    return value ? ([NSString stringWithUTF8String:value] ?: @"") : @"";
}

/// Whether the item is surely shown: on a screen's menu bar, and on a screen with a camera
/// housing, to its right with room to spare. Items parked beside the housing, under it, or
/// on its left (where macOS puts them only while the frontmost app leaves room) do not count.
bool waft_menu_bar_item_in_view(NSStatusItem *item) {
    NSWindow *window = item.button.window;
    NSScreen *screen = window.screen;
    if (!window || !screen || !window.isVisible) return false;
    NSRect frame = window.frame, bounds = screen.frame;
    if (NSWidth(frame) < 1 || NSMinX(frame) < NSMinX(bounds) - 0.5 || NSMaxX(frame) > NSMaxX(bounds) + 0.5
        || NSMaxY(frame) < NSMaxY(bounds) - 1) {
        return false;
    }
    if (@available(macOS 12.0, *)) {
        NSRect left = screen.auxiliaryTopLeftArea, right = screen.auxiliaryTopRightArea;
        if (NSWidth(left) > 0 && NSWidth(right) > 0) {
            // Measured from the screen's left edge: the housing ends where the right area starts.
            CGFloat housingEnd = NSWidth(bounds) - NSWidth(right);
            return NSMinX(frame) - NSMinX(bounds) >= housingEnd + kRoomBesideHousing;
        }
    }
    return true;
}

// ---- The bubble ------------------------------------------------------------------------

static const CGFloat kArrowHeight = 9, kArrowWidth = 20, kCorner = 12;
static const NSTimeInterval kBubbleShownFor = 8;

/// A floating panel that never takes focus: showing it leaves the frontmost app frontmost
/// (which also keeps the item where it is). A click on it dismisses it.
@interface WaftBubblePanel : NSPanel
@end

static WaftBubblePanel *bubble;

static void close_bubble(void) {
    WaftBubblePanel *panel = bubble;
    bubble = nil;
    if (!panel) return;
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
        context.duration = 0.16;
        panel.animator.alphaValue = 0;
    } completionHandler:^{
        [panel orderOut:nil];
    }];
}

@implementation WaftBubblePanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
- (void)sendEvent:(NSEvent *)event {
    if (event.type == NSEventTypeLeftMouseDown || event.type == NSEventTypeRightMouseDown) {
        if (self == bubble) close_bubble();
        return;
    }
    [super sendEvent:event];
}
@end

void waft_menu_bar_unwatch(void) {
    for (id token in watching) [NSNotificationCenter.defaultCenter removeObserver:token];
    watching = nil;
    close_bubble();
}

void waft_menu_bar_watch(NSStatusItem *item) {
    waft_menu_bar_unwatch();
    NSWindow *window = item.button.window;
    if (!window) return;
    watching = [NSMutableArray array];
    for (NSNotificationName name in @[NSWindowDidMoveNotification, NSWindowDidResizeNotification,
                                      NSWindowDidChangeScreenNotification]) {
        [watching addObject:[NSNotificationCenter.defaultCenter addObserverForName:name object:window
            queue:NSOperationQueue.mainQueue usingBlock:^(__unused NSNotification *note) {
                waft_menu_bar_item_moved();
            }]];
    }
}

/// The bubble's outline, one contour: a rounded body whose top edge rises into a softened
/// arrow at `arrowX`.
static CGPathRef bubble_outline(NSSize size, CGFloat arrowX) {
    CGFloat width = size.width, top = size.height, base = top - kArrowHeight, half = kArrowWidth / 2;
    CGMutablePathRef path = CGPathCreateMutable();
    CGPathMoveToPoint(path, NULL, 0, kCorner);
    CGPathAddArcToPoint(path, NULL, 0, 0, kCorner, 0, kCorner);
    CGPathAddArcToPoint(path, NULL, width, 0, width, kCorner, kCorner);
    CGPathAddArcToPoint(path, NULL, width, base, width - kCorner, base, kCorner);
    CGPathAddLineToPoint(path, NULL, arrowX + half, base);
    CGPathAddQuadCurveToPoint(path, NULL, arrowX + half - 3, base, arrowX + 2.4, top - 1.6);
    CGPathAddCurveToPoint(path, NULL, arrowX + 1, top + 0.1, arrowX - 1, top + 0.1, arrowX - 2.4, top - 1.6);
    CGPathAddQuadCurveToPoint(path, NULL, arrowX - half + 3, base, arrowX - half, base);
    CGPathAddArcToPoint(path, NULL, 0, base, 0, base - kCorner, kCorner);
    CGPathCloseSubpath(path);
    return path;
}

/// The bubble's content: the app icon beside a line saying where Waft is and one saying what
/// the icon does.
/// The size `field` needs with its lines at most `width` wide.
static NSSize text_size(NSTextField *field, CGFloat width) {
    NSSize size = [field.cell cellSizeForBounds:NSMakeRect(0, 0, width, CGFLOAT_MAX)];
    return NSMakeSize(ceil(MIN(size.width, width)), ceil(size.height));
}

NSView *waft_menu_bar_bubble_content(NSString *title, NSString *detail) {
    // Laid out from the measured text, so the bubble is exactly as tall as its wrapped lines
    // (sized by Auto Layout, a second line of detail spilled over the top edge).
    const CGFloat iconSize = 34, gap = 10, lineGap = 2, textWidth = 236;
    const NSEdgeInsets insets = NSEdgeInsetsMake(12, 12, 12, 16);

    NSImageView *icon = [NSImageView imageViewWithImage:NSApp.applicationIconImage ?: [NSImage new]];
    icon.imageScaling = NSImageScaleProportionallyUpOrDown;
    NSTextField *heading = [NSTextField wrappingLabelWithString:title];
    heading.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
    heading.textColor = NSColor.labelColor;
    NSTextField *body = [NSTextField wrappingLabelWithString:detail];
    body.font = [NSFont systemFontOfSize:12];
    body.textColor = NSColor.secondaryLabelColor;

    NSSize headingSize = text_size(heading, textWidth), bodySize = text_size(body, textWidth);
    CGFloat wordsWidth = MAX(headingSize.width, bodySize.width);
    CGFloat wordsHeight = headingSize.height + lineGap + bodySize.height;
    CGFloat height = MAX(iconSize, wordsHeight) + insets.top + insets.bottom;
    CGFloat wordsX = insets.left + iconSize + gap, wordsY = round((height - wordsHeight) / 2);

    NSView *row = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, wordsX + wordsWidth + insets.right, height)];
    icon.frame = NSMakeRect(insets.left, round((height - iconSize) / 2), iconSize, iconSize);
    body.frame = NSMakeRect(wordsX, wordsY, wordsWidth, bodySize.height);
    heading.frame = NSMakeRect(wordsX, wordsY + bodySize.height + lineGap, wordsWidth, headingSize.height);
    [row addSubview:icon];
    [row addSubview:heading];
    [row addSubview:body];
    return row;
}

/// The whole bubble, `size` points, with its arrow at `arrowX`: popover material in the bubble's
/// outline, the content below the arrow.
NSView *waft_menu_bar_bubble_view(NSView *content, CGFloat arrowX) {
    NSSize size = NSMakeSize(NSWidth(content.frame), NSHeight(content.frame) + kArrowHeight);
    CGPathRef outline = bubble_outline(size, arrowX);
    NSVisualEffectView *material = [[NSVisualEffectView alloc] initWithFrame:NSMakeRect(0, 0, size.width, size.height)];
    material.material = NSVisualEffectMaterialPopover;
    material.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    material.state = NSVisualEffectStateActive;
    // macOS draws the mask whenever it renders the bubble, after this function has released the
    // outline, so the drawing keeps its own reference. (Without one, the mask came out empty and
    // hid the whole bubble.)
    id maskOutline = CFBridgingRelease(CGPathCreateCopy(outline));
    material.maskImage = [NSImage imageWithSize:size flipped:NO drawingHandler:^BOOL(__unused NSRect rect) {
        CGContextRef context = NSGraphicsContext.currentContext.CGContext;
        CGContextAddPath(context, (__bridge CGPathRef)maskOutline);
        CGContextSetFillColorWithColor(context, CGColorGetConstantColor(kCGColorBlack));
        CGContextFillPath(context);
        return YES;
    }];
    // A hairline edge, as popovers have, so the bubble reads on any background.
    material.wantsLayer = YES;
    CAShapeLayer *edge = [CAShapeLayer layer];
    edge.path = outline;
    edge.fillColor = nil;
    edge.lineWidth = 1;
    __block CGColorRef stroke = NULL;
    if (@available(macOS 11.0, *)) {
        [material.effectiveAppearance performAsCurrentDrawingAppearance:^{
            stroke = CGColorRetain(NSColor.separatorColor.CGColor);
        }];
    } else {
        stroke = CGColorCreateGenericGray(0.5, 0.25);
    }
    edge.strokeColor = stroke;
    CGColorRelease(stroke);
    [material.layer addSublayer:edge];
    CGPathRelease(outline);
    [material addSubview:content];
    [content setFrameOrigin:NSZeroPoint];
    return material;
}

/// Shows the bubble under the item for a few seconds, without taking focus from anyone.
void waft_menu_bar_bubble(NSStatusItem *item, const char *title, const char *detail) {
    NSWindow *itemWindow = item.button.window;
    NSScreen *screen = itemWindow.screen;
    if (!itemWindow || !screen) return;
    close_bubble();

    NSView *content = waft_menu_bar_bubble_content(text(title), text(detail));
    NSRect anchor = itemWindow.frame, bounds = screen.frame;
    NSSize size = NSMakeSize(NSWidth(content.frame), NSHeight(content.frame) + kArrowHeight);
    // Centred under the item, kept on screen; the arrow still points at the item.
    CGFloat x = MIN(MAX(NSMidX(anchor) - size.width / 2, NSMinX(bounds) + 8), NSMaxX(bounds) - 8 - size.width);
    CGFloat arrowX = MIN(MAX(NSMidX(anchor) - x, kCorner + kArrowWidth / 2), size.width - kCorner - kArrowWidth / 2);
    NSRect frame = NSMakeRect(x, NSMinY(anchor) - 3 - size.height, size.width, size.height);

    WaftBubblePanel *panel = [[WaftBubblePanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = YES;
    panel.level = NSPopUpMenuWindowLevel;
    panel.hidesOnDeactivate = NO;
    panel.releasedWhenClosed = NO;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorStationary
        | NSWindowCollectionBehaviorIgnoresCycle | NSWindowCollectionBehaviorFullScreenAuxiliary;
    panel.contentView = waft_menu_bar_bubble_view(content, arrowX);
    [panel invalidateShadow];
    bubble = panel;

    // Drops a few points into place while fading in; only fades with reduced motion.
    BOOL still = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    panel.alphaValue = 0;
    [panel setFrame:NSOffsetRect(frame, 0, still ? 0 : 6) display:NO];
    [panel orderFrontRegardless];
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
        context.duration = 0.22;
        context.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.2 :0.9 :0.3 :1];
        panel.animator.alphaValue = 1;
        [panel.animator setFrame:frame display:YES];
    }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kBubbleShownFor * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (bubble == panel) close_bubble();
    });
}
