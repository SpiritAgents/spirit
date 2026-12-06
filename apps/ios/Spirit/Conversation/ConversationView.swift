import SwiftUI

struct ConversationView: View {
    var body: some View {
        ScrollView(.vertical, showsIndicators: true) {
            Color.clear
                .frame(maxWidth: .infinity)
                .frame(height: 1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemBackground).ignoresSafeArea())
    }
}

#Preview("Light") {
    ConversationView()
        .preferredColorScheme(.light)
}

#Preview("Dark") {
    ConversationView()
        .preferredColorScheme(.dark)
}
