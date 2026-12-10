@preconcurrency import AVFoundation
#if DEBUG && targetEnvironment(simulator)
import notify
#endif
import SwiftUI
import UIKit

enum CameraPermissionGateState: Equatable {
    case requestingPermission
    case scanning
    case permissionDenied

    static func initial(for status: AVAuthorizationStatus) -> Self {
        switch status {
        case .authorized:
            .scanning
        case .notDetermined:
            .requestingPermission
        case .denied, .restricted:
            .permissionDenied
        @unknown default:
            .permissionDenied
        }
    }
}

struct PairingScannerView: View {
    var onPairingSucceeded: (SpiritPairingCode) -> Void = { _ in }

    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    @State private var gateState: CameraPermissionGateState
    @State private var hasHandledMatch = false
    @State private var invalidNoticeVisible = false
    @State private var invalidNoticeTask: Task<Void, Never>?

    init(
        initialAuthorizationStatus: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .video),
        onPairingSucceeded: @escaping (SpiritPairingCode) -> Void = { _ in }
    ) {
        _gateState = State(initialValue: CameraPermissionGateState.initial(for: initialAuthorizationStatus))
        self.onPairingSucceeded = onPairingSucceeded
    }

    var body: some View {
        Group {
            switch gateState {
            case .requestingPermission:
                Color.black
                    .ignoresSafeArea()
            case .scanning:
                scannerContent
            case .permissionDenied:
                cameraPermissionDeniedContent
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbarColorScheme(gateState == .permissionDenied ? nil : .dark, for: .navigationBar)
        .task {
            await resolveCameraPermissionIfNeeded()
        }
        .onChange(of: scenePhase) { _, newPhase in
            guard newPhase == .active else { return }
            let status = AVCaptureDevice.authorizationStatus(for: .video)
            let updated = CameraPermissionGateState.initial(for: status)
            if updated != gateState, updated != .requestingPermission {
                setGateStateWithoutAnimation(updated)
            }
        }
        .onDisappear {
            invalidNoticeTask?.cancel()
            invalidNoticeTask = nil
        }
        #if DEBUG && targetEnvironment(simulator)
        .task(id: gateState) {
            guard gateState == .scanning else { return }
            let stream = SimulatorPairingScanNotifier.notifications()
            for await payload in stream {
                handleScannedPayload(payload)
            }
        }
        #endif
    }

    private var scannerContent: some View {
        ZStack {
            QRCodeCameraPreview(
                isActive: gateState == .scanning && !hasHandledMatch,
                onDetectedPayload: handleScannedPayload
            )
            .ignoresSafeArea()

            ScannerReticleOverlay(
                invalidNoticeVisible: invalidNoticeVisible
            )
            .ignoresSafeArea()
        }
        .background(Color.black.ignoresSafeArea())
    }

    private var cameraPermissionDeniedContent: some View {
        GeometryReader { proxy in
            VStack(spacing: 0) {
                Spacer(minLength: 24)

                VStack(spacing: 14) {
                    Image(systemName: "camera")
                        .font(.system(size: 52, weight: .light))
                        .foregroundStyle(.primary)
                        .accessibilityHidden(true)

                    Text("pairing.camera_permission.title")
                        .font(.title.weight(.bold))
                        .foregroundStyle(.primary)
                        .multilineTextAlignment(.center)

                    Text("pairing.camera_permission.message")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                .frame(maxWidth: 420)

                Spacer(minLength: 32)

                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        openURL(url)
                    }
                } label: {
                    Text("pairing.camera_permission.open_settings")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.primaryForeground)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .frame(maxWidth: 420)
                .padding(.bottom, max(20, proxy.size.height * 0.04))
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(.systemBackground).ignoresSafeArea())
    }

    private func resolveCameraPermissionIfNeeded() async {
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        switch status {
        case .authorized:
            setGateStateWithoutAnimation(.scanning)
        case .notDetermined:
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            setGateStateWithoutAnimation(granted ? .scanning : .permissionDenied)
        case .denied, .restricted:
            setGateStateWithoutAnimation(.permissionDenied)
        @unknown default:
            setGateStateWithoutAnimation(.permissionDenied)
        }
    }

    private func setGateStateWithoutAnimation(_ newState: CameraPermissionGateState) {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            gateState = newState
        }
    }

    private func handleScannedPayload(_ payload: String) {
        guard !hasHandledMatch else { return }
        if let parsed = SpiritPairingCodeParser.parse(payload) {
            hasHandledMatch = true
            invalidNoticeTask?.cancel()
            invalidNoticeVisible = false
            let generator = UINotificationFeedbackGenerator()
            generator.notificationOccurred(.success)
            onPairingSucceeded(parsed)
        } else {
            showInvalidNotice()
        }
    }

    private func showInvalidNotice() {
        invalidNoticeTask?.cancel()
        withAnimation(.easeInOut(duration: 0.2)) {
            invalidNoticeVisible = true
        }
        invalidNoticeTask = Task {
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            withAnimation(.easeInOut(duration: 0.2)) {
                invalidNoticeVisible = false
            }
        }
    }
}

