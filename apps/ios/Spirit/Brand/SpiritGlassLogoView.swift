import SwiftUI

/// Static Spirit glass cursor mark matching `SpiritGlassLogo` in `packages/brand` and
/// `packages/web/src/components/launch-splash.tsx`, including light and dark palettes,
/// without the launch shimmer animation.
struct SpiritGlassLogoView: View {
    @Environment(\.colorScheme) private var colorScheme

    var width: CGFloat = 72

    private static let viewBoxSize = CGSize(width: 142, height: 157)
    // Area centroid pulled 50% toward bbox center, matching packages/brand/assets/logo-dark.svg.
    private static let opticalCenterOffsetXRatio: CGFloat = ((141.409 / 2.0) - 45.13) * 0.5 / 142.0

    var opticallyCentered: Bool = false

    private var height: CGFloat {
        width * (Self.viewBoxSize.height / Self.viewBoxSize.width)
    }

    private var scale: CGFloat {
        width / Self.viewBoxSize.width
    }

    private var horizontalOpticalOffset: CGFloat {
        opticallyCentered ? width * Self.opticalCenterOffsetXRatio : 0
    }

    private var palette: Palette {
        colorScheme == .dark ? .dark : .light
    }

    var body: some View {
        let shape = SpiritGlassLogoShape()
        let currentPalette = palette

        ZStack {
            shape
                .fill(
                    LinearGradient(
                        stops: [
                            .init(color: currentPalette.fillStrong, location: 0.0),
                            .init(color: currentPalette.fillMid, location: 0.40),
                            .init(color: currentPalette.fillTail, location: 1.0),
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )

            shape
                .fill(
                    LinearGradient(
                        stops: [
                            .init(color: currentPalette.innerStrong, location: 0.0),
                            .init(color: .clear, location: 0.45),
                            .init(color: currentPalette.innerTail, location: 1.0),
                        ],
                        startPoint: .topTrailing,
                        endPoint: .bottomLeading
                    )
                )

            shape
                .stroke(
                    LinearGradient(
                        stops: [
                            .init(color: currentPalette.fresnelA, location: 0.0),
                            .init(color: currentPalette.fresnelB, location: 0.25),
                            .init(color: currentPalette.fresnelC, location: 0.55),
                            .init(color: currentPalette.fresnelD, location: 1.0),
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    style: StrokeStyle(lineWidth: 3 * scale, lineJoin: .round)
                )
                .opacity(0.18)
                .blur(radius: 4 * scale)

            shape
                .stroke(
                    currentPalette.strokeMain,
                    style: StrokeStyle(lineWidth: 0.5 * scale, lineJoin: .round)
                )

            shape
                .stroke(
                    currentPalette.strokeSoft,
                    style: StrokeStyle(lineWidth: 1.5 * scale, lineJoin: .round)
                )
                .blur(radius: 1.5 * scale)
                .opacity(0.5)
        }
        .frame(width: width, height: height)
        .offset(x: horizontalOpticalOffset)
        .accessibilityHidden(true)
    }
}

private struct SpiritGlassLogoShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 142.0
        let sy = rect.height / 157.0

        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }

        // Canonical glyph path from packages/brand/src/constants.js.
        var path = Path()
        path.move(to: point(0, 0))
        path.addLine(to: point(141.409, 69.4512))
        path.addLine(to: point(70.7825, 78.2408))
        path.addCurve(
            to: point(49.3132, 93.2737),
            control1: point(61.5778, 79.3863),
            control2: point(53.5378, 85.016)
        )
        path.addLine(to: point(16.8979, 156.635))
        path.closeSubpath()
        return path
    }
}

private extension SpiritGlassLogoView {
    struct Palette {
        let fillStrong: Color
        let fillMid: Color
        let fillTail: Color
        let innerStrong: Color
        let innerTail: Color
        let fresnelA: Color
        let fresnelB: Color
        let fresnelC: Color
        let fresnelD: Color
        let strokeMain: Color
        let strokeSoft: Color

        static let light = Palette(
            fillStrong: rgba(31, 31, 31, 0.06),
            fillMid: rgba(31, 31, 31, 0.025),
            fillTail: rgba(31, 31, 31, 0.01),
            innerStrong: rgba(255, 255, 255, 0.28),
            innerTail: rgba(31, 31, 31, 0.018),
            fresnelA: rgba(31, 31, 31, 0.12),
            fresnelB: rgba(31, 31, 31, 0.055),
            fresnelC: rgba(31, 31, 31, 0.045),
            fresnelD: rgba(31, 31, 31, 0.1),
            strokeMain: rgba(31, 31, 31, 0.34),
            strokeSoft: rgba(31, 31, 31, 0.1)
        )

        static let dark = Palette(
            fillStrong: rgba(255, 255, 255, 0.16),
            fillMid: rgba(255, 255, 255, 0.04),
            fillTail: rgba(220, 230, 255, 0.02),
            innerStrong: rgba(255, 255, 255, 0.06),
            innerTail: rgba(200, 220, 255, 0.03),
            fresnelA: rgba(190, 215, 255, 0.35),
            fresnelB: rgba(255, 200, 200, 0.1),
            fresnelC: rgba(200, 255, 215, 0.1),
            fresnelD: rgba(215, 200, 255, 0.25),
            strokeMain: rgba(255, 255, 255, 0.65),
            strokeSoft: rgba(255, 255, 255, 0.2)
        )

        private static func rgba(_ red: Double, _ green: Double, _ blue: Double, _ opacity: Double) -> Color {
            Color(.sRGB, red: red / 255.0, green: green / 255.0, blue: blue / 255.0, opacity: opacity)
        }
    }
}

#Preview("Light") {
    SpiritGlassLogoView()
        .padding(48)
        .preferredColorScheme(.light)
}

#Preview("Dark") {
    SpiritGlassLogoView()
        .padding(48)
        .preferredColorScheme(.dark)
}
