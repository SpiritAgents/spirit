import AVKit
import SwiftUI
import UniformTypeIdentifiers

struct GeneratedMediaView: View {
    let media: GeneratedMedia
    let generating: Bool
    let controller: RemoteHostController

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !media.references.isEmpty {
                let columns = Array(repeating: GridItem(.flexible(), spacing: 8), count: min(2, media.references.count))
                LazyVGrid(columns: columns, spacing: 8) {
                    ForEach(media.references, id: \.self) { reference in
                        GeneratedAssetView(
                            media: media, reference: reference, generating: generating, controller: controller
                        )
                        .id(media.kind)
                    }
                }
            }
            if let failure = media.failure {
                VStack(alignment: .leading, spacing: 6) {
                    Text(media.kind == .image ? "media.image_failed" : "media.video_failed")
                    if !failure.isEmpty {
                        Text(failure).font(.caption.monospaced()).textSelection(.enabled)
                    }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .modifier(MediaFrame())
            }
        }
        .frame(maxWidth: 448)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct MediaFrame: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(Color(uiColor: .secondarySystemFill))
            .clipShape(.rect(cornerRadius: 8))
    }
}

private struct GeneratedAssetView: View {
    let media: GeneratedMedia
    let reference: String
    let generating: Bool
    let controller: RemoteHostController
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var visible = false
    @State private var image: UIImage?
    @State private var video: GeneratedVideo?
    @State private var failed = false
    @State private var showingImage = false

    private var unavailable: Bool {
        !generating && (failed || reference.isEmpty)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Color.clear
                .aspectRatio(media.aspectRatio, contentMode: .fit)
                .overlay { preview }
                .modifier(MediaFrame())
            if unavailable && !reference.isEmpty {
                Text(reference)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
        .task(id: visible || showingImage) {
            guard visible || showingImage else {
                video?.player.pause()
                video = nil
                image = nil
                return
            }
            guard !reference.isEmpty else { return }
            failed = false
            do {
                let asset = try await controller.generatedMedia(kind: media.kind, reference: reference)
                try Task.checkCancellation()
                switch media.kind {
                case .image:
                    guard let decoded = UIImage(data: asset.data) else { throw SpiritRemoteError.invalidResponse }
                    image = decoded
                case .video:
                    let movie = GeneratedVideo(media: asset)
                    guard try await movie.asset.load(.isPlayable) else { throw SpiritRemoteError.invalidResponse }
                    try Task.checkCancellation()
                    video = movie
                }
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
        .onDisappear { video?.player.pause() }
    }

    @ViewBuilder
    private var preview: some View {
        if let image {
            Button {
                showingImage = true
            } label: {
                Image(uiImage: image).resizable().scaledToFit()
            }
            .buttonStyle(.plain)
            .accessibilityLabel("media.view_image")
            .fullScreenCover(isPresented: $showingImage) {
                NavigationStack {
                    Image(uiImage: image).resizable().scaledToFit()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(.black)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button(role: .close) { showingImage = false }
                            }
                            ToolbarItem(placement: .primaryAction) {
                                ShareLink(item: Image(uiImage: image), preview: SharePreview(
                                    media.kind.basename(for: reference) ?? "", image: Image(uiImage: image)
                                ))
                            }
                        }
                }
                .preferredColorScheme(.dark)
            }
        } else if let video {
            VideoPlayer(player: video.player)
        } else if unavailable {
            Text("media.unavailable")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        } else {
            ShimmerText(text: media.progress, active: visible && !reduceMotion)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
        }
    }
}

// Keep authenticated bytes in memory. AVFoundation can seek without receiving
// a host token, a filesystem URL, or a URL supplied by a tool.
private final class GeneratedVideo: NSObject, AVAssetResourceLoaderDelegate {
    let asset: AVURLAsset
    let player: AVPlayer
    private let media: RemoteMediaData

    init(media: RemoteMediaData) {
        self.media = media
        asset = AVURLAsset(url: URL(string: "spirit-media://local/video")!)
        player = AVPlayer()
        super.init()
        asset.resourceLoader.setDelegate(self, queue: .main)
        player.replaceCurrentItem(with: AVPlayerItem(asset: asset))
    }

    func resourceLoader(
        _ resourceLoader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest
    ) -> Bool {
        let data = media.data
        if let info = request.contentInformationRequest {
            info.contentType = UTType(mimeType: media.mimeType)?.identifier
            info.contentLength = Int64(data.count)
            info.isByteRangeAccessSupported = true
        }
        if let range = request.dataRequest {
            let start = Int(range.currentOffset)
            let end = range.requestsAllDataToEndOfResource
                ? data.count : min(data.count, Int(range.requestedOffset) + range.requestedLength)
            guard start >= 0, start <= end else {
                request.finishLoading(with: URLError(.badServerResponse))
                return true
            }
            range.respond(with: data.subdata(in: start..<end))
        }
        request.finishLoading()
        return true
    }
}
