import SwiftUI
import UIKit

struct SidebarDrawerContainer<Sidebar: View, Content: View>: View {
    private enum DragAxis {
        case horizontal
        case vertical
    }

    @Binding var isOpen: Bool
    @ViewBuilder let sidebar: () -> Sidebar
    @ViewBuilder let content: () -> Content

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.colorScheme) private var colorScheme

    @State private var containerWidth: CGFloat = 393
    @State private var dragTranslation: CGFloat = 0
    @State private var dragAxis: DragAxis?
    @State private var openHapticTrigger = 0

    private static var drawerSpring: Animation {
        .spring(response: 0.34, dampingFraction: 0.88, blendDuration: 0)
    }

    var body: some View {
        Group {
            if horizontalSizeClass == .regular {
                regularLayout
            } else {
                compactLayout
            }
        }
        .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.width
        } action: { newWidth in
            if newWidth > 0 {
                containerWidth = newWidth
            }
        }
        .onChange(of: isOpen) { _, newValue in
            if newValue && horizontalSizeClass == .compact {
                dismissKeyboard()
                openHapticTrigger += 1
            }
        }
        .sensoryFeedback(.impact(weight: .light, intensity: 0.85), trigger: openHapticTrigger)
    }

    // MARK: - Compact (iPhone) Drawer Layout

    private var compactLayout: some View {
        let drawerWidth = min(containerWidth * 0.82, 320)
        let offsetX = currentCompactOffset(drawerWidth: drawerWidth)
        let openProgress = drawerWidth > 0 ? offsetX / drawerWidth : 0
        let cardShape = ConcentricRectangle(corners: .concentric(minimum: .fixed(28)), isUniform: true)

        return ZStack(alignment: .leading) {
            sidebar()
                .frame(width: drawerWidth)
                .frame(maxHeight: .infinity, alignment: .topLeading)
                .offset(x: -drawerWidth * 0.18 * (1 - openProgress))
                .allowsHitTesting(isOpen)
                .accessibilityHidden(!isOpen)

            ZStack {
                content()
                    .allowsHitTesting(!isOpen && dragAxis != .horizontal)

                Color.black
                    .ignoresSafeArea()
                    .opacity((colorScheme == .dark ? 0.36 : 0.18) * openProgress)
                    .contentShape(Rectangle())
                    .allowsHitTesting(isOpen)
                    .onTapGesture {
                        closeDrawer()
                    }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(.systemBackground).ignoresSafeArea())
            .mask {
                cardShape.ignoresSafeArea()
            }
            .overlay {
                cardShape
                    .stroke(
                        Color.primary.opacity(colorScheme == .dark ? 0.14 : 0.06),
                        lineWidth: 1
                    )
                    .opacity(openProgress)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            }
            .background {
                ZStack {
                    cardShape
                        .fill(Color(.systemBackground))
                        .shadow(
                            color: .black.opacity(colorScheme == .dark ? 0.45 : 0.12),
                            radius: 18,
                            x: -4,
                            y: 0
                        )
                        .opacity(openProgress)

                    cardShape
                        .fill(Color(.systemBackground))
                }
                .ignoresSafeArea()
            }
            .offset(x: offsetX)
        }
        .background(Color(.systemBackground).ignoresSafeArea())
        .simultaneousGesture(compactDragGesture(drawerWidth: drawerWidth))
    }

    // MARK: - Regular (iPad) Side-by-Side Layout

    private var regularLayout: some View {
        let sidebarWidth: CGFloat = 300

        return HStack(spacing: 0) {
            if isOpen {
                sidebar()
                    .frame(width: sidebarWidth)
                    .frame(maxHeight: .infinity, alignment: .topLeading)
                    .overlay(alignment: .trailing) {
                        Rectangle()
                            .fill(Color(.separator).opacity(0.35))
                            .frame(width: 0.5)
                            .ignoresSafeArea()
                    }
                    .transition(.move(edge: .leading))
            }

            content()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(.systemBackground).ignoresSafeArea())
        .animation(Self.drawerSpring, value: isOpen)
    }

    // MARK: - Gesture & Helpers

    private func currentCompactOffset(drawerWidth: CGFloat) -> CGFloat {
        let base: CGFloat = isOpen ? drawerWidth : 0
        return min(max(base + dragTranslation, 0), drawerWidth)
    }

    private func compactDragGesture(drawerWidth: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12, coordinateSpace: .global)
            .onChanged { value in
                let dx = value.translation.width
                let dy = value.translation.height

                if dragAxis == nil {
                    if abs(dx) > abs(dy) * 1.25 {
                        if (!isOpen && dx > 0) || (isOpen && dx < 0) {
                            dragAxis = .horizontal
                            if !isOpen {
                                dismissKeyboard()
                            }
                        } else {
                            dragAxis = .vertical
                        }
                    } else if abs(dy) >= abs(dx) * 1.25 {
                        dragAxis = .vertical
                    }
                }

                guard dragAxis == .horizontal else { return }

                if isOpen {
                    dragTranslation = min(max(dx, -drawerWidth), 0)
                } else {
                    dragTranslation = min(max(dx, 0), drawerWidth)
                }
            }
            .onEnded { value in
                defer { dragAxis = nil }
                guard dragAxis == .horizontal else {
                    dragTranslation = 0
                    return
                }

                let base: CGFloat = isOpen ? drawerWidth : 0
                let projectedOffset = min(
                    max(base + value.predictedEndTranslation.width, 0),
                    drawerWidth
                )
                let shouldOpen = projectedOffset > drawerWidth * 0.42

                withAnimation(Self.drawerSpring) {
                    isOpen = shouldOpen
                    dragTranslation = 0
                }
            }
    }

    private func closeDrawer() {
        withAnimation(Self.drawerSpring) {
            isOpen = false
            dragTranslation = 0
        }
    }

    private func dismissKeyboard() {
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder),
            to: nil,
            from: nil,
            for: nil
        )
    }
}
