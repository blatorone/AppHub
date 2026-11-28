import SwiftUI
import WebKit

/// AppHub admin app, first version: the admin portal of the AppHub worker in the app.
/// Push notifications for new requests and native screens follow.
@main
struct AppHubApp: App {
    var body: some Scene {
        WindowGroup {
            PortalView(url: URL(string: "https://apphub.streamwatchiptv.workers.dev/admin")!)
                .ignoresSafeArea(edges: .bottom)
        }
    }
}

struct PortalView: UIViewRepresentable {
    let url: URL

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        view.allowsBackForwardNavigationGestures = true
        // Pull down to reload (e.g. to see new requests).
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.reload(_:)), for: .valueChanged)
        view.scrollView.refreshControl = refresh
        context.coordinator.view = view
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject {
        weak var view: WKWebView?
        @objc func reload(_ control: UIRefreshControl) {
            view?.reload()
            control.endRefreshing()
        }
    }
}
