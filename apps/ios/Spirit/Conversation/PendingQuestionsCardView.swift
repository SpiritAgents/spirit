import SwiftUI

struct PendingQuestionsCardView: View {
    let request: PendingQuestionsRequest
    var onSubmit: ([RemoteAskQuestionsAnswerPayload]) -> Void
    var onSkip: () -> Void

    @State private var formState: QuestionFormState
    @State private var autoAdvanceTask: Task<Void, Never>?
    @FocusState private var isCustomFocused: Bool

    init(
        request: PendingQuestionsRequest,
        onSubmit: @escaping ([RemoteAskQuestionsAnswerPayload]) -> Void,
        onSkip: @escaping () -> Void
    ) {
        self.request = request
        self.onSubmit = onSubmit
        self.onSkip = onSkip
        _formState = State(initialValue: QuestionFormState(request: request))
    }

    private var cardShape: RoundedRectangle {
        RoundedRectangle(cornerRadius: 24, style: .continuous)
    }

    private var pageTransition: AnyTransition {
        switch formState.direction {
        case .forward:
            .asymmetric(
                insertion: .move(edge: .trailing).combined(with: .opacity),
                removal: .move(edge: .leading).combined(with: .opacity)
            )
        case .backward:
            .asymmetric(
                insertion: .move(edge: .leading).combined(with: .opacity),
                removal: .move(edge: .trailing).combined(with: .opacity)
            )
        }
    }

    private static var pageAnimation: Animation {
        .spring(response: 0.34, dampingFraction: 0.86, blendDuration: 0)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            topBar

            if let question = formState.currentQuestion {
                ZStack(alignment: .topLeading) {
                    questionContent(for: question)
                        .id(question.id)
                        .transition(pageTransition)
                }
                .clipped()

                customAnswerRow(for: question)
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 10)
        .glassEffect(.regular, in: cardShape)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .onChange(of: request.id) { _, _ in
            autoAdvanceTask?.cancel()
            autoAdvanceTask = nil
            isCustomFocused = false
            formState = QuestionFormState(request: request)
        }
        .onDisappear {
            autoAdvanceTask?.cancel()
            autoAdvanceTask = nil
        }
    }

    // MARK: - Top Eyebrow & Navigation Controls