private struct ScannerReticleOverlay: View {
    let invalidNoticeVisible: Bool

    private static let frameSize: CGFloat = 256
    private static let cornerRadius: CGFloat = 24

    var body: some View {
        GeometryReader { proxy in
            let frameRect = CGRect(
                x: (proxy.size.width - Self.frameSize) / 2,
                y: (proxy.size.height - Self.frameSize) / 2 - 24,
                width: Self.frameSize,
                height: Self.frameSize
            )

            ZStack(alignment: .topLeading) {
                ScannerCutoutScrim(cutoutRect: frameRect, cornerRadius: Self.cornerRadius)
                    .fill(Color.black.opacity(0.56), style: FillStyle(eoFill: true))

                RoundedRectangle(cornerRadius: Self.cornerRadius, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.28), lineWidth: 1)
                    .frame(width: frameRect.width, height: frameRect.height)
                    .position(x: frameRect.midX, y: frameRect.midY)

                ScannerCornerBrackets(cornerRadius: Self.cornerRadius, armLength: 28)
                    .stroke(
                        Color.white,
                        style: StrokeStyle(lineWidth: 3.5, lineCap: .round, lineJoin: .round)
                    )
                    .frame(width: frameRect.width, height: frameRect.height)
                    .position(x: frameRect.midX, y: frameRect.midY)

                VStack(spacing: 12) {
                    Text("pairing.scanner.hint")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.white.opacity(0.88))
                        .multilineTextAlignment(.center)

                    if invalidNoticeVisible {
                        Text("pairing.scanner.invalid_code")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .background(Capsule().fill(Color.black.opacity(0.72)))
                            .transition(.opacity)
                    }
                }
                .padding(.horizontal, 32)
                .frame(width: proxy.size.width)
                .offset(y: frameRect.maxY + 28)
            }
        }
        .allowsHitTesting(false)
    }
}

private struct ScannerCutoutScrim: Shape {
    let cutoutRect: CGRect
    let cornerRadius: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.addRect(rect)
        path.addPath(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .path(in: cutoutRect)
        )
        return path
    }
}

private struct ScannerCornerBrackets: Shape {
    let cornerRadius: CGFloat
    let armLength: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let r = min(cornerRadius, min(rect.width, rect.height) / 2)
        let arm = max(armLength, r)

        // Top-left
        path.move(to: CGPoint(x: rect.minX, y: rect.minY + arm))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
        path.addArc(
            center: CGPoint(x: rect.minX + r, y: rect.minY + r),
            radius: r,
            startAngle: .degrees(180),
            endAngle: .degrees(270),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: rect.minX + arm, y: rect.minY))

        // Top-right
        path.move(to: CGPoint(x: rect.maxX - arm, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
        path.addArc(
            center: CGPoint(x: rect.maxX - r, y: rect.minY + r),
            radius: r,
            startAngle: .degrees(270),
            endAngle: .degrees(0),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + arm))

        // Bottom-right
        path.move(to: CGPoint(x: rect.maxX, y: rect.maxY - arm))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - r))
        path.addArc(
            center: CGPoint(x: rect.maxX - r, y: rect.maxY - r),
            radius: r,
            startAngle: .degrees(0),
            endAngle: .degrees(90),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: rect.maxX - arm, y: rect.maxY))

        // Bottom-left
        path.move(to: CGPoint(x: rect.minX + arm, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX + r, y: rect.maxY))
        path.addArc(
            center: CGPoint(x: rect.minX + r, y: rect.maxY - r),
            radius: r,
            startAngle: .degrees(90),
            endAngle: .degrees(180),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY - arm))

        return path
    }
}

