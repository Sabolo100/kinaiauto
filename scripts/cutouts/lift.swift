// Subject lift with macOS Vision (macOS 14+). Reads "input<TAB>output" lines from
// stdin, writes <output>.photo.png and <output>.mask.png (both cropped to the largest
// foreground subject plus a margin), and prints one JSON line per image.
// Used by build.mts; no network, no upload.
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

let context = CIContext(options: [.useSoftwareRenderer: false])

func load(_ path: String, maxDim: CGFloat) -> CGImage? {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
  let opts: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: maxDim,
  ]
  return CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary)
}

func save(_ img: CGImage, _ path: String) {
  let url = URL(fileURLWithPath: path) as CFURL
  guard let d = CGImageDestinationCreateWithURL(url, UTType.png.identifier as CFString, 1, nil) else { return }
  CGImageDestinationAddImage(d, img, nil)
  CGImageDestinationFinalize(d)
}

/// Pixels above one half, and the box around them.
func measure(_ buf: CVPixelBuffer) -> (area: Int, box: CGRect) {
  CVPixelBufferLockBaseAddress(buf, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(buf, .readOnly) }
  let w = CVPixelBufferGetWidth(buf), h = CVPixelBufferGetHeight(buf), bpr = CVPixelBufferGetBytesPerRow(buf)
  let base = CVPixelBufferGetBaseAddress(buf)!
  var n = 0, x0 = w, x1 = -1, y0 = h, y1 = -1
  for y in 0..<h {
    let row = base.advanced(by: y * bpr).assumingMemoryBound(to: Float32.self)
    for x in 0..<w where row[x] > 0.5 {
      n += 1
      x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
    }
  }
  return (n, n == 0 ? .zero : CGRect(x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1))
}

func report(_ out: String, _ fields: String) {
  print("{\"out\":\"\(out)\",\(fields)}")
  fflush(stdout)
}

while let line = readLine() {
  let p = line.components(separatedBy: "\t")
  if p.count < 2 { continue }
  autoreleasepool {
    guard let cg = load(p[0], maxDim: 2400) else { report(p[1], "\"err\":\"load\""); return }
    let request = VNGenerateForegroundInstanceMaskRequest()
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    do {
      try handler.perform([request])
      guard let obs = request.results?.first else { report(p[1], "\"err\":\"no subject\""); return }
      var best: (mask: CVPixelBuffer, area: Int, box: CGRect)? = nil
      for i in obs.allInstances {
        let m = try obs.generateScaledMaskForImage(forInstances: IndexSet(integer: i), from: handler)
        let (a, box) = measure(m)
        if a > (best?.area ?? 0) { best = (m, a, box) }
      }
      guard let best else { report(p[1], "\"err\":\"empty mask\""); return }
      let whole = CGRect(x: 0, y: 0, width: cg.width, height: cg.height)
      let crop = best.box.insetBy(dx: -24, dy: -24).intersection(whole).integral
      let ci = CIImage(cvPixelBuffer: best.mask)
      guard let photo = cg.cropping(to: crop),
        let gray = context.createCGImage(ci, from: ci.extent, format: .L8, colorSpace: CGColorSpace(name: CGColorSpace.linearGray)!),
        let mask = gray.cropping(to: crop)
      else { report(p[1], "\"err\":\"render\""); return }
      save(photo, p[1] + ".photo.png")
      save(mask, p[1] + ".mask.png")
      report(p[1], "\"w\":\(photo.width),\"h\":\(photo.height),\"subjects\":\(obs.allInstances.count)")
    } catch {
      report(p[1], "\"err\":\"vision\"")
    }
  }
}
