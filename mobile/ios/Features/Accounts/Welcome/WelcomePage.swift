import SwiftUI

/// What the app opens with, and what there is while there is no mailbox: Waft's sky with its
/// envelope, the same picture as the launch screen. Once the mail is there, the envelope flies off
/// and the page follows it. Without a mailbox the page stays, and the first one is added on a sheet
/// in front of it.
struct WelcomePage: View {
    private enum Stage { case opening, empty, inUse, failed }

    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    /// The look of the phone, which the launch screen has. The app's own is known once the mail is
    /// open, and must not change the colours of a page that is about to leave.
    @State private var launchScheme: ColorScheme?
    /// The words and the buttons have come.
    @State private var showsWay = false
    @State private var hasFlownOff = false
    /// Above the screen, or on its way there.
    @State private var isAway = false
    /// Nothing of it is left: it flew off or faded.
    @State private var isGone = false
    @State private var isBehindStatusBar = true
    /// The sheet is built once where nobody sees it. The first time takes iOS a quarter of a
    /// second, which would be felt between the tap and the sheet.
    @State private var isRehearsing = false

    var body: some View {
        GeometryReader { space in
            if !isGone { page(in: space) }
        }
        .ignoresSafeArea(.keyboard)
        .onAppear { launchScheme = scheme }
        .onChange(of: stage, initial: true) { follow(stage) }
        .background {
            if isRehearsing { AddMailboxSheet(start: .providers).opacity(0).allowsHitTesting(false).accessibilityHidden(true) }
        }
        .task(id: stage) {
            // Once the words and the buttons are in place.
            guard stage == .empty, (try? await Task.sleep(for: .seconds(1.1))) != nil, !isCovered else { return }
            isRehearsing = true
            try? await Task.sleep(for: .milliseconds(300))
            isRehearsing = false
        }
    }

    /// There is a sheet in front of the page: nothing has to move behind it.
    private var isCovered: Bool { !app.router.presented.isEmpty }

