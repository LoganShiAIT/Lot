import SwiftUI

// Native Liquid Glass, only when this target is compiled with the iOS 26 SDK (Xcode 26).
// `glassEffect(_:in:)` and `buttonStyle(.glass)` are not in older SDKs, so Xcode 16 cannot build this file.
// Docs: https://developer.apple.com/documentation/swiftui/view/glasseffect(_:in:)
// On iOS 17–25 the same controls stay solid. That fallback is not a blur or a fake glass material.
// The project does not set UIDesignRequiresCompatibility, so system bars keep the OS design when linked against the iOS 26 SDK.

extension View {
    @ViewBuilder
    func lotGlassCapsule(attention: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            if attention {
                self.glassEffect(.regular.tint(LotColor.overdue).interactive(), in: Capsule())
            } else {
                self.glassEffect(.regular.interactive(), in: Capsule())
            }
        } else if attention {
            self.background(LotColor.demo, in: Capsule())
        } else {
            self.background(LotColor.paper, in: Capsule())
        }
    }

    @ViewBuilder
    func lotGlassButton() -> some View {
        if #available(iOS 26.0, *) {
            self.buttonStyle(.glass)
        } else {
            self.buttonStyle(.bordered)
        }
    }
}

struct LotFormChrome: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
        } else {
            content.scrollContentBackground(.hidden).background(LotColor.paper)
        }
    }
}

struct LotPageFill: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
        } else {
            content.background(LotColor.paper)
        }
    }
}
