import Foundation

/// Where a tap in the library leads to.
enum LibraryPath {
    /// Opens a screen once, however often it is tapped.
    static func opening(_ route: Route, in path: [Route]) -> [Route] { path.last == route ? path : path + [route] }

    /// From a pack to its folder, or from a folder to one around it. Goes back when that folder is open already, and takes
    /// the place of this screen when it is not. On top of it, the way back would run through the same folders again.
    static func up(to route: Route, in path: [Route]) -> [Route] {
        if let index = path.lastIndex(of: route) { return Array(path[...index]) }
        return path.dropLast() + [route]
    }
}

extension Router {
    func openOnce(_ route: Route) { paths[tab] = LibraryPath.opening(route, in: paths[tab] ?? []) }
    /// From a list: on top of it on a phone, and next to it on a Mac.
    func openNext(_ route: Route) {
        #if os(iOS)
        open(route)
        #else
        openFromList(route)
        #endif
    }
    func goUp(to route: Route) { paths[tab] = LibraryPath.up(to: route, in: paths[tab] ?? []) }
    /// Leaves a screen that no longer exists, with everything that was opened from it. Also in a tab that is not in sight any more.
    func close(_ route: Route) {
        for (tab, path) in paths { if let index = path.firstIndex(of: route) { paths[tab] = Array(path[..<index]) } }
    }
}
