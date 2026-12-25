import SwiftUI
import UIKit

struct ComposerInput: UIViewRepresentable {
    @Binding var text: String
    let prediction: RemoteComposerPrediction?
    let placeholder: String
    let isEditable: Bool
    let focusTrigger: Int
    let onFocusChange: (Bool) -> Void

    func makeUIView(context: Context) -> ComposerInputView {
        let view = ComposerInputView()
        view.focusTrigger = focusTrigger
        return view
    }

    func updateUIView(_ view: ComposerInputView, context: Context) {
        view.onTextChange = { text = $0 }
        view.onFocusChange = onFocusChange
        view.configure(text: text, prediction: prediction, placeholder: placeholder, isEditable: isEditable)
        if isEditable, view.focusTrigger != focusTrigger {
            view.focusTrigger = focusTrigger
            view.editor.becomeFirstResponder()
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: ComposerInputView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite else { return nil }
        return uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
    }
}

final class ComposerTextView: UITextView {
    var acceptPrediction: (() -> Bool)?

    // Intercept keyboard insertion only. A paste, replacement or IME candidate
    // must never turn a space in the draft into an accepted prediction.
    override func insertText(_ text: String) {
        if text == " ", acceptPrediction?() == true { return }
        super.insertText(text)
    }
}

final class ComposerSpaceKey: UIButton {
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        bounds.insetBy(dx: min(0, (bounds.width - 44) / 2), dy: min(0, (bounds.height - 44) / 2)).contains(point)
    }
}

final class ComposerInputView: UIView, UITextViewDelegate {
    let editor = ComposerTextView()
    private let hint = UITextView(usingTextLayoutManager: false)
    let spaceKey = ComposerSpaceKey(type: .system)
    private var placeholder = String(localized: "composer.placeholder_empty_session")
    private var keyHeight: CGFloat = 0
    private var prediction: RemoteComposerPrediction?
    var onTextChange: ((String) -> Void)?
    var onFocusChange: ((Bool) -> Void)?
    var focusTrigger = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        for view in [editor, hint] {
            view.backgroundColor = .clear
            view.textContainerInset = .zero
            view.textContainer.lineFragmentPadding = 0
            view.adjustsFontForContentSizeCategory = true
            addSubview(view)
        }
        editor.delegate = self
        editor.font = .preferredFont(forTextStyle: .body)
        editor.accessibilityLabel = placeholder
        editor.acceptPrediction = { [weak self] in self?.acceptPrediction() ?? false }

        hint.isUserInteractionEnabled = false
        hint.isAccessibilityElement = false
        hint.isEditable = false
        hint.isScrollEnabled = false
        hint.isSelectable = false

        spaceKey.setTitle(String(localized: "composer.press_space_to_accept"), for: .normal)
        spaceKey.setTitleColor(UIColor.label.withAlphaComponent(0.46), for: .normal)
        spaceKey.backgroundColor = .quaternarySystemFill
        spaceKey.layer.cornerRadius = 4
        spaceKey.titleLabel?.adjustsFontSizeToFitWidth = true
        spaceKey.accessibilityLabel = String(localized: "composer.accept_prediction")
        spaceKey.addAction(UIAction { [weak self] _ in
            self?.acceptPrediction()
        }, for: .touchUpInside)
        addSubview(spaceKey)
        updateHint()
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) {
            (view: ComposerInputView, _) in view.updateHint()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        text: String, prediction: RemoteComposerPrediction?,
        placeholder: String = String(localized: "composer.placeholder_empty_session"), isEditable: Bool = true
    ) {
        if editor.isEditable != isEditable {
            if !isEditable { editor.resignFirstResponder() }
            editor.isEditable = isEditable
        }
        let prediction = isEditable ? prediction : nil
        if editor.text != text, editor.markedTextRange == nil {
            editor.text = text
            editor.selectedRange = NSRange(location: text.utf16.count, length: 0)
        }
        if self.prediction != prediction || self.placeholder != placeholder {
            editor.accessibilityLabel = placeholder
            self.placeholder = placeholder
            self.prediction = prediction
            updateHint()
        }
        updateVisibility()
    }

    private func updateHint() {
        let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection)
        let prompt = prediction?.suggestion ?? placeholder
        let text = NSMutableAttributedString(
            string: prompt,
            attributes: [.font: font, .foregroundColor: UIColor.secondaryLabel]
        )
        if prediction != nil {
            let keyFont = UIFont.preferredFont(forTextStyle: .caption2, compatibleWith: traitCollection)
            spaceKey.titleLabel?.font = keyFont
            let labelSize = (spaceKey.currentTitle ?? "").size(withAttributes: [.font: keyFont])
            keyHeight = ceil(keyFont.lineHeight) + 3
            // A transparent attachment reserves the key's exact place in the
            // line, including wrapping and bidirectional text. The real button
            // is a sibling so it has its own hit target and VoiceOver action.
            let slot = NSTextAttachment()
            slot.image = UIGraphicsImageRenderer(size: CGSize(width: 1, height: 1)).image { _ in }
            slot.bounds = CGRect(
                x: 0, y: (font.capHeight - keyHeight) / 2,
                width: ceil(labelSize.width) + 10, height: keyHeight
            )
            text.append(NSAttributedString(string: " ", attributes: [.font: font]))
            text.append(NSAttributedString(attachment: slot))
        }
        hint.attributedText = text
        spaceKey.accessibilityValue = prediction?.suggestion
        editor.accessibilityHint = prediction?.suggestion
        setNeedsLayout()
    }

    private func updateVisibility() {
        hint.isHidden = editor.hasText || editor.markedTextRange != nil
        spaceKey.isHidden = hint.isHidden || prediction == nil
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let lineHeight = editor.font?.lineHeight ?? 0
        let textHeight = min(editor.sizeThatFits(size).height, ceil(lineHeight * 6))
        let hintHeight = hint.isHidden ? 0 : hint.sizeThatFits(size).height
        return CGSize(width: size.width, height: ceil(max(lineHeight, textHeight, hintHeight)))
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        editor.frame = bounds
        hint.frame = bounds
        if !spaceKey.isHidden {
            let layout = hint.layoutManager
            let range = NSRange(location: hint.textStorage.length - 1, length: 1)
            let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let line = layout.boundingRect(forGlyphRange: glyphs, in: hint.textContainer)
            spaceKey.frame = CGRect(
                x: max(0, line.minX), y: (line.midY - keyHeight / 2).rounded(),
                width: min(line.width, bounds.width), height: keyHeight
            )
        }
    }

    @discardableResult
    func acceptPrediction() -> Bool {
        guard let prediction, !spaceKey.isHidden, !editor.hasText,
              editor.markedTextRange == nil, editor.isEditable
        else { return false }
        editor.becomeFirstResponder()
        editor.text = prediction.suggestion
        editor.selectedRange = NSRange(location: prediction.suggestion.utf16.count, length: 0)
        editor.scrollRangeToVisible(editor.selectedRange)
        textViewDidChange(editor)
        return true
    }

    func textViewDidChange(_ textView: UITextView) {
        updateVisibility()
        onTextChange?(textView.text)
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
        onFocusChange?(true)
    }

    func textViewDidEndEditing(_ textView: UITextView) {
        onFocusChange?(false)
    }
}
