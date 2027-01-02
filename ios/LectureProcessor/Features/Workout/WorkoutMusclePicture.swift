import ImageIO
import SwiftUI
import UniformTypeIdentifiers

/// The muscles of a workout as a picture, to add to a post. Strava does not take pictures from other apps.
struct WorkoutMusclePicture: View {
    var session: WorkoutSession
    static let size = CGSize(width: 540, height: 675)

    var body: some View {
        let load = MuscleLoad([session])
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: session.title).font(.system(size: 32, weight: .bold)).foregroundStyle(Color.ink).lineLimit(2).minimumScaleFactor(0.7)
            Text(verbatim: [WorkoutFormat.date(session.dayDone, .dateTime.day().month(.wide).year()), WorkoutFormat.hours(session.elapsedSeconds), loc("\(WorkoutMath.completedSets(session)) sets")].joined(separator: " · "))
                .font(.system(size: 18)).foregroundStyle(Color.muted).padding(.top, 4)
            HStack(spacing: 44) {
                ForEach([true, false], id: \.self) { isFront in
                    BodyFigure(isFront: isFront, color: { load.main($0) > 0 ? .musclePrimary : load.also($0) > 0 ? .muscleSecondary : .muscleIdle })
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(.vertical, 20)
            VStack(alignment: .leading, spacing: 10) {
                line(.musclePrimary, loc("Primary"), load.mains)
                line(.muscleSecondary, loc("Secondary"), load.helpers)
            }
        }
        .padding(32)
        .frame(width: Self.size.width, height: Self.size.height)
        .background(Color.surface)
    }

    @ViewBuilder private func line(_ color: Color, _ title: String, _ muscles: [Muscle]) -> some View {
        if !muscles.isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Circle().fill(color).frame(width: 13, height: 13)
                Text("\(Text(verbatim: title).fontWeight(.semibold).foregroundStyle(Color.ink))  \(Text(verbatim: muscles.map(\.name).joined(separator: ", ")).foregroundStyle(Color.inkSoft))").font(.system(size: 18)).lineLimit(2).minimumScaleFactor(0.8)
            }
        }
    }

    /// A PNG of 1080 by 1350 pixels.
    static func file(_ session: WorkoutSession, _ scheme: ColorScheme) throws -> URL {
        let renderer = ImageRenderer(content: WorkoutMusclePicture(session: session).environment(\.colorScheme, scheme).environment(\.locale, AppLanguage.current).environment(\.dynamicTypeSize, .large))
        renderer.scale = 2
        renderer.isOpaque = true
        guard let image = renderer.cgImage else { throw APIError(message: loc("Could not make the picture.")) }
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: "\(session.title) \(session.dayDone)".fileNameSafe + ".png")
        guard let target = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else { throw APIError(message: loc("Could not make the picture.")) }
        CGImageDestinationAddImage(target, image, nil)
        guard CGImageDestinationFinalize(target) else { throw APIError(message: loc("Could not make the picture.")) }
        return url
    }
}

/// Shares that picture, behind the title of the muscles.
struct WorkoutMusclePictureButton: View {
    var session: WorkoutSession
    @Environment(\.colorScheme) private var scheme
    @State private var picture: SharedFile?
    @State private var error: APIError?
    var body: some View {
        Button("Share muscle picture", systemImage: "square.and.arrow.up") { do { picture = SharedFile(url: try WorkoutMusclePicture.file(session, scheme)) } catch { self.error = .from(error) } }
            .labelStyle(.iconOnly).tint(.ink).workoutHitArea()
            .sheet(item: $picture) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
            .errorAlert($error)
    }
}
