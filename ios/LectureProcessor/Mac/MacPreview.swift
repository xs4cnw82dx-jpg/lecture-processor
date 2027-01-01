#if os(macOS) && DEBUG
import AppKit

/// Test builds send pictures of their own windows to `Tools/shoot-mac.sh`: `-LPShot http://127.0.0.1:5196`. A program may always
/// take a picture of its own windows, so this needs no access to the screen.
enum MacPreview {
    static func start() {
        guard AppConfig.usesPreviewServer, let address = UserDefaults.standard.string(forKey: "LPShot"), let target = URL(string: address) else { return }
        looksActive()
        if let size = UserDefaults.standard.string(forKey: "LPSize")?.split(separator: "x").compactMap({ Double($0) }), size.count == 2 {
            Task { try? await Task.sleep(for: .milliseconds(300)); window?.setContentSize(NSSize(width: size[0], height: size[1])) }
        }
        Task {
            // The server says when to take one, and when to go on to another screen.
            while !Task.isCancelled {
                guard let (data, _) = try? await URLSession.shared.data(from: target.appending(path: "next")), let order = String(data: data, encoding: .utf8), !order.isEmpty else { try? await Task.sleep(for: .milliseconds(250)); continue }
                await follow(order, target)
            }
        }
    }
    /// Pictures show the app as it looks in front, although it stays behind everything else. Only how it is drawn changes.
    private static func looksActive() {
        let yes: @convention(block) (AnyObject) -> Bool = { _ in true }
        for (type, names) in [(NSWindow.self as AnyClass, ["isKeyWindow", "isMainWindow", "hasKeyAppearance", "hasMainAppearance", "_hasKeyAppearance", "_hasMainAppearance", "_hasActiveAppearance", "_hasActiveControls"]), (NSApplication.self as AnyClass, ["isActive"])] {
            for name in names { if let method = class_getInstanceMethod(type, NSSelectorFromString(name)) { method_setImplementation(method, imp_implementationWithBlock(yes)) } }
        }
    }
    private static var window: NSWindow? { NSApplication.shared.windows.first { $0.identifier?.rawValue.hasPrefix(MacWindow.main) == true } }

