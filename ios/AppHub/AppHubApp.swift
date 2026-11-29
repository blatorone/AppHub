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
            ZStack(alignment: .bottomTrailing) {
                PortalView(model: portal)
                    .ignoresSafeArea(edges: .bottom)
                // Always there: the update overview; a red dot when something new is available.
                Button { updates.showing = true } label: {
                    Image(systemName: "arrow.down.circle.fill")
                        .font(.system(size: 26, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 56, height: 56)
                        .background(Circle().fill(LinearGradient(colors: UpdateCard.accent, startPoint: .topLeading, endPoint: .bottomTrailing)))
                        .shadow(color: .black.opacity(0.35), radius: 10, y: 5)
                        .overlay(alignment: .topTrailing) {
                            if updates.hasUpdate {
                                Circle().fill(.red).frame(width: 16, height: 16)
                                    .overlay(Circle().stroke(.white, lineWidth: 2))
                            }
                        }
                }
                .padding(.trailing, 20)
                .padding(.bottom, 28)
                .accessibilityLabel("Updates")
            }
            .overlay {
                if let left = portal.closingIn {
                    InstallingOverlay(seconds: left) { portal.closingIn = nil }
                }
            }
            .sheet(isPresented: $updates.showing) {
                UpdatesView(model: updates) { id in
                    updates.showing = false
                    portal.open(path: "/admin/install/\(id)")
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: .pushToken)) { _ in portal.sendPushToken() }
            .onReceive(NotificationCenter.default.publisher(for: .openRequests)) { _ in portal.open(path: "/admin/requests") }
            .onReceive(NotificationCenter.default.publisher(for: .openUpdates)) { _ in updates.showing = true }
        }
        .onChange(of: phase) { now in
            if now == .active {
                portal.afterInstallQuestion()
                UIApplication.shared.applicationIconBadgeNumber = 0
                Task { await updates.check() }
            }
        }
    }
}

extension Notification.Name {
    static let pushToken = Notification.Name("AppHubPushToken")
    static let openRequests = Notification.Name("AppHubOpenRequests")
    static let openUpdates = Notification.Name("AppHubOpenUpdates")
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
            // An update notification opens the update overview, a request the requests.
            let update = response.notification.request.content.userInfo["update"] != nil
            NotificationCenter.default.post(name: update ? .openUpdates : .openRequests, object: nil)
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

// MARK: - Updates

@MainActor
final class UpdateChecker: ObservableObject {
    struct AppInfo: Decodable, Identifiable, Equatable {
        let id: String
        let name: String
        let version: String
        let build: Int
        let date: Double?
    }

    @Published var apps: [AppInfo] = []
    @Published var showing = false
    @Published var loading = false
    @Published var failed = false

    /// Version and build of this AppHub app.
    let installedVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
    let installedBuild = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0

    /// A newer AppHub than the installed one.
    var hasUpdate: Bool { apps.first { $0.id == "apphub" }.map { $0.build > installedBuild } ?? false }

    /// All apps with their newest version from AppHub.
    func check() async {
        loading = true
        defer { loading = false }
        struct Answer: Decodable { let apps: [AppInfo] }
        guard let (data, response) = try? await URLSession.shared.data(from: apphubOrigin.appendingPathComponent("api/apps")),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let answer = try? JSONDecoder().decode(Answer.self, from: data) else {
            failed = true
            return
        }
        failed = false
        apps = answer.apps
    }
}

/// The update overview: every app with its newest version; AppHub also with the installed one.
struct UpdatesView: View {
    @ObservedObject var model: UpdateChecker
    let install: (String) -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if model.failed {
                        Text("AppHub ist gerade nicht erreichbar.").foregroundStyle(.secondary)
                    }
                    ForEach(model.apps) { app in
                        UpdateCard(app: app, model: model) { install(app.id) }
                    }
                    if model.apps.isEmpty && model.loading { ProgressView().padding(.top, 40) }
                }
                .padding(16)
            }
            .background(Color(red: 0.04, green: 0.05, blue: 0.07).ignoresSafeArea())
            .navigationTitle("Updates")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button { Task { await model.check() } } label: { Image(systemName: "arrow.clockwise") }
                        .disabled(model.loading)
                }
                ToolbarItem(placement: .navigationBarTrailing) { Button("Fertig") { model.showing = false } }
            }
            .task { await model.check() }
        }
        .preferredColorScheme(.dark)
    }
}

