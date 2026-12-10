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
    let requestID: String?
    let toolCallID: String
    let title: String
    let questions: [PendingQuestionItem]

    init(
        id: UUID = UUID(),
        requestID: String? = nil,
        toolCallID: String = "",
        title: String,
        questions: [PendingQuestionItem]
    ) {
        self.id = id
        self.requestID = requestID
        self.toolCallID = toolCallID
        self.title = title
        self.questions = questions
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

    func buildRemoteAnswers() -> [RemoteAskQuestionsAnswerPayload] {
        request.questions.map { question in
            let current = draft(for: question.id)
            let selectedIDs = question.options
                .filter { current.selectedOptionIDs.contains($0.id) }
                .map(\.id)
            let custom = current.trimmedCustomText
            return RemoteAskQuestionsAnswerPayload(
                questionId: question.id,
                selectedOptionIds: selectedIDs,
                customText: custom.isEmpty ? nil : custom
            )
        }
    }
}
