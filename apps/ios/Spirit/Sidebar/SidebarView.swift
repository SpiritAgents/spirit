import SwiftUI

struct SidebarView: View {
    @Bindable var store: ThreadListStore
    var onSelectThread: (ThreadItem.ID) -> Void = { _ in }
    var onNewThread: () -> Void = {}
    var onOpenSettings: () -> Void = {}
    var onTogglePin: (ThreadItem.ID, Bool) -> Void = { _, _ in }
    var onRenameThread: (ThreadItem.ID, String) -> Void = { _, _ in }
    var onDeleteThread: (ThreadItem.ID) -> Void = { _ in }

    @State private var isPinnedExpanded = true
    @State private var collapsedWorkspaceIDs: Set<String> = []
    @State private var isNoWorkspaceExpanded = true
    @State private var renamingThread: ThreadItem?
    @State private var renameDraft = ""

    private static var listAnimation: Animation {
        .spring(response: 0.30, dampingFraction: 0.88)
    }

    var body: some View {
        ScrollView(.vertical, showsIndicators: true) {
            LazyVStack(alignment: .leading, spacing: 18) {
                if !store.pinnedThreads.isEmpty {
                    threadSection(
                        title: Text("sidebar.pinned"),
                        isExpanded: isPinnedExpanded,
                        onToggle: {
                            withAnimation(Self.listAnimation) {
                                isPinnedExpanded.toggle()
                            }
                        },
                        threads: store.pinnedThreads
                    )
                }

                ForEach(store.workspaceGroups) { group in
                    let isExpanded = !collapsedWorkspaceIDs.contains(group.id)
                    threadSection(
                        title: Text(group.name),
                        isExpanded: isExpanded,
                        onToggle: {
                            withAnimation(Self.listAnimation) {
                                if isExpanded {
                                    collapsedWorkspaceIDs.insert(group.id)
                                } else {
                                    collapsedWorkspaceIDs.remove(group.id)
                                }
                            }
                        },
                        threads: group.threads
                    )
                }

                if !store.noWorkspaceThreads.isEmpty {
                    threadSection(
                        title: Text("sidebar.no_workspace"),
                        isExpanded: isNoWorkspaceExpanded,
                        onToggle: {
                            withAnimation(Self.listAnimation) {
                                isNoWorkspaceExpanded.toggle()
                            }
                        },
                        threads: store.noWorkspaceThreads
                    )
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 12)
            .padding(.bottom, 8)
        }
        .safeAreaBar(edge: .bottom, spacing: 0) {
            GlassEffectContainer(spacing: 12) {
                HStack(spacing: 12) {
                    Button(action: onNewThread) {
                        Label {
                            Text("sidebar.new_thread")
                                .font(.body.weight(.medium))
                                .lineLimit(1)
                        } icon: {
                            Image(systemName: "square.and.pencil")
                                .font(.system(size: 16, weight: .medium))
                        }
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 16)
                        .frame(height: 44)
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .capsule)

                    Spacer(minLength: 0)

                    Button(action: onOpenSettings) {
                        Image(systemName: "gearshape")
                            .font(.system(size: 18, weight: .medium))
                            .foregroundStyle(.primary)
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .circle)
                    .accessibilityLabel("settings.title")
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 8)
        }
        .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
        .background(Color(.systemBackground).ignoresSafeArea())
        .alert("sidebar.rename_thread", isPresented: isRenameAlertPresented) {
            TextField("sidebar.rename_thread", text: $renameDraft)
            Button("common.cancel", role: .cancel) {
                renamingThread = nil
            }
            Button("common.save") {
                commitRename()
            }
            .disabled(renameDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    // MARK: - Sections & Rows

    @ViewBuilder
    private func threadSection(
        title: Text,
        isExpanded: Bool,
        onToggle: @escaping () -> Void,
        threads: [ThreadItem]
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Button(action: onToggle) {
                HStack(spacing: 6) {
                    title
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)

                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(isExpanded ? 90 : 0))

                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)

            if isExpanded {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(threads) { thread in
                        threadRow(for: thread)
                    }
                }
                .transition(.opacity)
            }
        }
    }

    private func threadRow(for thread: ThreadItem) -> some View {
        let isSelected = store.selectedThreadID == thread.id
        let rowShape = RoundedRectangle(cornerRadius: 12, style: .continuous)

        return Button {
            store.selectThread(thread.id)
            onSelectThread(thread.id)
        } label: {
            Text(thread.title)
                .font(.body)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background {
                    rowShape
                        .fill(isSelected ? Color(.tertiarySystemFill) : Color.clear)
                }
                .contentShape(rowShape)
        }
        .buttonStyle(.plain)
        .contentShape(.contextMenuPreview, rowShape)
        .contextMenu {
            Button {
                let targetPinned = !thread.isPinned
                withAnimation(Self.listAnimation) {
                    store.togglePin(threadID: thread.id)
                }
                onTogglePin(thread.id, targetPinned)
            } label: {
                Label(
                    thread.isPinned ? "sidebar.unpin_thread" : "sidebar.pin_thread",
                    systemImage: thread.isPinned ? "pin.slash" : "pin"
                )
            }

            Button {
                renameDraft = thread.title
                renamingThread = thread
            } label: {
                Label("sidebar.rename_thread", systemImage: "pencil")
            }

            Divider()

            Button(role: .destructive) {
                withAnimation(Self.listAnimation) {
                    store.deleteThread(threadID: thread.id)
                }
                onDeleteThread(thread.id)
            } label: {
                Label("common.delete", systemImage: "trash")
            }
        }
    }

    // MARK: - Rename Alert

    private var isRenameAlertPresented: Binding<Bool> {
        Binding(
            get: { renamingThread != nil },
            set: { isPresented in
                if !isPresented {
                    renamingThread = nil
                }
            }
        )
    }

    private func commitRename() {
        guard let target = renamingThread else { return }
        let trimmed = renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            renamingThread = nil
            return
        }
        store.renameThread(threadID: target.id, to: trimmed)
        onRenameThread(target.id, trimmed)
        renamingThread = nil
    }
}

#Preview("Light") {
    SidebarView(
        store: ThreadListStore(
            threads: [
                ThreadItem(title: "Project Setup", workspaceName: "Spirit"),
                ThreadItem(title: "Quick Notes", workspaceName: nil),
            ]
        )
    )
    .frame(width: 310)
    .preferredColorScheme(.light)
}

#Preview("Dark") {
    SidebarView(
        store: ThreadListStore(
            threads: [
                ThreadItem(title: "Project Setup", workspaceName: "Spirit"),
                ThreadItem(title: "Quick Notes", workspaceName: nil),
            ]
        )
    )
    .frame(width: 310)
    .preferredColorScheme(.dark)
}
