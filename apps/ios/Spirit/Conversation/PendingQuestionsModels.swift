import Foundation

struct QuestionOptionItem: Identifiable, Equatable, Sendable {
    let id: String
    let label: String
    let summary: String?

    init(id: String, label: String, summary: String? = nil) {
        self.id = id
        self.label = label
        self.summary = summary
    }
}

struct PendingQuestionItem: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let allowMultiple: Bool
    let options: [QuestionOptionItem]
}

struct PendingQuestionsRequest: Identifiable, Equatable, Sendable {
    let id: UUID
    let title: String
    let questions: [PendingQuestionItem]

    init(id: UUID = UUID(), title: String, questions: [PendingQuestionItem]) {
        self.id = id
        self.title = title
        self.questions = questions
    }

    /// Demo trigger: matches only the keyword `"question"` (case-insensitive).
    static func matchesDemoKeyword(in rawText: String) -> Bool {
        let normalized = rawText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return false }
        return normalized.contains("question")
    }

    static func demoSample() -> PendingQuestionsRequest {
        PendingQuestionsRequest(
            title: "Conversation Setup",
            questions: [
                PendingQuestionItem(
                    id: "demo-timeline-density",
                    title: "How should the mobile conversation timeline feel?",
                    allowMultiple: false,
                    options: [
                        QuestionOptionItem(
                            id: "cozy",
                            label: "Cozy",
                            summary: "Balanced spacing with smooth blur-fade card transitions."
                        ),
                        QuestionOptionItem(
                            id: "compact",
                            label: "Compact",
                            summary: "Tighter vertical rhythm so more messages fit on screen."
                        ),
                        QuestionOptionItem(
                            id: "focused",
                            label: "Focused",
                            summary: "Keep tool details tucked away until explicitly expanded."
                        ),
                    ]
                ),
                PendingQuestionItem(
                    id: "demo-priority-surfaces",
                    title: "Which interactive surfaces should we prioritize next?",
                    allowMultiple: true,
                    options: [
                        QuestionOptionItem(
                            id: "approvals",
                            label: "Approval Cards",
                            summary: "Shell, file diff, and MCP approval workflows."
                        ),
                        QuestionOptionItem(
                            id: "questions",
                            label: "Question Forms",
                            summary: "Multi-page single-select and multi-select prompts."
                        ),
                        QuestionOptionItem(
                            id: "todos",
                            label: "TODO Timeline",
                            summary: "Live task checklist synced with the agent turn."
                        ),
                    ]
                ),
                PendingQuestionItem(
                    id: "demo-summary-style",
                    title: "Should finished answers collapse into a summary card?",
                    allowMultiple: false,
                    options: [
                        QuestionOptionItem(
                            id: "collapse",
                            label: "Yes, collapse cleanly",
                            summary: "Show question count and expand inline on tap."
                        ),
                        QuestionOptionItem(
                            id: "expanded",
                            label: "Keep expanded",
                            summary: "Display every selected answer directly in the stream."
                        ),
                    ]
                ),
            ]
        )
    }
}

struct QuestionDraft: Equatable, Sendable {
    var selectedOptionIDs: [String] = []
    var customText: String = ""

    var trimmedCustomText: String {
        customText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var hasCustomAnswer: Bool {
        !trimmedCustomText.isEmpty
    }
}

/// Pure, testable helper for question form selection, navigation, and answer assembly.
struct QuestionFormState: Equatable, Sendable {
    enum NavigationDirection: Equatable, Sendable {
        case forward
        case backward
    }

    let request: PendingQuestionsRequest
    var currentIndex: Int = 0
    var direction: NavigationDirection = .forward
    var draftsByQuestionID: [String: QuestionDraft] = [:]

    init(request: PendingQuestionsRequest) {
        self.request = request
    }

    var currentQuestion: PendingQuestionItem? {
        guard request.questions.indices.contains(currentIndex) else { return nil }
        return request.questions[currentIndex]
    }

    var canGoPrevious: Bool {
        currentIndex > 0
    }

    var canGoNext: Bool {
        currentIndex < request.questions.count - 1
    }

    var isLastQuestion: Bool {
        currentIndex >= request.questions.count - 1
    }

    func draft(for questionID: String) -> QuestionDraft {
        draftsByQuestionID[questionID] ?? QuestionDraft()
    }

    func isOptionSelected(_ optionID: String, in question: PendingQuestionItem) -> Bool {
        let current = draft(for: question.id)
        if question.allowMultiple {
            return current.selectedOptionIDs.contains(optionID)
        }
        return current.selectedOptionIDs.first == optionID
    }

    mutating func selectSingleOption(_ optionID: String, in questionID: String) {
        var current = draft(for: questionID)
        current.selectedOptionIDs = [optionID]
        draftsByQuestionID[questionID] = current
    }

    mutating func toggleMultiOption(_ optionID: String, in questionID: String) {
        var current = draft(for: questionID)
        if let idx = current.selectedOptionIDs.firstIndex(of: optionID) {
            current.selectedOptionIDs.remove(at: idx)
        } else {
            current.selectedOptionIDs.append(optionID)
        }
        draftsByQuestionID[questionID] = current
    }

    mutating func setCustomText(_ text: String, in questionID: String) {
        var current = draft(for: questionID)
        current.customText = text
        draftsByQuestionID[questionID] = current
    }

    @discardableResult
    mutating func goToPrevious() -> Bool {
        guard canGoPrevious else { return false }
        direction = .backward
        currentIndex -= 1
        return true
    }

    @discardableResult
    mutating func goToNext() -> Bool {
        guard canGoNext else { return false }
        direction = .forward
        currentIndex += 1
        return true
    }

    func buildAnswerGroups() -> [AskQuestionAnswerGroup] {
        request.questions.map { question in
            let current = draft(for: question.id)
            var answers: [String] = []
            for option in question.options where current.selectedOptionIDs.contains(option.id) {
                answers.append(option.label)
            }
            if !current.trimmedCustomText.isEmpty {
                answers.append(current.trimmedCustomText)
            }
            return AskQuestionAnswerGroup(question: question.title, answers: answers)
        }
    }
}