    private func page(in space: GeometryProxy) -> some View {
        let edges = space.safeAreaInsets, display = CGSize(
            width: space.size.width + edges.leading + edges.trailing, height: space.size.height + edges.top + edges.bottom
        )
        let plan = WelcomePlan(display: display, fold: space.fold?.moved(x: edges.leading, y: edges.top), hasWay: showsWay)
        return ZStack {
            WelcomeMark(isPaused: isCovered, hasFlownOff: hasFlownOff)
                .overlay(alignment: .bottom) { words.frame(width: plan.wordsWidth).alignmentGuide(.bottom) { $0[.top] } }
                .position(plan.mark)
            way
                .padding(.bottom, plan.way == nil ? edges.bottom + 18 : 0)
                .frame(width: plan.wayWidth)
                .frame(height: display.height, alignment: plan.way == nil ? .bottom : .center)
                .position(x: plan.way ?? display.width / 2, y: display.height / 2)
        }
        .frame(width: display.width, height: display.height)
        .animation(reduceMotion ? nil : .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.7), value: plan)
        .multilineTextAlignment(.center)
        .foregroundStyle(.white)
        // The words and the buttons share what the mark leaves of a small screen.
        .dynamicTypeSize(...DynamicTypeSize.accessibility3)
        .background { WelcomeSky().overlay { if !isCovered { WelcomeWind() } }.animation(.easeOut(duration: 0.3), value: isCovered) }
        // From here on it is the whole display, not only what the bars leave of it.
        .offset(x: -edges.leading, y: -edges.top)
        // Far enough that it is still quick when its lower edge leaves the screen.
        .offset(y: isAway ? -display.height * 1.2 : 0)
        .environment(\.colorScheme, launchScheme ?? scheme)
        .statusBar(light: isBehindStatusBar)
        .allowsHitTesting(!isAway)
        .accessibilityHidden(isAway)
        .transition(.opacity)
        .onAppear { if isAway { comeDown() } }
    }

    private var words: some View {
        Text("让邮件轻一点")
            .font(18)
            .kerning(5)
            .padding(.leading, 5)
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
            .opacity(0.94)
            .modifier(Rise(isHere: showsWay, delay: 0.1))
    }

    private var way: some View {
        VStack(spacing: 6) {
            Button { app.router.present(.addMailbox(.providers)) } label: {
                Text("开始使用")
                    .font(17, .semibold)
                    .foregroundStyle(Color(hex: 0x0a4fe6))
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(.white, in: .capsule)
            }
            .buttonStyle(.pressable(0.975))
            Button { app.router.present(.addMailbox(.backup)) } label: {
                Text("从备份恢复").font(16, .medium).opacity(0.92).padding(.horizontal, 24).frame(minHeight: 44)
            }
            .buttonStyle(.pressable)
        }
        .modifier(Rise(isHere: showsWay, delay: 0.25))
    }

    // MARK: Coming and going

    private var stage: Stage {
        switch app.phase {
        case .opening: .opening
        case .failed: .failed
        case .ready: app.accounts.isEmpty ? .empty : .inUse
        }
    }

    private func follow(_ stage: Stage) {
        switch stage {
        case .opening: break
        case .failed: fadeOut()
        case .empty:
            launchScheme = nil
            showsWay = true
            if isAway || isGone { comeBack() }
        case .inUse:
            // Behind the sheet that brought the mailbox, only a strip of the page is to be seen.
            if isCovered || reduceMotion { fadeOut() } else {
                Task {
                    // The pages below are there first: building them would hold up the motion.
                    try? await Task.sleep(for: .milliseconds(40))
                    if self.stage == .inUse { flyOff() }
                }
            }
        }
    }

    private func flyOff() {
        withAnimation(.timingCurve(0.3, 0, 0.8, 0.5, duration: 0.45)) { hasFlownOff = true }
        withAnimation(.spring(response: 0.6, dampingFraction: 1).delay(0.12)) { isAway = true } completion: {
            guard isAway else { return }
            isGone = true
            hasFlownOff = false
        }
        Task {
            // Its lower edge is up there by then.
            try? await Task.sleep(for: .milliseconds(300))
            if isAway { isBehindStatusBar = false }
        }
    }

    private func fadeOut() {
        withAnimation(.easeOut(duration: 0.25)) { isGone = true }
    }

    private func comeBack() {
        isBehindStatusBar = true
        if reduceMotion {
            isAway = false
            withAnimation(.easeOut(duration: 0.25)) { isGone = false }
        } else if isGone {
            // Above the screen, from where it comes down as soon as it is there.
            isAway = true
            isGone = false
        } else {
            comeDown()
        }
    }

    private func comeDown() {
        withAnimation(.spring(response: 0.6, dampingFraction: 1)) { (isAway, hasFlownOff) = (false, false) }
    }
}

/// Where the mark and the buttons stand on the display. At first the mark is where the launch screen
/// has it. With the buttons it makes room: on a low display, or one that is folded like a book, they
/// stand beside each other.
struct WelcomePlan: Equatable {
    var mark: CGPoint
    var wordsWidth: CGFloat
    /// The middle of the buttons, if they are beside the mark. Else they are at the bottom.
    var way: CGFloat?
    var wayWidth: CGFloat

    init(display: CGSize, fold: Fold?, hasWay: Bool) {
        let fold = fold.flatMap { $0.isBent ? $0 : nil }
        mark = CGPoint(x: display.width / 2, y: display.height * WelcomeMark.middle)
        wordsWidth = min(display.width - 56, 420)
        wayWidth = min(display.width - 56, 400)
        if fold?.isUpright == true || display.height < 560 {
            let left = fold?.frame.minX ?? display.width / 2, right = fold?.frame.maxX ?? display.width / 2
            wordsWidth = left - 32
            wayWidth = min(display.width - right - 56, 340)
            way = (right + display.width) / 2
            if hasWay { mark = CGPoint(x: left / 2 + 8, y: display.height * 0.45) }
        } else if let fold, hasWay {
            // The words stay above the fold.
            mark.y = min(mark.y, fold.frame.minY / 2)
        }
    }
}

/// Comes up from below, a moment after what it belongs to.
private struct Rise: ViewModifier {
    var isHere: Bool
    var delay: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .offset(y: isHere || reduceMotion ? 0 : 24)
            .opacity(isHere ? 1 : 0)
            .animation(.timingCurve(0.25, 0.1, 0.25, 1, duration: 0.7).delay(reduceMotion ? 0 : delay), value: isHere)
    }
}
