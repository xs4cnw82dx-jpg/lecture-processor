#if os(iOS)
import SwiftUI
import UIKit

/// Pages without an end, turned with a swipe. Built on the page controller of iOS: it keeps the pages on both sides ready and always stops on a whole page.
struct PageTurner<Page: View>: UIViewControllerRepresentable {
    @Binding var page: Int
    /// A page is not part of the surrounding view, so it needs the environment it uses, such as the router.
    @ViewBuilder var content: (Int) -> Page

    final class Host: UIHostingController<Page> {
        let number: Int
        init(_ number: Int, _ page: Page) {
            self.number = number
            super.init(rootView: page)
            safeAreaRegions = []
            view.backgroundColor = .clear
        }
        @available(*, unavailable) required dynamic init?(coder: NSCoder) { nil }
    }

    final class Coordinator: NSObject, UIPageViewControllerDataSource, UIPageViewControllerDelegate {
        var parent: PageTurner
        let hosts = NSHashTable<Host>.weakObjects()
        var isTurning = false
        init(_ parent: PageTurner) { self.parent = parent }

        func host(_ number: Int) -> Host {
            let host = Host(number, parent.content(number))
            hosts.add(host)
            return host
        }
        func pageViewController(_ controller: UIPageViewController, viewControllerBefore viewController: UIViewController) -> UIViewController? { (viewController as? Host).map { host($0.number - 1) } }
        func pageViewController(_ controller: UIPageViewController, viewControllerAfter viewController: UIViewController) -> UIViewController? { (viewController as? Host).map { host($0.number + 1) } }
        func pageViewController(_ controller: UIPageViewController, willTransitionTo pending: [UIViewController]) { isTurning = true }
        func pageViewController(_ controller: UIPageViewController, didFinishAnimating finished: Bool, previousViewControllers: [UIViewController], transitionCompleted completed: Bool) {
            isTurning = false
            if completed, let number = (controller.viewControllers?.first as? Host)?.number, number != parent.page { parent.page = number }
        }

        /// Goes to the page that was chosen elsewhere, such as with a tap on a date.
        func turn(_ controller: UIPageViewController, animated: Bool) {
            guard !isTurning, let shown = (controller.viewControllers?.first as? Host)?.number, shown != parent.page else { return }
            isTurning = animated
            controller.setViewControllers([host(parent.page)], direction: parent.page > shown ? .forward : .reverse, animated: animated) { [weak self, weak controller] _ in
                // Another page can have been chosen during the movement.
                Task { @MainActor in
                    guard let self, let controller else { return }
                    self.isTurning = false
                    self.turn(controller, animated: false)
                }
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> UIPageViewController {
        let controller = UIPageViewController(transitionStyle: .scroll, navigationOrientation: .horizontal)
        controller.dataSource = context.coordinator
        controller.delegate = context.coordinator
        controller.view.backgroundColor = .clear
        controller.setViewControllers([context.coordinator.host(page)], direction: .forward, animated: false)
        return controller
    }

    func updateUIViewController(_ controller: UIPageViewController, context: Context) {
        context.coordinator.parent = self
        for host in context.coordinator.hosts.allObjects { host.rootView = content(host.number) }
        context.coordinator.turn(controller, animated: !context.transaction.disablesAnimations && !UIAccessibility.isReduceMotionEnabled)
    }
}
#endif
