import SwiftUI

struct ShimmerText: View {
    let text: String
    let active: Bool
    var font: Font = .subheadline

    @State private var phase: CGFloat = -0.6

    var body: some View {
        Text(text)
            .font(font)
            .foregroundStyle(.secondary)
            .overlay {
                if active {
                    GeometryReader { proxy in
                        let width = max(proxy.size.width, 40)
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: 0.0),
                                .init(color: Color.primary.opacity(0.55), location: 0.5),
                                .init(color: .clear, location: 1.0),
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                        .frame(width: width * 0.7)
                        .offset(x: phase * width * 1.8)
                    }
                    .mask(
                        Text(text)
                            .font(font)
                    )
                    .allowsHitTesting(false)
                }
            }
            .onAppear {
                if active {
                    startShimmer()
                }
            }
            .onChange(of: active) { _, isActive in
                if isActive {
                    startShimmer()
                } else {
                    phase = -0.6
                }
            }
    }

    private func startShimmer() {
        phase = -0.6
        withAnimation(.linear(duration: 1.35).repeatForever(autoreverses: false)) {
            phase = 1.2
        }
    }
}

struct BlurFadeArrivalModifier: ViewModifier {
    let animateOnAppear: Bool
    @State private var hasAppeared: Bool

    init(animateOnAppear: Bool) {
        self.animateOnAppear = animateOnAppear
        _hasAppeared = State(initialValue: !animateOnAppear)
    }

    func body(content: Content) -> some View {
        content
            .blur(radius: hasAppeared ? 0 : 6)
            .opacity(hasAppeared ? 1 : 0)
            .offset(y: hasAppeared ? 0 : 6)
            .onAppear {
                guard animateOnAppear, !hasAppeared else { return }
                withAnimation(.spring(response: 0.38, dampingFraction: 0.88)) {
                    hasAppeared = true
                }
            }
    }
}

extension View {
    func blurFadeArrival(_ enabled: Bool) -> some View {
        modifier(BlurFadeArrivalModifier(animateOnAppear: enabled))
    }
}

struct ThoughtCardView: View {
    let item: ThoughtItem

    @State private var manualExpanded = false

    private var hasBody: Bool {
        !item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var autoExpanded: Bool {
        item.isLive && hasBody
    }

    private var isExpanded: Bool {
        autoExpanded || manualExpanded
    }

    private var isInteractive: Bool {
        !autoExpanded && hasBody
    }

    private static var collapseAnimation: Animation {
        .spring(response: 0.32, dampingFraction: 0.88)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                guard isInteractive else { return }
                withAnimation(Self.collapseAnimation) {
                    manualExpanded.toggle()
                }
            } label: {
                HStack(spacing: 5) {
                    ShimmerText(
                        text: String(localized: item.isLive ? "conversation.thinking_active" : "conversation.thinking_idle"),
                        active: item.isLive
                    )

                    if isExpanded && isInteractive {
                        Image(systemName: "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.tertiary)
                            .transition(.opacity.combined(with: .scale(scale: 0.85)))
                    }

                    Spacer(minLength: 0)
                }
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!isInteractive)

            if isExpanded && hasBody {
                AssistantMarkdownView(
                    markdown: item.text,
                    isStreaming: item.isLive,
                    tone: .muted
                )
                .equatable()
                .padding(.top, 6)
                .padding(.bottom, 4)
                .transition(.blurReplace)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .blurFadeArrival(item.isNewlyArrived)
        .onChange(of: item.isLive) { wasLive, isNowLive in
            if wasLive && !isNowLive {
                withAnimation(Self.collapseAnimation) {
                    manualExpanded = false
                }
            }
        }
    }
}
