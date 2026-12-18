import AppKit
import CoreImage
import Foundation
import Vision

struct Line: Encodable {
  let text: String
  let alts: [String]
  let x: Double
  let y: Double
  let w: Double
  let h: Double
}

let recipeWords = [
  "Chateaubriand", "Hollandaise", "Vanilleschote", "Lorbeerblatt", "Niedergaren",
  "Meerrettich", "Kardamomkapseln", "Lachsrückenfilet", "Sonnenblumenöl",
  "Bratkartoffeln", "Rollgerste", "Haushaltpapier", "vorgeheizten", "vorgewärmte",
  "Schärfe", "trifft", "Frische", "verleihen", "fruchtige", "herbstliche", "Olivenöl",
  "Lachs", "Geniessen", "Liebe", "festliche",
]

func recognize(_ image: CGImage, level: VNRequestTextRecognitionLevel) -> [VNRecognizedTextObservation] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = level
  request.recognitionLanguages = ["de-DE", "en-US"]
  request.usesLanguageCorrection = true
  request.customWords = recipeWords
  try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  return request.results ?? []
}

func words(in text: String) -> Set<String> {
  Set(text.lowercased().split { !$0.isLetter }.map(String.init).filter { $0.count >= 4 })
}

func zoom(cg: CGImage, box: CGRect) -> [String] {
  let width = CGFloat(cg.width)
  let height = CGFloat(cg.height)
  var rect = CGRect(
    x: box.minX * width - 24,
    y: (1 - box.maxY) * height - 18,
    width: box.width * width + 48,
    height: box.height * height + 36
  )
  if box.height < 0.02 && box.width < 0.25 {
    let minHeight = height * 0.06
    let minWidth = width * 0.36
    if rect.height < minHeight {
      let extra = minHeight - rect.height
      rect.origin.y -= extra / 2
      rect.size.height += extra
    }
    if rect.width < minWidth {
      let extra = minWidth - rect.width
      rect.origin.x -= extra / 2
      rect.size.width += extra
    }
  }
  rect.origin.x = max(0, rect.origin.x)
  rect.origin.y = max(0, rect.origin.y)
  if rect.maxX > width { rect.size.width = width - rect.origin.x }
  if rect.maxY > height { rect.size.height = height - rect.origin.y }
  guard rect.width >= 8, rect.height >= 8, let part = cg.cropping(to: rect.integral) else { return [] }
  let context = CIContext()
  let source = CIImage(cgImage: part)
  var found: [String] = []
  for variant in [source.transformed(by: CGAffineTransform(scaleX: 4, y: 4)),
                  source.applyingFilter("CIColorControls", parameters: [kCIInputContrastKey: 1.4])
                    .transformed(by: CGAffineTransform(scaleX: 5, y: 5))] {
    guard let zoomed = context.createCGImage(variant, from: variant.extent) else { continue }
    found.append(contentsOf: recognize(zoomed, level: .accurate).compactMap { $0.topCandidates(1).first?.string })
  }
  return found
}

let path = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : ""
guard let image = NSImage(contentsOfFile: path) else {
  fputs("cannot load image\n", stderr)
  exit(1)
}
var proposed = NSRect(origin: .zero, size: image.size)
guard let cg = image.cgImage(forProposedRect: &proposed, context: nil, hints: nil) else {
  fputs("cannot read pixels\n", stderr)
  exit(1)
}

var zoomsLeft = 16
let lines: [Line] = recognize(cg, level: .accurate).compactMap { observation in
  let candidates = observation.topCandidates(5).map(\.string)
  guard let text = candidates.first, !text.isEmpty else { return nil }
  let box = observation.boundingBox
  var alts = candidates
  let tall = box.height > box.width * 0.35
  let suspicious = text.contains("dI") || text.contains("d1") || text.contains("verleik")
    || text.contains("Schäk") || text.contains("Lack") || text.contains("/e") || text.contains("1/")
    || text.localizedCaseInsensitiveContains("estlich") || text.localizedCaseInsensitiveContains("dessen")
    || text.localizedCaseInsensitiveContains("liebe") || text.localizedCaseInsensitiveContains("geniess")
  if zoomsLeft > 0 && (tall || suspicious) {
    zoomsLeft -= 1
    let originalWords = words(in: text)
    let dictionary: Set<String> = [
      "geniessen", "liebe", "lachs", "frische", "note", "festliche", "fruchtige",
      "birnen", "verleihen", "trifft", "scharfe",
    ]
    for candidate in zoom(cg: cg, box: box) {
      let shared = !originalWords.intersection(words(in: candidate)).isEmpty
      let similar = tall && candidate.count > 6 && abs(candidate.count - text.count) <= max(8, text.count / 2)
      let familiar = words(in: candidate).intersection(dictionary).count >= 2
        || words(in: candidate).contains("geniessen") || words(in: candidate).contains("liebe")
      if (shared || similar || familiar) && !alts.contains(candidate) {
        alts.append(candidate)
      }
    }
  }
  return Line(
    text: text,
    alts: alts,
    x: box.minX,
    y: 1 - box.maxY,
    w: box.width,
    h: box.height
  )
}

let data = try JSONEncoder().encode(lines)
FileHandle.standardOutput.write(data)
