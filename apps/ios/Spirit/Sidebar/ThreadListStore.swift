import Foundation
import Observation

struct ThreadItem: Identifiable, Hashable, Sendable {
    let id: UUID
    var title: String
    var workspaceName: String?
    var modifiedAt: Date
    var pinnedAt: Date?
    var isAlwaysPinned: Bool

    var isPinned: Bool {
        isAlwaysPinned || pinnedAt != nil
    }

    init(
        id: UUID = UUID(),
        title: String,
        workspaceName: String? = nil,
        modifiedAt: Date = .now,
        pinnedAt: Date? = nil,
        isAlwaysPinned: Bool = false
    ) {
        self.id = id
        self.title = title
        self.workspaceName = workspaceName
        self.modifiedAt = modifiedAt
        self.pinnedAt = pinnedAt
        self.isAlwaysPinned = isAlwaysPinned
    }
}

struct WorkspaceThreadGroup: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let threads: [ThreadItem]
}

@Observable
@MainActor
final class ThreadListStore {
    var threads: [ThreadItem]
    var selectedThreadID: ThreadItem.ID?

    init(threads: [ThreadItem] = [], selectedThreadID: ThreadItem.ID? = nil) {
        self.threads = threads
        self.selectedThreadID = selectedThreadID
    }

    var pinnedThreads: [ThreadItem] {
        threads
            .filter(\.isPinned)
            .sorted { lhs, rhs in
                if lhs.isAlwaysPinned != rhs.isAlwaysPinned {
                    return lhs.isAlwaysPinned
                }
                let lhsPinned = lhs.pinnedAt ?? .distantPast
                let rhsPinned = rhs.pinnedAt ?? .distantPast
                if lhsPinned != rhsPinned {
                    return lhsPinned > rhsPinned
                }
                return lhs.modifiedAt > rhs.modifiedAt
            }
    }

    var workspaceGroups: [WorkspaceThreadGroup] {
        var grouped: [String: (name: String, threads: [ThreadItem], latestModified: Date)] = [:]

        for thread in threads where !thread.isPinned {
            guard let rawWorkspace = thread.workspaceName?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !rawWorkspace.isEmpty
            else {
                continue
            }

            let key = rawWorkspace.lowercased()
            if var existing = grouped[key] {
                existing.threads.append(thread)
                if thread.modifiedAt > existing.latestModified {
                    existing.latestModified = thread.modifiedAt
                }
                grouped[key] = existing
            } else {
                grouped[key] = (name: rawWorkspace, threads: [thread], latestModified: thread.modifiedAt)
            }
        }

        return grouped
            .map { key, value in
                let sortedThreads = value.threads.sorted { $0.modifiedAt > $1.modifiedAt }
                return (
                    latestModified: value.latestModified,
                    group: WorkspaceThreadGroup(id: key, name: value.name, threads: sortedThreads)
                )
            }
            .sorted { $0.latestModified > $1.latestModified }
            .map(\.group)
    }

    var noWorkspaceThreads: [ThreadItem] {
        threads
            .filter { thread in
                guard !thread.isPinned else { return false }
                let trimmed = thread.workspaceName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                return trimmed.isEmpty
            }
            .sorted { $0.modifiedAt > $1.modifiedAt }
    }

    var selectedThread: ThreadItem? {
        guard let selectedThreadID else { return nil }
        return threads.first { $0.id == selectedThreadID }
    }

    func selectThread(_ id: ThreadItem.ID) {
        selectedThreadID = id
    }

    func togglePin(threadID: ThreadItem.ID, now: Date = .now) {
        guard let index = threads.firstIndex(where: { $0.id == threadID }),
              !threads[index].isAlwaysPinned
        else {
            return
        }
        threads[index].pinnedAt = threads[index].isPinned ? nil : now
    }

    func renameThread(threadID: ThreadItem.ID, to newTitle: String) {
        let trimmed = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let index = threads.firstIndex(where: { $0.id == threadID })
        else {
            return
        }
        threads[index].title = trimmed
    }

    func deleteThread(threadID: ThreadItem.ID) {
        guard let target = threads.first(where: { $0.id == threadID }),
              !target.isAlwaysPinned
        else {
            return
        }
        threads.removeAll { $0.id == threadID }
        if selectedThreadID == threadID {
            selectedThreadID = nil
        }
    }

    static func previewSample() -> ThreadListStore {
        let now = Date()
        func minutesAgo(_ minutes: Double) -> Date {
            now.addingTimeInterval(-minutes * 60)
        }

        let showcaseThread = ThreadItem(
            id: ConversationStore.showcaseThreadID,
            title: String(localized: "sidebar.tool_cards_showcase"),
            workspaceName: "Spirit",
            modifiedAt: now,
            pinnedAt: now,
            isAlwaysPinned: true
        )

        let items: [ThreadItem] = [
            showcaseThread,
            ThreadItem(title: "iOS Remote Control", workspaceName: "Spirit", modifiedAt: minutesAgo(3)),
            ThreadItem(title: "Code Mode Implementation", workspaceName: "Spirit", modifiedAt: minutesAgo(18)),
            ThreadItem(title: "Liquid Glass Composer Polish", workspaceName: "Spirit", modifiedAt: minutesAgo(42)),
            ThreadItem(title: "Sidebar Drawer Gesture Physics", workspaceName: "Spirit", modifiedAt: minutesAgo(95)),
            ThreadItem(title: "BCP 47 Locale Migration", workspaceName: "Spirit", modifiedAt: minutesAgo(160)),
            ThreadItem(title: "Session Persistence Architecture", workspaceName: "Spirit", modifiedAt: minutesAgo(280)),
            ThreadItem(title: "Extension Host Lifecycle Audit", workspaceName: "Spirit", modifiedAt: minutesAgo(410)),
            ThreadItem(title: "Landing Page Copy Review", workspaceName: "Spirit Site", modifiedAt: minutesAgo(55)),
            ThreadItem(title: "Release Notes Drafting", workspaceName: "Spirit Site", modifiedAt: minutesAgo(190)),
            ThreadItem(title: "Docs Search Indexing", workspaceName: "Spirit Site", modifiedAt: minutesAgo(520)),
            ThreadItem(title: "Monochrome Color Tokens", workspaceName: "Design System", modifiedAt: minutesAgo(125)),
            ThreadItem(title: "Icon Stroke Width Audit", workspaceName: "Design System", modifiedAt: minutesAgo(340)),
            ThreadItem(title: "Dynamic Type Spacing Check", workspaceName: "Design System", modifiedAt: minutesAgo(610)),
            ThreadItem(title: "Quick Swift Concurrency Notes", workspaceName: nil, modifiedAt: minutesAgo(25)),
            ThreadItem(title: "Keyboard Avoidance Checklist", workspaceName: nil, modifiedAt: minutesAgo(140)),
            ThreadItem(title: "Weekly Reading Summary", workspaceName: nil, modifiedAt: minutesAgo(380)),
            ThreadItem(title: "API Contract Scratchpad", workspaceName: nil, modifiedAt: minutesAgo(740)),
            ThreadItem(title: "Weekend Travel Packing List", workspaceName: nil, modifiedAt: minutesAgo(1200)),
        ]

        return ThreadListStore(threads: items, selectedThreadID: nil)
    }
}
