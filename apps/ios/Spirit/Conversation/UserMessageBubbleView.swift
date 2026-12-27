import SwiftUI

struct UserMessageBubbleView: View {
    let item: UserMessageItem

    @State private var hasLanded: Bool

    init(item: UserMessageItem) {
        self.item = item
        _hasLanded = State(initialValue: !item.isNewlySent)
    }

    private var bubbleShape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(
            topLeadingRadius: 18,
            bottomLeadingRadius: 18,
            bottomTrailingRadius: 6,
            topTrailingRadius: 18,
            style: .continuous
        )
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: 0) {
            Spacer(minLength: 48)

            Text(item.text)
                .font(.body)
                .foregroundStyle(.primary)
                .lineSpacing(3)
                .textSelection(.enabled)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(bubbleShape.fill(Color(.secondarySystemFill)))
                .offset(y: hasLanded ? 0 : 78)
                .scaleEffect(hasLanded ? 1 : 0.90, anchor: .bottomTrailing)
                .opacity(hasLanded ? 1 : 0.72)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .onAppear {
            guard item.isNewlySent, !hasLanded else { return }
            withAnimation(.spring(response: 0.44, dampingFraction: 0.84, blendDuration: 0)) {
                hasLanded = true
            }
        }
    }
}

#Preview("Light") {
    VStack(spacing: 16) {
        UserMessageBubbleView(item: UserMessageItem(text: "你好，帮我看看这段代码"))
        UserMessageBubbleView(item: UserMessageItem(text: "这是一个稍微长一点的多行消息气泡示例，用于确认在纯白背景下中性灰气泡与不对称圆角的视觉平衡。"))
    }
    .padding()
    .background(Color(.systemBackground))
    .preferredColorScheme(.light)
}

#Preview("Dark") {
    VStack(spacing: 16) {
        UserMessageBubbleView(item: UserMessageItem(text: "你好，帮我看看这段代码"))
    }
    .padding()
    .background(Color(.systemBackground))
    .preferredColorScheme(.dark)
}
