#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <unistd.h>

static NSString * const Home = @"http://127.0.0.1:8765/";
static BOOL isWorkspace(NSURL *url) {
    return [url.scheme isEqualToString:@"http"] && [url.host isEqualToString:@"127.0.0.1"] &&
           url.port.integerValue == 8765 && !url.user && !url.password;
}

@interface Workspace : NSObject <NSApplicationDelegate, WKNavigationDelegate>
@property(strong) NSWindow *window;
@property(strong) WKWebView *web;
@property(strong) NSView *statusView;
@property(strong) NSTextField *message;
@property(strong) NSButton *retry;
@property(strong) NSURLSession *session;
@property NSUInteger generation;
@end

@implementation Workspace
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    NSMenu *menu = [NSMenu new];
    NSApp.mainMenu = menu;
    NSMenu *app = [NSMenu new];
    [menu addItemWithTitle:@"WeiBoRepost" action:nil keyEquivalent:@""].submenu = app;
    [app addItemWithTitle:@"退出 WeiBoRepost" action:@selector(terminate:) keyEquivalent:@"q"];
    NSMenu *edit = [NSMenu new];
    [menu addItemWithTitle:@"编辑" action:nil keyEquivalent:@""].submenu = edit;
    [edit addItemWithTitle:@"撤销" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"重做" action:@selector(redo:) keyEquivalent:@"Z"];
    [edit addItem:NSMenuItem.separatorItem];
    [edit addItemWithTitle:@"剪切" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"复制" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"粘贴" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"全选" action:@selector(selectAll:) keyEquivalent:@"a"];
    NSMenu *windowMenu = [NSMenu new];
    [menu addItemWithTitle:@"窗口" action:nil keyEquivalent:@""].submenu = windowMenu;
    [windowMenu addItemWithTitle:@"最小化" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [windowMenu addItemWithTitle:@"关闭窗口" action:@selector(performClose:) keyEquivalent:@"w"];
    [windowMenu addItemWithTitle:@"刷新工作台" action:@selector(connect:) keyEquivalent:@"r"].target = self;
    NSApp.windowsMenu = windowMenu;

    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1180, 800)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable
        backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"WeiBoRepost";
    self.window.releasedWhenClosed = NO;
    self.window.minSize = NSMakeSize(560, 420);
    [self.window center];
    [self.window setFrameAutosaveName:@"WorkspaceWindow"];
    self.web = [[WKWebView alloc] initWithFrame:self.window.contentView.bounds configuration:[WKWebViewConfiguration new]];
    self.web.navigationDelegate = self;
    [self.web addObserver:self forKeyPath:@"title" options:0 context:NULL];

    self.statusView = [[NSView alloc] initWithFrame:self.window.contentView.bounds];
    self.message = [NSTextField wrappingLabelWithString:@""];
    self.message.alignment = NSTextAlignmentCenter;
    self.retry = [NSButton buttonWithTitle:@"重新连接" target:self action:@selector(connect:)];
    NSStackView *stack = [NSStackView stackViewWithViews:@[self.message, self.retry]];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.alignment = NSLayoutAttributeCenterX;
    stack.spacing = 14;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    [self.statusView addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.centerXAnchor constraintEqualToAnchor:self.statusView.centerXAnchor],
        [stack.centerYAnchor constraintEqualToAnchor:self.statusView.centerYAnchor],
        [stack.widthAnchor constraintLessThanOrEqualToAnchor:self.statusView.widthAnchor multiplier:0.85]
    ]];
    NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    config.timeoutIntervalForRequest = 2;
    self.session = [NSURLSession sessionWithConfiguration:config];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    [self connect:nil];
}

- (void)observeValueForKeyPath:(NSString *)key ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    if (object == self.web && [key isEqualToString:@"title"])
        self.window.title = self.web.title.length ? self.web.title : @"WeiBoRepost";
    else [super observeValueForKeyPath:key ofObject:object change:change context:context];
}

- (void)showMessage:(NSString *)message retry:(BOOL)retry {
    self.window.contentView = self.statusView;
    self.window.title = @"WeiBoRepost";
    self.message.stringValue = message;
    self.retry.hidden = !retry;
}

- (void)connect:(id)sender {
    // A copy opened from Downloads or the disk image runs from a temporary or removable location,
    // and the background service registered from it would disappear with that location.
    NSString *bundle = NSBundle.mainBundle.bundlePath;
    NSString *personal = [NSHomeDirectory() stringByAppendingPathComponent:@"Applications/"];
    if (![bundle hasPrefix:@"/Applications/"] && ![bundle hasPrefix:personal]) {
        [self showMessage:@"请先把 WeiBoRepost 拖到「应用程序」文件夹，再从「应用程序」里打开它。" retry:NO];
        return;
    }
    [self showMessage:@"正在连接本地工作台…" retry:NO];
    NSUInteger generation = ++self.generation;
    NSTask *agent = [NSTask new];
    NSURL *contents = NSBundle.mainBundle.executableURL.URLByDeletingLastPathComponent.URLByDeletingLastPathComponent;
    agent.executableURL = [contents URLByAppendingPathComponent:@"Helpers/node"];
    agent.arguments = @[[NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@"agent.js"]];
    agent.terminationHandler = ^(NSTask *task) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (generation == self.generation) [self probe:generation attempt:0];
        });
    };
    if (![agent launchAndReturnError:NULL]) [self probe:generation attempt:0];
}

- (void)probe:(NSUInteger)generation attempt:(NSUInteger)attempt {
    NSURL *health = [NSURL URLWithString:[Home stringByAppendingString:@"api/health"]];
    [[self.session dataTaskWithURL:health completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        id json = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (generation != self.generation) return;
            if (!error && [(NSHTTPURLResponse *)response statusCode] == 200 && isWorkspace(response.URL) &&
                [json isKindOfClass:NSDictionary.class] && [json[@"service"] isEqual:@"WeiBoRepost"] && [json[@"ok"] isEqual:@YES]) {
                self.window.contentView = self.web;
                [self.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:Home]]];
                [self.window makeFirstResponder:self.web];
                return;
            }
            if (!error) {
                [self showMessage:@"8765 端口没有返回 WeiBoRepost 工作台。请检查本地服务后重试。" retry:YES];
                return;
            }
            if (attempt < 20) {
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_main_queue(), ^{
                    if (generation == self.generation) [self probe:generation attempt:attempt + 1];
                });
            } else {
                [self showMessage:@"内置服务尚未启动。请重新连接，详情见 ~/Library/Application Support/WeiBoRepost/logs/server.log。" retry:YES];
            }
        });
    }] resume];
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    if (action.targetFrame.isMainFrame && isWorkspace(url)) {
        decide(WKNavigationActionPolicyAllow);
        return;
    }
    if (action.navigationType == WKNavigationTypeLinkActivated && [url.scheme isEqual:@"https"] && !url.user && !url.password)
        [NSWorkspace.sharedWorkspace openURL:url];
    decide(WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error.code != NSURLErrorCancelled) [self showMessage:@"工作台加载失败，请重新连接。" retry:YES];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    [self showMessage:@"工作台窗口已中断，请重新连接。" retry:YES];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)visible {
    [self.window makeKeyAndOrderFront:nil];
    return YES;
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        Workspace *delegate = [Workspace new];
        app.delegate = delegate;
        [app run];
        (void)delegate.window;
    }
    return 0;
}