    /// "shot name", "route value", "theme dark", "size 900x700", "key", "scroll 400", "open focus|settings", "quit"
    private static func follow(_ order: String, _ target: URL) async {
        let parts = order.split(separator: " ", maxSplits: 1).map(String.init), value = parts.count > 1 ? parts[1] : ""
        switch parts[0] {
        case "shot": await shoot(value, target)
        case "route":
            PlannerSheets.shared.sheet = nil
            AssistantDesk.shared.job = nil
            AppDelegate.router.isShowingAssistant = false
            try? await Task.sleep(for: .milliseconds(300))
            UserDefaults.standard.set(value, forKey: "LPRouteNow")
            await PreviewLaunch.go(value, router: AppDelegate.router)
        case "theme": try? await AppSession.shared.setTheme(value)
        case "size":
            let size = value.split(separator: "x").compactMap { Double($0) }
            if size.count == 2 { window?.setContentSize(NSSize(width: size[0], height: size[1])) }
        case "scroll":
            func scrolls(_ view: NSView) -> [NSScrollView] { (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap(scrolls) }
            let root = (window?.attachedSheet ?? window)?.contentView
            if let scroll = root.map(scrolls)?.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }), let page = scroll.documentView {
                scroll.contentView.scroll(to: NSPoint(x: 0, y: min(Double(value) ?? 0, max(0, page.frame.height - scroll.contentView.bounds.height))))
                scroll.reflectScrolledClipView(scroll.contentView)
            }
        case "click", "drag", "rclick":
            // "click x y", "drag x y x2 y2", in points from the top left of the front sheet or window.
            let n = value.split(separator: " ").compactMap { Double($0) }
            if let front = window?.attachedSheet ?? window, n.count >= 2 { await mouse(parts[0], n, front) }
        case "double":
            let n = value.split(separator: " ").compactMap { Double($0) }
            if let front = window?.attachedSheet ?? window, n.count >= 2 { await mouse("click", n, front); await mouse("click", n, front, clicks: 2) }
        case "row":
            // "row 6": selects a row of the sidebar, as a click does. A table in a window behind others ignores the mouse.
            func tables(_ view: NSView) -> [NSTableView] { (view as? NSTableView).map { [$0] } ?? view.subviews.flatMap(tables) }
            let all = window?.contentView.map(tables) ?? []
            guard let sidebar = all.min(by: { $0.convert($0.bounds, to: nil).minX < $1.convert($1.bounds, to: nil).minX }), let row = Int(value) else { await send(Data("no sidebar".utf8), "log", target); break }
            window?.makeKey()
            sidebar.selectRowIndexes([row], byExtendingSelection: false)
            await send(Data("row \(sidebar.selectedRow) of \(sidebar.numberOfRows) in \(type(of: sidebar)), \(all.count) tables, key \(window?.isKeyWindow ?? false)".utf8), "log", target)
        case "where": await send(Data("\(AppDelegate.router.place) \(AppDelegate.router.paths)".utf8), "log", target)
        case "key": key(value)
        case "menu":
            // "menu Focus>Start"
            let names = value.split(separator: ">").map(String.init)
            var menu = NSApplication.shared.mainMenu
            for (index, name) in names.enumerated() {
                guard let found = menu, let place = found.items.firstIndex(where: { $0.title == name || $0.submenu?.title == name }) else { await send(Data("no menu \(name) in \(menu?.items.map(\.title) ?? [])".utf8), "log", target); break }
                if index == names.count - 1 { found.delegate?.menuNeedsUpdate?(found); found.update(); found.performActionForItem(at: place) } else { menu = found.items[place].submenu; menu?.delegate?.menuNeedsUpdate?(menu!); menu?.update() }
            }
        case "menus":
            func list(_ menu: NSMenu, _ depth: Int) -> [String] { menu.delegate?.menuNeedsUpdate?(menu); menu.update(); return menu.items.flatMap { item in [String(repeating: "  ", count: depth) + (item.isSeparatorItem ? "--" : item.title) + (item.keyEquivalent.isEmpty ? "" : "  [\(item.keyEquivalentModifierMask.contains(.command) ? "cmd " : "")\(item.keyEquivalentModifierMask.contains(.option) ? "opt " : "")\(item.keyEquivalentModifierMask.contains(.shift) ? "shift " : "")\(item.keyEquivalent)]") + (item.isEnabled ? "" : " (off)")] + (item.submenu.map { list($0, depth + 1) } ?? []) } }
            await send(Data((NSApplication.shared.mainMenu.map { list($0, 0) } ?? []).joined(separator: "\n").utf8), "log", target)
        case "statusbar":
            func button(_ view: NSView) -> NSStatusBarButton? { view as? NSStatusBarButton ?? view.subviews.lazy.compactMap(button).first }
            NSApplication.shared.windows.lazy.compactMap { $0.contentView.flatMap(button) }.first?.performClick(nil)
        case "text": TypeScale.shared.reset(); for _ in 0..<(Int(value) ?? 0) { TypeScale.shared.grow() }
        case "signout": AuthStore.shared.signOut()
        case "log": await send(Data(windows().joined(separator: "\n").utf8), "log", target)
        case "quit": NSApplication.shared.terminate(nil)
        default: break
        }
        _ = try? await URLSession.shared.data(from: target.appending(path: "done"))
    }
    private static func mouse(_ kind: String, _ n: [Double], _ window: NSWindow, clicks: Int = 1) async {
        func send(_ type: NSEvent.EventType, _ x: Double, _ y: Double) {
            let event = NSEvent.mouseEvent(with: type, location: NSPoint(x: x, y: window.frame.height - y), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: clicks, pressure: 1)
            if let event { NSApplication.shared.postEvent(event, atStart: false) }
        }
        if kind == "rclick" { send(.rightMouseDown, n[0], n[1]); send(.rightMouseUp, n[0], n[1]); return }
        send(.leftMouseDown, n[0], n[1])
        try? await Task.sleep(for: .milliseconds(60))
        if kind == "drag", n.count == 4 {
            for step in 1...12 { send(.leftMouseDragged, n[0] + (n[2] - n[0]) * Double(step) / 12, n[1] + (n[3] - n[1]) * Double(step) / 12); try? await Task.sleep(for: .milliseconds(25)) }
        }
        send(.leftMouseUp, n.count == 4 ? n[2] : n[0], n.count == 4 ? n[3] : n[1])
        try? await Task.sleep(for: .milliseconds(60))
    }
    private static func key(_ name: String) {
        guard let window = window?.attachedSheet ?? window else { return }
        let special: [String: (String, UInt16)] = ["space": (" ", 49), "return": ("\r", 36), "esc": ("\u{1b}", 53), "left": ("\u{F702}", 123), "right": ("\u{F703}", 124), "delete": ("\u{7f}", 51)]
        for part in name.split(separator: " ").map(String.init) {
            let (text, code) = special[part] ?? (part, UInt16(0))
            for type in [NSEvent.EventType.keyDown, .keyUp] {
                if let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: code) { NSApplication.shared.postEvent(event, atStart: false) }
            }
        }
    }
    private static func windows() -> [String] { NSApplication.shared.windows.filter(\.isVisible).map { "\($0.windowNumber) \($0.identifier?.rawValue ?? "-") \($0.title) \(Int($0.frame.width))x\(Int($0.frame.height)) \(type(of: $0))" } }

    private typealias Capture = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
    private static func shoot(_ name: String, _ target: URL) async {
        guard let function = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { return }
        let capture = unsafeBitCast(function, to: Capture.self)
        var number = 0
        for window in NSApplication.shared.windows where window.isVisible && window.frame.height > 120 && (window.level.rawValue < 20 || window.frame.width > 200) {
            guard let image = capture(.null, 8, UInt32(window.windowNumber), 1)?.takeRetainedValue() else { continue }
            number += 1
            if let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) { await send(data, number == 1 ? name : "\(name)-\(number)", target) }
        }
    }
    private static func send(_ data: Data, _ name: String, _ target: URL) async {
        var request = URLRequest(url: target.appending(path: "put").appending(path: name))
        request.httpMethod = "POST"
        _ = try? await URLSession.shared.upload(for: request, from: data)
    }
}
#endif