private struct QRCodeCameraPreview: UIViewRepresentable {
    let isActive: Bool
    let onDetectedPayload: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onDetectedPayload: onDetectedPayload)
    }

    func makeUIView(context: Context) -> CameraPreviewUIView {
        let view = CameraPreviewUIView()
        view.backgroundColor = .black
        view.previewLayer.videoGravity = .resizeAspectFill
        context.coordinator.attach(to: view)
        return view
    }

    func updateUIView(_ uiView: CameraPreviewUIView, context: Context) {
        context.coordinator.onDetectedPayload = onDetectedPayload
        context.coordinator.setActive(isActive)
    }

    static func dismantleUIView(_ uiView: CameraPreviewUIView, coordinator: Coordinator) {
        coordinator.stop()
    }

    final class CameraPreviewUIView: UIView {
        override class var layerClass: AnyClass {
            AVCaptureVideoPreviewLayer.self
        }

        var previewLayer: AVCaptureVideoPreviewLayer {
            layer as! AVCaptureVideoPreviewLayer
        }
    }

    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
        var onDetectedPayload: (String) -> Void

        private let session = AVCaptureSession()
        private let sessionQueue = DispatchQueue(label: "dev.spirit.ios.qr-scanner")
        private var isConfigured = false
        private var isDesiredActive = false
        private var lastInvalidPayload: String?
        private var lastInvalidAt: Date = .distantPast

        init(onDetectedPayload: @escaping (String) -> Void) {
            self.onDetectedPayload = onDetectedPayload
        }

        @MainActor
        func attach(to view: CameraPreviewUIView) {
            view.previewLayer.session = session
        }

        func setActive(_ active: Bool) {
            sessionQueue.async { [weak self] in
                guard let self else { return }
                self.isDesiredActive = active
                if active {
                    self.configureIfNeeded()
                    if self.isConfigured && !self.session.isRunning {
                        self.session.startRunning()
                    }
                } else if self.session.isRunning {
                    self.session.stopRunning()
                }
            }
        }

        func stop() {
            sessionQueue.async { [weak self] in
                guard let self else { return }
                self.isDesiredActive = false
                if self.session.isRunning {
                    self.session.stopRunning()
                }
            }
        }

        private func configureIfNeeded() {
            guard !isConfigured else { return }
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device)
            else {
                return
            }

            session.beginConfiguration()
            defer { session.commitConfiguration() }

            if session.canAddInput(input) {
                session.addInput(input)
            } else {
                return
            }

            let output = AVCaptureMetadataOutput()
            if session.canAddOutput(output) {
                session.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: sessionQueue)
                if output.availableMetadataObjectTypes.contains(.qr) {
                    output.metadataObjectTypes = [.qr]
                }
                isConfigured = true
            }
        }

        func metadataOutput(
            _ output: AVCaptureMetadataOutput,
            didOutput metadataObjects: [AVMetadataObject],
            from connection: AVCaptureConnection
        ) {
            guard isDesiredActive else { return }
            guard let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                  readable.type == .qr,
                  let payload = readable.stringValue,
                  !payload.isEmpty
            else {
                return
            }

            if SpiritPairingCodeParser.parse(payload) == nil {
                let now = Date()
                if payload == lastInvalidPayload, now.timeIntervalSince(lastInvalidAt) < 1.5 {
                    return
                }
                lastInvalidPayload = payload
                lastInvalidAt = now
            }

            DispatchQueue.main.async { [weak self] in
                self?.onDetectedPayload(payload)
            }
        }
    }
}

#if DEBUG && targetEnvironment(simulator)
private enum SimulatorPairingScanNotifier {
    static let notificationName = "dev.spirit.ios.debug.simulatePairingScan"
    static let samplePayload = "http://MacBook-Air.local:7788/?token=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"

    static func notifications() -> AsyncStream<String> {
        AsyncStream { continuation in
            var token: Int32 = 0
            let status = notify_register_dispatch(notificationName, &token, .main) { _ in
                continuation.yield(samplePayload)
            }
            if status != NOTIFY_STATUS_OK {
                continuation.finish()
                return
            }
            let registeredToken = token
            continuation.onTermination = { _ in
                notify_cancel(registeredToken)
            }
        }
    }
}
#endif

#Preview("Scanner") {
    NavigationStack {
        PairingScannerView(initialAuthorizationStatus: .authorized)
    }
}

#Preview("Permission Denied") {
    NavigationStack {
        PairingScannerView(initialAuthorizationStatus: .denied)
    }
    .preferredColorScheme(.dark)
}
