import SwiftUI
import UIKit

enum ConversationWorkspaceBarState {
    static func resolveLabel(
        isThreadEmpty: Bool,
        isComposerFocused: Bool,
        workspaceName: String?,
        bundle: Bundle = .main
    ) -> String? {
        guard isThreadEmpty, isComposerFocused else { return nil }
        if let trimmed = workspaceName?.trimmingCharacters(in: .whitespacesAndNewlines),
           !trimmed.isEmpty
        {
            return trimmed
        }
        return bundle.localizedString(forKey: "sidebar.no_workspace", value: nil, table: nil)
    }
}

struct ConversationComposerView: View {
    @Binding var text: String
    var prediction: RemoteComposerPrediction?
    var canSubmit = true
    var canSwitchModel = true
    var isReadOnly = false
    var directMedia: GeneratedMediaKind?
    var modelName: String = ""
    var isStreaming: Bool = false
    var isEmptyThread: Bool = false
    var workspaceName: String? = nil
    var focusTrigger: Int = 0
    var onAdd: () -> Void = {}
    var onSelectModel: () -> Void = {}
    var onSend: () -> Void = {}
    var onAbort: () -> Void = {}

    @State private var isInputFocused = false

    private var placeholder: String {
        if isReadOnly { return String(localized: "composer.read_only") }
        switch directMedia {
        case .image: return String(localized: "composer.generate_image")
        case .video: return String(localized: "composer.generate_video")
        case nil:
            return isEmptyThread
                ? String(localized: "composer.placeholder_empty_session")
                : String(localized: "composer.follow_up")
        }
    }

    private var isExpanded: Bool {
        isInputFocused || !text.isEmpty || prediction != nil
    }

    private var focusedWorkspaceLabel: String? {
        ConversationWorkspaceBarState.resolveLabel(
            isThreadEmpty: isEmptyThread,
            isComposerFocused: isInputFocused,
            workspaceName: workspaceName
        )
    }

    private static var morphAnimation: Animation {
        .spring(response: 0.34, dampingFraction: 0.86, blendDuration: 0)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let focusedWorkspaceLabel {
                HStack(spacing: 6) {
                    Image(systemName: "laptopcomputer")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)

                    Text(focusedWorkspaceLabel)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)

                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 2)
                .allowsHitTesting(false)
                .transition(.blurReplace.combined(with: .move(edge: .bottom)))
            }

            InteractiveGlassContainer(maximumCornerRadius: 24) {
                ComposerContentView(
                    text: $text,
                    prediction: prediction,
                    placeholder: placeholder,
                    canSubmit: canSubmit,
                    canSwitchModel: canSwitchModel,
                    isReadOnly: isReadOnly,
                    modelName: modelName,
                    isStreaming: isStreaming,
                    focusTrigger: focusTrigger,
                    isExpanded: isExpanded,
                    onFocusChange: { focused in
                        withAnimation(Self.morphAnimation) {
                            isInputFocused = focused
                        }
                    },
                    onAdd: onAdd,
                    onSelectModel: onSelectModel,
                    onSend: onSend,
                    onAbort: onAbort
                )
            }
        }
        .animation(Self.morphAnimation, value: isExpanded)
        .animation(Self.morphAnimation, value: focusedWorkspaceLabel)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
    }
}

private struct ComposerContentView: View {
    @Binding var text: String
    let prediction: RemoteComposerPrediction?
    let placeholder: String
    let canSubmit: Bool
    let canSwitchModel: Bool
    let isReadOnly: Bool
    let modelName: String
    let isStreaming: Bool
    let focusTrigger: Int
    let isExpanded: Bool
    let onFocusChange: (Bool) -> Void
    let onAdd: () -> Void
    let onSelectModel: () -> Void
    let onSend: () -> Void
    let onAbort: () -> Void

