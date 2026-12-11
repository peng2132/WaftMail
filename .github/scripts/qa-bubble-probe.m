// Shows Waft's menu bar bubble (src-tauri/src/menu_bar/item.m) on a hosted Mac: as shipped under a
// status item, and in panels with the text of other languages, so a screenshot shows how it draws.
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
            // As shipped, under the status item, with Waft's English text; then the same bubble with
            // the other languages' text, which wraps differently.
            waft_menu_bar_bubble(item, "Waft is still here, getting your mail", "Click this icon to open Waft or write a message");
            for (NSWindow *window in NSApp.windows) {
                if (window.level == NSPopUpMenuWindowLevel) printf("shipped window=%ld\n", (long)window.windowNumber);
            }
            show(@"zh", waft_menu_bar_bubble_view(waft_menu_bar_bubble_content(
                @"Waft 在这里，继续帮你收信", @"点这个图标打开 Waft 或写新邮件"), 40), 140);
            show(@"fr", waft_menu_bar_bubble_view(waft_menu_bar_bubble_content(
                @"Waft est toujours là et relève vos courriels", @"Cliquez sur cette icône pour ouvrir Waft ou écrire un message"), 40), 250);
            show(@"ja", waft_menu_bar_bubble_view(waft_menu_bar_bubble_content(
                @"Waft はここでメールを受信し続けます", @"このアイコンから Waft を開いたり、メールを書いたりできます"), 40), 380);
        });
        [app run];
    }
    return 0;
}
