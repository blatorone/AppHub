import SwiftUI
import UserNotifications
import WebKit

/// AppHub admin app: the admin portal of the AppHub worker, with push notifications for every new
/// request and an update check that installs a newer AppHub directly from the app.
@main
struct AppHubApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var portal = PortalModel()
    @StateObject private var updates = UpdateChecker()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ZStack(alignment: .bottom) {
                PortalView(model: portal)
                    .ignoresSafeArea(edges: .bottom)
                if let update = updates.available {
                    UpdateBanner(text: "AppHub \(update.version) (\(update.build)) ist da") {
                        portal.open(path: "/admin/install/apphub")
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.spring(response: 0.35, dampingFraction: 0.85), value: updates.available != nil)
            .onReceive(NotificationCenter.default.publisher(for: .pushToken)) { _ in portal.sendPushToken() }
            .onReceive(NotificationCenter.default.publisher(for: .openRequests)) { _ in portal.open(path: "/admin/requests") }
        }
        .onChange(of: phase) { now in
            if now == .active {
                UIApplication.shared.applicationIconBadgeNumber = 0
                Task { await updates.check() }
            }
        }
    }
}

extension Notification.Name {
    static let pushToken = Notification.Name("AppHubPushToken")
    static let openRequests = Notification.Name("AppHubOpenRequests")
}

let apphubOrigin = URL(string: "https://apphub.streamwatchiptv.workers.dev")!

// MARK: - Push

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// The device token as hex, once iOS handed it out.
    static var token: String?

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        // A new request has the buttons Freigeben and Ablehnen (also on the Apple Watch).
        let approve = UNNotificationAction(identifier: "APPROVE", title: "Freigeben", options: [.authenticationRequired])
        let reject = UNNotificationAction(identifier: "REJECT", title: "Ablehnen", options: [.authenticationRequired, .destructive])
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(identifier: "REQUEST", actions: [approve, reject], intentIdentifiers: [], options: [])
        ])
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            guard granted else { return }
            DispatchQueue.main.async { application.registerForRemoteNotifications() }
        }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        AppDelegate.token = deviceToken.map { String(format: "%02x", $0) }.joined()
        UserDefaults.standard.set(AppDelegate.token, forKey: "pushToken")
        NotificationCenter.default.post(name: .pushToken, object: nil)
    }

    // Also shown while the app is open.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    // Freigeben/Ablehnen decide right away (also from the Apple Watch); tapping the notification
    // itself opens the requests.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let action = response.actionIdentifier
        guard action == "APPROVE" || action == "REJECT" else {
            NotificationCenter.default.post(name: .openRequests, object: nil)
            completionHandler()
            return
        }
        let id = response.notification.request.content.userInfo["registration"] as? Int
        guard let id, let token = AppDelegate.token ?? UserDefaults.standard.string(forKey: "pushToken"),
              let key = UserDefaults.standard.string(forKey: "pushKey") else {
            NotificationCenter.default.post(name: .openRequests, object: nil)
            completionHandler()
            return
        }
        var request = URLRequest(url: apphubOrigin.appendingPathComponent("api/push/decide"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: [
            "token": token, "key": key, "id": id, "status": action == "APPROVE" ? "approved" : "rejected"
        ])
        URLSession.shared.dataTask(with: request) { _, _, _ in completionHandler() }.resume()
    }
}

// MARK: - Update check

@MainActor
final class UpdateChecker: ObservableObject {
    struct Latest: Decodable, Equatable { let version: String; let build: Int }
    @Published var available: Latest?

    /// Compares the newest build in AppHub with the installed one.
    func check() async {
        let installed = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0
        guard let (data, response) = try? await URLSession.shared.data(from: apphubOrigin.appendingPathComponent("api/latest/apphub")),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let latest = try? JSONDecoder().decode(Latest.self, from: data) else { return }
        available = latest.build > installed ? latest : nil
    }
}

struct UpdateBanner: View {
    let text: String
    let install: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "arrow.down.circle.fill").font(.title2)
            VStack(alignment: .leading, spacing: 2) {
                Text("Update verfügbar").font(.subheadline.weight(.semibold))
                Text(text).font(.caption).opacity(0.85)
            }
            Spacer()
            Button("Installieren", action: install)
                .font(.subheadline.weight(.semibold))
                .padding(.horizontal, 14).padding(.vertical, 8)
                .background(Capsule().fill(.white.opacity(0.22)))
        }
        .foregroundStyle(.white)
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(LinearGradient(colors: [Color(red: 0.23, green: 0.51, blue: 0.96), Color(red: 0.55, green: 0.36, blue: 0.96),
                                              Color(red: 0.93, green: 0.28, blue: 0.60)],
                                     startPoint: .leading, endPoint: .trailing))
                .shadow(color: .black.opacity(0.35), radius: 14, y: 6)
        )
    }
}

// MARK: - Portal

@MainActor
final class PortalModel: NSObject, ObservableObject, WKNavigationDelegate {
    weak var view: WKWebView?
    private var tokenSent = false

    func open(path: String) {
        view?.load(URLRequest(url: apphubOrigin.appendingPathComponent(path)))
    }

    /// Reports the push token from the logged-in portal (same origin, with its session).
    func sendPushToken() {
        guard !tokenSent, let token = AppDelegate.token, let view,
              view.url?.path.hasPrefix("/admin") == true else { return }
        let script = """
        const response = await fetch('/admin/push', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: token }) });
        return await response.text();
        """
        view.callAsyncJavaScript(script, arguments: ["token": token], in: nil, in: .page) { [weak self] result in
            // The answer carries the key for the buttons of the notifications.
            guard case .success(let value) = result, let text = value as? String, let data = text.data(using: .utf8),
                  let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let key = answer["key"] as? String else { return }
            UserDefaults.standard.set(key, forKey: "pushKey")
            self?.tokenSent = true
        }
    }

    // itms-services (installing an app) is opened by iOS, not by the web view.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url, url.scheme == "itms-services" {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        sendPushToken()
    }
}

struct PortalView: UIViewRepresentable {
    let model: PortalModel

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        view.allowsBackForwardNavigationGestures = true
        view.navigationDelegate = model
        view.isOpaque = false
        view.backgroundColor = UIColor(red: 0.04, green: 0.05, blue: 0.07, alpha: 1)
        // Pull down to reload (e.g. to see new requests).
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.reload(_:)), for: .valueChanged)
        view.scrollView.refreshControl = refresh
        context.coordinator.view = view
        model.view = view
        view.load(URLRequest(url: apphubOrigin.appendingPathComponent("admin")))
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