    private var canSend: Bool {
        canSubmit && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var isActionEnabled: Bool {
        isStreaming || canSend
    }

    private static var morphAnimation: Animation {
        .spring(response: 0.34, dampingFraction: 0.86, blendDuration: 0)
    }

    var body: some View {
        ComposerLayout(isExpanded: isExpanded) {
            Button(action: onAdd) {
                Image(systemName: "plus")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(.primary)
                    .frame(width: 34, height: 34)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .disabled(isReadOnly)
            .accessibilityLabel("composer.add")

            ComposerInput(
                text: $text,
                prediction: prediction,
                placeholder: placeholder,
                isEditable: !isReadOnly,
                focusTrigger: focusTrigger,
                onFocusChange: onFocusChange
            )

            Button(action: onSelectModel) {
                Text(modelName)
                    .font(.subheadline)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .padding(.horizontal, 4)
                    .frame(height: 34)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .tint(.primary)
            .blur(radius: isExpanded ? 0 : 10)
            .opacity(isExpanded ? 1 : 0)
            .scaleEffect(isExpanded ? 1 : 0.82, anchor: .leading)
            .animation(
                isExpanded
                    ? Self.morphAnimation
                    : .easeOut(duration: 0.18),
                value: isExpanded
            )
            .disabled(!canSwitchModel)
            .allowsHitTesting(isExpanded)
            .accessibilityHidden(!isExpanded)

            Button(action: handlePrimaryAction) {
                Image(systemName: isStreaming ? "stop.fill" : "arrow.up")
                    .font(.system(size: isStreaming ? 11 : 15, weight: isStreaming ? .bold : .semibold))
                    .foregroundStyle(isActionEnabled ? Color.primaryForeground : Color.secondary.opacity(0.65))
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 34, height: 34)
                    .background(
                        Circle()
                            .fill(isActionEnabled ? Color.accentColor : Color.primary.opacity(0.10))
                    )
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .disabled(!isActionEnabled)
            .animation(.easeInOut(duration: 0.16), value: isActionEnabled)
            .animation(.easeInOut(duration: 0.16), value: isStreaming)
            .accessibilityLabel(isStreaming ? "composer.abort" : "composer.send")
        }
        .padding(.leading, 8)
        .padding(.trailing, 7)
        .padding(.vertical, 7)
        .animation(Self.morphAnimation, value: isExpanded)
    }

    private func handlePrimaryAction() {
        if isStreaming {
            onAbort()
            return
        }
        guard canSend else { return }
        onSend()
    }
}

/// Hosts SwiftUI content inside a native UIKit `UIVisualEffectView` backed by an interactive
/// `UIGlassEffect` so the glass touch-illumination lifecycle runs directly in UIKit, independent
/// of SwiftUI's height/layout morph transactions.
private struct InteractiveGlassContainer<Content: View>: UIViewControllerRepresentable {
    let maximumCornerRadius: CGFloat
    @ViewBuilder let content: () -> Content

    func makeUIViewController(context: Context) -> GlassHostingController<Content> {
        GlassHostingController(
            rootView: content(),
            maximumCornerRadius: maximumCornerRadius
        )
    }

    func updateUIViewController(_ uiViewController: GlassHostingController<Content>, context: Context) {
        uiViewController.hostingController.rootView = content()
    }

    func sizeThatFits(
        _ proposal: ProposedViewSize,
        uiViewController: GlassHostingController<Content>,
        context: Context
    ) -> CGSize? {
        let targetWidth = proposal.width ?? UIView.noIntrinsicMetric
        let measured = uiViewController.hostingController.sizeThatFits(
            in: CGSize(width: targetWidth, height: UIView.layoutFittingExpandedSize.height)
        )
        return CGSize(width: proposal.width ?? measured.width, height: measured.height)
    }
}

private final class GlassHostingController<Content: View>: UIViewController {
    let effectView: UIVisualEffectView
    let hostingController: UIHostingController<Content>

    init(rootView: Content, maximumCornerRadius: CGFloat) {
        let glassEffect = UIGlassEffect(style: .regular)
        glassEffect.isInteractive = true
        self.effectView = UIVisualEffectView(effect: glassEffect)
        self.effectView.cornerConfiguration = .capsule(maximumRadius: maximumCornerRadius)

        self.hostingController = UIHostingController(rootView: rootView)
        self.hostingController.sizingOptions = .intrinsicContentSize
        self.hostingController.safeAreaRegions = []

        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear

        effectView.frame = view.bounds
        effectView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(effectView)

        addChild(hostingController)
        hostingController.view.backgroundColor = .clear
        hostingController.view.frame = effectView.contentView.bounds
        hostingController.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        effectView.contentView.addSubview(hostingController.view)
        hostingController.didMove(toParent: self)
    }
}

private struct ComposerLayout: Layout {
    var isExpanded: Bool

    private let horizontalSpacing: CGFloat = 8
    private let verticalSpacing: CGFloat = 10
    private let expandedTopInset: CGFloat = 4
    private let expandedTextHorizontalInset: CGFloat = 6
    private let minExpandedTextHeight: CGFloat = 32

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        guard subviews.count == 4 else { return .zero }

        let totalWidth = proposal.width ?? 320
        let plusSize = subviews[0].sizeThatFits(.unspecified)
        let sendSize = subviews[3].sizeThatFits(.unspecified)

        if isExpanded {
            let textWidth = max(0, totalWidth - expandedTextHorizontalInset * 2)
            let measuredTextSize = subviews[1].sizeThatFits(ProposedViewSize(width: textWidth, height: nil))
            let textHeight = max(minExpandedTextHeight, measuredTextSize.height)
            let modelMaxWidth = max(0, totalWidth - plusSize.width - sendSize.width - horizontalSpacing * 2)
            let modelSize = subviews[2].sizeThatFits(ProposedViewSize(width: modelMaxWidth, height: plusSize.height))
            let bottomRowHeight = max(plusSize.height, modelSize.height, sendSize.height)
            let totalHeight = expandedTopInset + textHeight + verticalSpacing + bottomRowHeight
            return CGSize(width: totalWidth, height: totalHeight)
        } else {
            let textWidth = max(0, totalWidth - plusSize.width - sendSize.width - horizontalSpacing * 2)
            let textSize = subviews[1].sizeThatFits(ProposedViewSize(width: textWidth, height: nil))
            let totalHeight = max(plusSize.height, sendSize.height, textSize.height)
            return CGSize(width: totalWidth, height: totalHeight)
        }
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        guard subviews.count == 4 else { return }

        let plusSize = subviews[0].sizeThatFits(.unspecified)
        let sendSize = subviews[3].sizeThatFits(.unspecified)
        let modelMaxWidth = max(0, bounds.width - plusSize.width - sendSize.width - horizontalSpacing * 2)
        let modelSize = subviews[2].sizeThatFits(ProposedViewSize(width: modelMaxWidth, height: plusSize.height))
        let clampedModelSize = CGSize(width: min(modelSize.width, modelMaxWidth), height: modelSize.height)

        if isExpanded {
            let textWidth = max(0, bounds.width - expandedTextHorizontalInset * 2)
            let measuredTextSize = subviews[1].sizeThatFits(ProposedViewSize(width: textWidth, height: nil))
            let textHeight = max(minExpandedTextHeight, measuredTextSize.height)

            subviews[1].place(
                at: CGPoint(x: bounds.minX + expandedTextHorizontalInset, y: bounds.minY + expandedTopInset),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: textWidth, height: textHeight)
            )

            let bottomRowHeight = max(plusSize.height, clampedModelSize.height, sendSize.height)
            let bottomRowMidY = bounds.maxY - bottomRowHeight / 2

            subviews[0].place(
                at: CGPoint(x: bounds.minX, y: bottomRowMidY),
                anchor: .leading,
                proposal: ProposedViewSize(plusSize)
            )

            subviews[2].place(
                at: CGPoint(x: bounds.minX + plusSize.width + horizontalSpacing, y: bottomRowMidY),
                anchor: .leading,
                proposal: ProposedViewSize(clampedModelSize)
            )

            subviews[3].place(
                at: CGPoint(x: bounds.maxX, y: bottomRowMidY),
                anchor: .trailing,
                proposal: ProposedViewSize(sendSize)
            )
        } else {
            let midY = bounds.midY
            let textX = bounds.minX + plusSize.width + horizontalSpacing
            let textWidth = max(0, bounds.width - plusSize.width - sendSize.width - horizontalSpacing * 2)
            let textSize = subviews[1].sizeThatFits(ProposedViewSize(width: textWidth, height: nil))

            subviews[0].place(
                at: CGPoint(x: bounds.minX, y: midY),
                anchor: .leading,
                proposal: ProposedViewSize(plusSize)
            )

            subviews[1].place(
                at: CGPoint(x: textX, y: midY),
                anchor: .leading,
                proposal: ProposedViewSize(width: textWidth, height: textSize.height)
            )

            subviews[2].place(
                at: CGPoint(x: textX, y: midY),
                anchor: .leading,
                proposal: ProposedViewSize(clampedModelSize)
            )

            subviews[3].place(
                at: CGPoint(x: bounds.maxX, y: midY),
                anchor: .trailing,
                proposal: ProposedViewSize(sendSize)
            )
        }
    }
}

#Preview("Light") {
    @Previewable @State var draft = ""
    VStack {
        Spacer()
        ConversationComposerView(text: $draft)
    }
    .background(Color(.systemBackground).ignoresSafeArea())
    .preferredColorScheme(.light)
}

#Preview("Dark") {
    @Previewable @State var draft = ""
    VStack {
        Spacer()
        ConversationComposerView(text: $draft)
    }
    .background(Color(.systemBackground).ignoresSafeArea())
    .preferredColorScheme(.dark)
}
