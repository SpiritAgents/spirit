import Testing
import UIKit
@testable import Spirit

@Test("Space and the inline key accept literal text into an empty draft and put the cursor at its end")
@MainActor
func acceptComposerPrediction() {
    let input = ComposerInputView()
    let suggestion = "/continue 👩🏽\u{200D}💻"
    let prediction = RemoteComposerPrediction(sourceTurnId: "first", suggestion: suggestion)
    var edits: [String] = []
    input.onTextChange = { edits.append($0) }
    input.configure(text: "", prediction: prediction)
    #expect(input.editor.text.isEmpty)
    #expect(edits.isEmpty)
    input.editor.insertText(" ")
    #expect(edits == [suggestion])
    #expect(input.editor.selectedRange == NSRange(location: suggestion.utf16.count, length: 0))
    input.editor.insertText(" ")
    #expect(input.editor.text == suggestion + " ")
    input.configure(text: "", prediction: prediction)
    input.spaceKey.sendActions(for: .touchUpInside)
    #expect(edits.last == suggestion)
    #expect(input.editor.text == suggestion)
}

@Test("Native edits, ordinary spaces and marked text take precedence over predictions")
@MainActor
func composerPredictionPreservesEditing() {
    let input = ComposerInputView()
    let prediction = RemoteComposerPrediction(sourceTurnId: "first", suggestion: "Run the tests")
    input.configure(text: "", prediction: prediction, isEditable: false)
    #expect(input.spaceKey.isHidden)
    #expect(!input.acceptPrediction())
    input.configure(text: "", prediction: nil)
    input.editor.insertText(" ")
    #expect(input.editor.text == " ")
    input.configure(text: "", prediction: prediction)
    input.editor.insertText("a")
    input.editor.insertText(" ")
    #expect(input.editor.text == "a ")
    input.configure(text: "", prediction: prediction)
    input.editor.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0))
    #expect(input.editor.markedTextRange != nil)
    #expect(!input.acceptPrediction())
    #expect(input.editor.text == "ni")
}

@Test("The tappable key follows wrapped predictions without clipping the last line")
@MainActor
func wrappedComposerPrediction() {
    let input = ComposerInputView()
    let width: CGFloat = 216
    for text in ["Run the tests", String(repeating: "確認", count: 27), String(repeating: "a", count: 240)] {
        input.configure(text: "", prediction: .init(sourceTurnId: "first", suggestion: text))
        input.frame.size = input.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        input.layoutIfNeeded()
        let frame = input.spaceKey.frame
        #expect(frame.width > 20)
        #expect(input.bounds.contains(frame))
        #expect(input.hitTest(CGPoint(x: frame.midX, y: frame.midY), with: nil) === input.spaceKey)
        if text.count > 20 {
            #expect(frame.minY > 20)
        }
    }
}

@Test("Only an editable chat with no pending context can request a prediction")
func predictionEligibility() throws {
    func isEligible(
        session: String = "chat", readOnly: Bool = false, context: String = "",
        capabilities: [String] = ["languageModel"]
    ) throws -> Bool {
        let data = Data("""
        {
          "sessionListRevision": 1, "workspaceRoot": "/project",
          "activeSession": {"sessionId":"chat", "displayName":"Example", "readOnly":\(readOnly)},
          "config": {"activeModel":{"providerId":"provider","name":"model"}},
          "conversation": {
            "revision":1, "isBusy":false, \(context)
            "messages":[{"id":1,"role":"assistant","content":"Ready","pending":false}]
          }
        }
        """.utf8)
        let snapshot = try JSONDecoder().decode(RemoteDesktopSnapshot.self, from: data)
        let provider = RemoteProviderInspectedInstance(
            id: "provider", extensionId: nil, provider: "provider", label: nil,
            enabled: true, status: "ready", contribution: nil,
            models: [.init(name: "model", profile: .init(displayName: nil, capabilities: capabilities))],
            modelCapabilities: [.init(id: "render", output: "image")]
        )
        return snapshot.allowsComposerPredictions(for: session, providers: [provider])
    }
    #expect(try isEligible(capabilities: ["languageModel", "render"]))
    #expect(try !isEligible(capabilities: ["render"]))
    #expect(try !isEligible(session: "other"))
    #expect(try !isEligible(readOnly: true))
    #expect(try !isEligible(context: #""pendingImagePaths":["example.png"],"#))
    #expect(try !isEligible(context: #""pendingMcpResources":[{"uri":"example"}],"#))
}