    private var topBar: some View {
        HStack(alignment: .center, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("questions.eyebrow")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)

                if request.questions.count > 1 {
                    Text("\(formState.currentIndex + 1)/\(request.questions.count)")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.tertiary)
                }
            }

            Spacer(minLength: 0)

            HStack(spacing: 2) {
                Button {
                    navigateBackward()
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(formState.canGoPrevious ? Color.secondary : Color.secondary.opacity(0.30))
                        .frame(width: 28, height: 28)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .disabled(!formState.canGoPrevious)
                .accessibilityLabel("questions.previous")

                Button {
                    navigateForward()
                } label: {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(formState.canGoNext ? Color.secondary : Color.secondary.opacity(0.30))
                        .frame(width: 28, height: 28)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .disabled(!formState.canGoNext)
                .accessibilityLabel("questions.next")

                Button {
                    autoAdvanceTask?.cancel()
                    isCustomFocused = false
                    onSkip()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 28, height: 28)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("questions.skip")
            }
        }
    }

    // MARK: - Question Title & Options

    private func questionContent(for question: PendingQuestionItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(question.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)

            if !question.options.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(question.options) { option in
                        optionRow(option, in: question)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func optionRow(_ option: QuestionOptionItem, in question: PendingQuestionItem) -> some View {
        let isSelected = formState.isOptionSelected(option.id, in: question)

        return Button {
            handleOptionTap(option.id, in: question)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                QuestionCheckCircle(isSelected: isSelected)
                    .padding(.top, 1)

                VStack(alignment: .leading, spacing: 2) {
                    Text(option.label)
                        .font(.subheadline)
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)

                    if let summary = option.summary, !summary.isEmpty {
                        Text(summary)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    // MARK: - Custom Answer & Continue / Submit Row

    private func customAnswerRow(for question: PendingQuestionItem) -> some View {
        let draft = formState.draft(for: question.id)
        let isCustomSelected = isCustomFocused || draft.hasCustomAnswer
        let customBinding = Binding<String>(
            get: { formState.draft(for: question.id).customText },
            set: { formState.setCustomText($0, in: question.id) }
        )

        return HStack(alignment: .center, spacing: 10) {
            QuestionCheckCircle(isSelected: isCustomSelected)

            TextField(
                "",
                text: customBinding,
                prompt: Text("questions.custom_answer_placeholder")
                    .foregroundStyle(.secondary),
                axis: .vertical
            )
            .font(.subheadline)
            .lineLimit(1...3)
            .focused($isCustomFocused)
            .padding(.vertical, 6)

            Button(action: handlePrimaryAdvanceOrSubmit) {
                Image(systemName: formState.isLastQuestion ? "arrow.up" : "arrow.right")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Color.primaryForeground)
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 34, height: 34)
                    .background(Circle().fill(Color.accentColor))
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(formState.isLastQuestion ? "questions.submit" : "questions.continue")
        }
        .padding(.top, 2)
    }

    // MARK: - Actions & Navigation

    private func handleOptionTap(_ optionID: String, in question: PendingQuestionItem) {
        autoAdvanceTask?.cancel()
        autoAdvanceTask = nil
        isCustomFocused = false

        if question.allowMultiple {
            formState.toggleMultiOption(optionID, in: question.id)
            return
        }

        formState.selectSingleOption(optionID, in: question.id)

        guard !formState.isLastQuestion else { return }
        let expectedIndex = formState.currentIndex
        autoAdvanceTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(240))
            guard !Task.isCancelled, formState.currentIndex == expectedIndex else { return }
            navigateForward()
        }
    }

    private func handlePrimaryAdvanceOrSubmit() {
        autoAdvanceTask?.cancel()
        autoAdvanceTask = nil
        isCustomFocused = false

        if formState.isLastQuestion {
            onSubmit(formState.buildRemoteAnswers())
        } else {
            navigateForward()
        }
    }

    private func navigateForward() {
        autoAdvanceTask?.cancel()
        autoAdvanceTask = nil
        isCustomFocused = false
        guard formState.canGoNext else { return }
        if formState.direction != .forward {
            formState.direction = .forward
            DispatchQueue.main.async {
                withAnimation(Self.pageAnimation) {
                    _ = formState.goToNext()
                }
            }
        } else {
            withAnimation(Self.pageAnimation) {
                _ = formState.goToNext()
            }
        }
    }

    private func navigateBackward() {
        autoAdvanceTask?.cancel()
        autoAdvanceTask = nil
        isCustomFocused = false
        guard formState.canGoPrevious else { return }
        if formState.direction != .backward {
            formState.direction = .backward
            DispatchQueue.main.async {
                withAnimation(Self.pageAnimation) {
                    _ = formState.goToPrevious()
                }
            }
        } else {
            withAnimation(Self.pageAnimation) {
                _ = formState.goToPrevious()
            }
        }
    }
}

/// Bordered circular selection indicator whose inner checkmark draws on using iOS 26's native
/// `.symbolEffect(.drawOn)` transition.
private struct QuestionCheckCircle: View {
    let isSelected: Bool

    var body: some View {
        ZStack {
            Circle()
                .fill(isSelected ? Color.accentColor : Color.clear)
                .overlay {
                    Circle()
                        .strokeBorder(
                            isSelected ? Color.accentColor : Color.primary.opacity(0.28),
                            lineWidth: 1.5
                        )
                }

            if isSelected {
                Image(systemName: "checkmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(Color.primaryForeground)
                    .transition(.symbolEffect(.drawOn))
            }
        }
        .frame(width: 20, height: 20)
        .animation(.spring(response: 0.28, dampingFraction: 0.82, blendDuration: 0), value: isSelected)
    }
}

#Preview("Questions Card") {
    VStack {
        Spacer()
        PendingQuestionsCardView(
            request: PendingQuestionsRequest(
                title: "Setup",
                questions: [
                    PendingQuestionItem(
                        id: "q1",
                        title: "Choose an option",
                        allowMultiple: false,
                        options: [
                            QuestionOptionItem(id: "opt-a", label: "Option A", summary: "First choice"),
                            QuestionOptionItem(id: "opt-b", label: "Option B", summary: "Second choice"),
                        ]
                    ),
                ]
            ),
            onSubmit: { _ in },
            onSkip: {}
        )
    }
    .background(Color(.systemBackground).ignoresSafeArea())
}
