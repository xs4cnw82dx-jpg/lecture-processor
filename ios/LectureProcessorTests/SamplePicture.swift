import SwiftUI
@testable import LectureProcessor

/// A plain red picture.
func samplePicture(_ size: CGSize) -> PlatformImage {
    let context = CGContext(data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1))
    context.fill(CGRect(origin: .zero, size: size))
    #if os(macOS)
    let image = NSImage(size: size)
    image.addRepresentation(NSBitmapImageRep(cgImage: context.makeImage()!))
    return image
    #else
    return UIImage(cgImage: context.makeImage()!)
    #endif
}