struct UpdateCard: View {
    static let accent = [Color(red: 0.23, green: 0.51, blue: 0.96), Color(red: 0.55, green: 0.36, blue: 0.96),
                         Color(red: 0.93, green: 0.28, blue: 0.60)]
    let app: UpdateChecker.AppInfo
    @ObservedObject var model: UpdateChecker
    let install: () -> Void

    private var isSelf: Bool { app.id == "apphub" }
    private var newer: Bool { isSelf && app.build > model.installedBuild }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 14) {
                AsyncImage(url: apphubOrigin.appendingPathComponent("icons/\(app.id).png")) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    RoundedRectangle(cornerRadius: 14).fill(.white.opacity(0.08))
                }
                .frame(width: 56, height: 56)
                .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
                VStack(alignment: .leading, spacing: 3) {
                    Text(app.name).font(.headline)
                    Text("Neueste Version \(app.version) (\(app.build))").font(.subheadline).foregroundStyle(.secondary)
                    if let date = app.date {
                        Text("vom \(Date(timeIntervalSince1970: date / 1000).formatted(date: .abbreviated, time: .shortened))")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
            }
            if isSelf {
                Label(newer ? "Update verfügbar – installiert ist \(model.installedVersion) (\(model.installedBuild))"
                            : "Aktuell – installiert ist \(model.installedVersion) (\(model.installedBuild))",
                      systemImage: newer ? "sparkles" : "checkmark.circle.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(newer ? Color(red: 0.98, green: 0.75, blue: 0.14) : Color(red: 0.29, green: 0.87, blue: 0.5))
            }
            Button(action: install) {
                Text(newer ? "Update installieren" : (isSelf ? "Neu installieren" : "Installieren"))
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .foregroundStyle(.white)
                    .background(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(newer || !isSelf ? AnyShapeStyle(LinearGradient(colors: Self.accent, startPoint: .leading, endPoint: .trailing))
                                                   : AnyShapeStyle(Color.white.opacity(0.1)))
                    )
            }
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(.white.opacity(0.06)))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(.white.opacity(0.08)))
    }
}

// MARK: - Portal

@MainActor
final class PortalModel: NSObject, ObservableObject, WKNavigationDelegate {
    weak var view: WKWebView?
    private var tokenSent = false
    /// An installation was handed to iOS: once its question is answered, AppHub steps aside.
    @Published var installStarted = false
    /// The countdown before AppHub goes to the home screen (nil: not shown).
    @Published var closingIn: Int?

    /// After iOS asked "Installieren?": AppHub goes to the home screen after a short countdown, so
    /// iOS can replace it (an app that stays open is only replaced once it is closed).
    func afterInstallQuestion() {
        guard installStarted else { return }
        installStarted = false
        closingIn = 3
        Task {
            while let left = closingIn, left > 0 {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard closingIn != nil else { return }
                closingIn = left - 1
            }
            guard closingIn != nil else { return }
            closingIn = nil
            // To the home screen like the home button (the app is not ended; iOS replaces it).
            UIApplication.shared.perform(#selector(NSXPCConnection.suspend))
        }
    }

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
            installStarted = true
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

/// "Update wird installiert": shown after the installation question, before AppHub steps aside.
struct InstallingOverlay: View {
    let seconds: Int
    let cancel: () -> Void

    var body: some View {
        ZStack {
            Rectangle().fill(.ultraThinMaterial).ignoresSafeArea()
            VStack(spacing: 18) {
                ZStack {
                    Circle().stroke(.white.opacity(0.15), lineWidth: 6).frame(width: 92, height: 92)
                    Text("\(seconds)").font(.system(size: 40, weight: .bold, design: .rounded))
                }
                Text("Update wird installiert").font(.title2.weight(.bold))
                Text("AppHub schließt sich gleich, damit iOS die neue Version einsetzen kann. Danach findest du AppHub wie gewohnt auf dem Home-Bildschirm.")
                    .font(.subheadline).multilineTextAlignment(.center).foregroundStyle(.secondary)
                    .padding(.horizontal, 28)
                Button("Abbrechen", action: cancel)
                    .font(.body.weight(.semibold))
                    .padding(.horizontal, 26).padding(.vertical, 11)
                    .background(Capsule().fill(.white.opacity(0.14)))
            }
            .foregroundStyle(.white)
        }
        .preferredColorScheme(.dark)
    }
}
