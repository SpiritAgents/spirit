import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

enum ComposerModeMenuOption: String, Identifiable, CaseIterable, Sendable {
    case plan
    case ask
    case debug
    case loop

    var id: String { rawValue }

    var systemImage: String {
        switch self {
        case .plan: "list.bullet.clipboard"
        case .ask: "bubble.left.and.text.bubble.right"
        case .debug: "ladybug"
        case .loop: "repeat"
        }
    }

    var titleKey: String.LocalizationValue {
        switch self {
        case .plan: "attach.mode.plan"
        case .ask: "attach.mode.ask"
        case .debug: "attach.mode.debug"
        case .loop: "attach.mode.loop"
        }
    }

    var summaryKey: String.LocalizationValue {
        switch self {
        case .plan: "attach.mode.plan_summary"
        case .ask: "attach.mode.ask_summary"
        case .debug: "attach.mode.debug_summary"
        case .loop: "attach.mode.loop_summary"
        }
    }
}

struct AttachContextSheetView: View {
    var onCompleteSelection: () -> Void = {}

    @Environment(\.dismiss) private var dismiss
    @State private var selectedDetent: PresentationDetent = .medium

    @State private var isShowingPhotosPicker = false
    @State private var selectedPhotoItems: [PhotosPickerItem] = []
    @State private var didPickPhotos = false

    @State private var isShowingFileImporter = false

    @State private var isShowingCameraPicker = false
    @State private var didCaptureCameraPhoto = false
    @State private var isShowingCameraUnavailableAlert = false

    var body: some View {
        ScrollView(.vertical, showsIndicators: true) {
            VStack(alignment: .leading, spacing: 20) {
                quickAttachmentStrip
                modeActionList
            }
            .padding(.top, 26)
            .padding(.bottom, 20)
        }
        .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
        .presentationDetents([.medium, .large], selection: $selectedDetent)
        .presentationDragIndicator(.visible)
        .photosPicker(
            isPresented: $isShowingPhotosPicker,
            selection: $selectedPhotoItems,
            maxSelectionCount: 10,
            matching: .images
        )
        .onChange(of: selectedPhotoItems) { _, items in
            guard !items.isEmpty else { return }
            selectedPhotoItems = []
            didPickPhotos = true
            if !isShowingPhotosPicker {
                didPickPhotos = false
                completeAndDismiss()
            }
        }
        .onChange(of: isShowingPhotosPicker) { _, presented in
            if !presented, didPickPhotos {
                didPickPhotos = false
                completeAndDismiss()
            }
        }
        .fileImporter(
            isPresented: $isShowingFileImporter,
            allowedContentTypes: [.item],
            allowsMultipleSelection: true
        ) { result in
            if case .success(let urls) = result, !urls.isEmpty {
                completeAndDismiss()
            }
        }
        .fullScreenCover(isPresented: $isShowingCameraPicker, onDismiss: {
            if didCaptureCameraPhoto {
                didCaptureCameraPhoto = false
                completeAndDismiss()
            }
        }) {
            SystemCameraPickerView(
                onDidCapture: {
                    didCaptureCameraPhoto = true
                }
            )
            .ignoresSafeArea()
        }
        .alert("attach.camera_unavailable_title", isPresented: $isShowingCameraUnavailableAlert) {
            Button("common.ok", role: .cancel) {}
        } message: {
            Text("attach.camera_unavailable_message")
        }
    }

    // MARK: - Top Horizontal Attachment Tiles

    private var quickAttachmentStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 12) {
                attachmentTile(
                    titleKey: "attach.photos",
                    systemImage: "photo.on.rectangle.angled"
                ) {
                    didPickPhotos = false
                    isShowingPhotosPicker = true
                }

                attachmentTile(
                    titleKey: "attach.camera",
                    systemImage: "camera"
                ) {
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        didCaptureCameraPhoto = false
                        isShowingCameraPicker = true
                    } else {
                        isShowingCameraUnavailableAlert = true
                    }
                }

                attachmentTile(
                    titleKey: "attach.files",
                    systemImage: "folder"
                ) {
                    isShowingFileImporter = true
                }
            }
            .padding(.horizontal, 16)
        }
    }

    private func attachmentTile(
        titleKey: String.LocalizationValue,
        systemImage: String,
        action: @escaping () -> Void
    ) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)

        return Button(action: action) {
            VStack(spacing: 10) {
                Image(systemName: systemImage)
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(.primary)

                Text(String(localized: titleKey))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
            }
            .frame(width: 112, height: 96)
            .background(shape.fill(Color(.tertiarySystemFill)))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
    }

    // MARK: - Vertical Mode List

    private var modeActionList: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(ComposerModeMenuOption.allCases) { option in
                modeRow(option)
            }
        }
        .padding(.horizontal, 12)
    }

    private func modeRow(_ option: ComposerModeMenuOption) -> some View {
        let rowShape = RoundedRectangle(cornerRadius: 14, style: .continuous)

        return Button {
            completeAndDismiss()
        } label: {
            HStack(alignment: .top, spacing: 14) {
                Image(systemName: option.systemImage)
                    .font(.system(size: 19, weight: .medium))
                    .foregroundStyle(.primary)
                    .frame(width: 28, height: 28, alignment: .center)
                    .padding(.top, 1)

                VStack(alignment: .leading, spacing: 3) {
                    Text(String(localized: option.titleKey))
                        .font(.body.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)

                    Text(String(localized: option.summaryKey))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .contentShape(rowShape)
        }
        .buttonStyle(.plain)
    }

    private func completeAndDismiss() {
        onCompleteSelection()
        dismiss()
    }
}

/// Thin UIKit bridge for Apple's built-in system Camera capture controller.
struct SystemCameraPickerView: UIViewControllerRepresentable {
    var onDidCapture: () -> Void = {}
    @Environment(\.dismiss) private var dismiss

    func makeCoordinator() -> Coordinator {
        Coordinator(onDidCapture: onDidCapture, dismiss: dismiss)
    }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.cameraCaptureMode = .photo
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        private let onDidCapture: () -> Void
        private let dismiss: DismissAction

        init(onDidCapture: @escaping () -> Void, dismiss: DismissAction) {
            self.onDidCapture = onDidCapture
            self.dismiss = dismiss
        }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            onDidCapture()
            dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            dismiss()
        }
    }
}

#Preview("Light") {
    @Previewable @State var isPresented = true
    Color(.systemBackground)
        .ignoresSafeArea()
        .sheet(isPresented: $isPresented) {
            AttachContextSheetView()
        }
        .preferredColorScheme(.light)
}

#Preview("Dark") {
    @Previewable @State var isPresented = true
    Color(.systemBackground)
        .ignoresSafeArea()
        .sheet(isPresented: $isPresented) {
            AttachContextSheetView()
        }
        .preferredColorScheme(.dark)
}
