import SwiftUI

@main
struct LotMobileApp: App {
    @StateObject private var session = Session()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(session)
                .onOpenURL { url in
                    session.stagePairLink(url.absoluteString)
                }
        }
    }
}
