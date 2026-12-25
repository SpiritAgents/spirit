import Foundation
import Observation

struct ThreadItem: Identifiable, Hashable, Sendable {
    let id: String
    var title: String
    var workspaceRoot: String?
    var workspaceName: String?
    var modifiedAt: Date
    var pinnedAt: Date?
    var isBusy: Bool
    var isBlocked: Bool

    var isPinned: Bool {
        pinnedAt != nil
    }

    init(
        id: String = UUID().uuidString,
        title: String,
        workspaceRoot: String? = nil,
        workspaceName: String? = nil,
        modifiedAt: Date = .now,
        pinnedAt: Date? = nil,
        isBusy: Bool = false,
        isBlocked: Bool = false
    ) {
        self.id = id
        self.title = title
        self.workspaceRoot = workspaceRoot
        self.workspaceName = workspaceName
        self.modifiedAt = modifiedAt
        self.pinnedAt = pinnedAt
        self.isBusy = isBusy
        self.isBlocked = isBlocked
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

    func matchingThreads(_ query: SearchQuery) -> [ThreadItem] {
        threads.filter {
            query.matches([$0.title, $0.workspaceName ?? "", $0.workspaceRoot ?? ""])
        }.sorted { $0.modifiedAt > $1.modifiedAt }
    }

    var pinnedThreads: [ThreadItem] {
        threads
            .filter(\.isPinned)
            .sorted { lhs, rhs in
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

            let key = (thread.workspaceRoot?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
                .flatMap { $0.isEmpty ? nil : $0 }
                ?? rawWorkspace.lowercased()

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

    func applyRemoteSessions(_ sessions: [MappedRemoteSession]) {
        threads = sessions.map { session in
            ThreadItem(
                id: session.id,
                title: session.title,
                workspaceRoot: session.workspaceRoot,
                workspaceName: session.workspaceName,
                modifiedAt: session.modifiedAt,
                pinnedAt: session.pinnedAt,
                isBusy: session.isBusy,
                isBlocked: session.isBlocked
            )
        }
    }

    func selectThread(_ id: ThreadItem.ID?) {
        selectedThreadID = id
    }

    func togglePin(threadID: ThreadItem.ID, now: Date = .now) {
        guard let index = threads.firstIndex(where: { $0.id == threadID }) else {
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
        threads.removeAll { $0.id == threadID }
        if selectedThreadID == threadID {
            selectedThreadID = nil
        }
    }

    func clear() {
        threads = []
        selectedThreadID = nil
    }
}
