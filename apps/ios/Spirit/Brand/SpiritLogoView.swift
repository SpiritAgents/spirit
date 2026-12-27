import SwiftUI

/// Outlined Spirit Logo with the square canvas and optical padding of `SpiritLogo` in `packages/brand`.
struct SpiritLogoView: View {
    var width: CGFloat = 72

    var body: some View {
        SpiritMarkShape()
            .stroke(
                .primary,
                style: StrokeStyle(
                    lineWidth: SpiritMarkShape.lineWidth * width / SpiritMarkShape.canvasSize,
                    lineJoin: .round
                )
            )
            .frame(width: width, height: width)
            .accessibilityHidden(true)
    }
}

/// `SPIRIT_MARK_PATH` placed by `LOGO_TRANSFORM` from `packages/brand/src/mark.js`.
private struct SpiritMarkShape: Shape {
    static let canvasSize: CGFloat = 1024
    static let lineWidth: CGFloat = 32

    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: 0, y: 0))
        path.addLine(to: CGPoint(x: 141.409, y: 69.4512))
        path.addLine(to: CGPoint(x: 70.7825, y: 78.2408))
        path.addCurve(
            to: CGPoint(x: 49.3132, y: 93.2737),
            control1: CGPoint(x: 61.5778, y: 79.3863),
            control2: CGPoint(x: 53.5378, y: 85.016)
        )
        path.addLine(to: CGPoint(x: 16.8979, y: 156.635))
        path.closeSubpath()

        let scale = min(rect.width, rect.height) / Self.canvasSize
        return path.applying(
            CGAffineTransform(translationX: rect.minX, y: rect.minY)
                .scaledBy(x: scale, y: scale)
                .translatedBy(x: 270.46, y: 214.688)
                .scaledBy(x: 4.16, y: 4.16)
        )
    }
}

#Preview("Light") {
    SpiritLogoView(width: 112)
        .padding(48)
        .preferredColorScheme(.light)
}

#Preview("Dark") {
    SpiritLogoView(width: 112)
        .padding(48)
        .preferredColorScheme(.dark)
}
