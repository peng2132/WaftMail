// Shows Waft's menu bar bubble (src-tauri/src/menu_bar/item.m) on a hosted Mac next to variants
// of it, so a screenshot tells which part draws: the bubble as shipped, under a status item; the
// same view in a panel; the view without its mask; the content on a plain background.
// Prints "NAME window=N" for each panel, then runs until killed.
#import <AppKit/AppKit.h>

void waft_menu_bar_item_moved(void) {}
extern NSView *waft_menu_bar_bubble_content(NSString *title, NSString *detail);
extern NSView *waft_menu_bar_bubble_view(NSView *content, CGFloat arrowX);
extern void waft_menu_bar_bubble(NSStatusItem *item, const char *title, const char *detail);

static NSMutableArray *kept;

static void show(NSString *name, NSView *view, CGFloat top) {
    NSRect screen = NSScreen.mainScreen.frame;
    NSRect frame = NSMakeRect(NSMinX(screen) + 60, NSMaxY(screen) - top - NSHeight(view.frame),
                              NSWidth(view.frame), NSHeight(view.frame));
    NSPanel *panel = [[NSPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = YES;
    panel.level = NSPopUpMenuWindowLevel;
    panel.releasedWhenClosed = NO;
    panel.contentView = view;
    [panel orderFrontRegardless];
    [kept addObject:panel];
    printf("%s window=%ld\n", name.UTF8String, (long)panel.windowNumber);
    fflush(stdout);
}

int main(void) {
    @autoreleasepool {
        kept = [NSMutableArray array];
        NSApplication *app = NSApplication.sharedApplication;
        app.activationPolicy = NSApplicationActivationPolicyAccessory;
        NSStatusItem *item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
        item.button.title = @"Probe";
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            waft_menu_bar_bubble(item, "Shipped: under the status item", "Exactly what Waft shows the first time.");
            for (NSWindow *window in NSApp.windows) {
                if (window.level == NSPopUpMenuWindowLevel) printf("shipped window=%ld\n", (long)window.windowNumber);
            }
            show(@"view", waft_menu_bar_bubble_view(
                waft_menu_bar_bubble_content(@"Same view in a panel", @"Material, mask and hairline edge."), 40), 140);
            NSVisualEffectView *unmasked = (NSVisualEffectView *)waft_menu_bar_bubble_view(
                waft_menu_bar_bubble_content(@"Without the mask", @"Material and edge, no mask image."), 40);
            unmasked.maskImage = nil;
            show(@"unmasked", unmasked, 260);
            NSView *content = waft_menu_bar_bubble_content(@"Content alone", @"Icon and words on a plain fill.");
            NSView *plain = [[NSView alloc] initWithFrame:content.frame];
            plain.wantsLayer = YES;
            plain.layer.backgroundColor = NSColor.systemYellowColor.CGColor;
            [plain addSubview:content];
            show(@"plain", plain, 380);
        });
        [app run];
    }
    return 0;
}
