import SwiftUI

// Native Liquid Glass. These calls are only inside `#available(iOS 26.0, *)` and require the iOS 26 SDK (Xcode 26):
// - View.glassEffect(_ glass: Glass = .regular, in shape: some Shape) -> some View
// - Glass.regular.tint(_:).interactive()
// - GlassEffectContainer
// - buttonStyle(.glass)
// Docs: https://developer.apple.com/documentation/swiftui/view/glasseffect(_:in:)
// https://developer.apple.com/documentation/swiftui/applying-liquid-glass-to-custom-views
// iOS 17–25 uses the same layout with solid fills. That is not a blur imitation.
// Project settings stay IPHONEOS_DEPLOYMENT_TARGET = 17.0 and SDKROOT = iphoneos, so the SDK is whichever Xcode opens the project.
// UIDesignRequiresCompatibility is absent, so system bars follow the OS that the iOS 26 SDK targets.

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
        content.scrollContentBackground(.hidden).background(LotColor.paper)
    }
}

struct LotPageFill: ViewModifier {
    func body(content: Content) -> some View {
        content.background(LotColor.paper)
    }
}
