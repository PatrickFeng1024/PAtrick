import AVFoundation
import Darwin
import Foundation
import Speech

// TCC must see the packaged app as the responsible process. Never request
// access from a standalone invocation, a shell or an orphaned helper.
func hasAppParent() -> Bool {
    let app = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    guard proc_pidpath(getppid(), &path, UInt32(path.count)) > 0,
        let bundle = Bundle(url: app),
        bundle.bundleIdentifier == "com.patrick.local.desktop",
        let executable = bundle.executableURL,
        executable.resolvingSymlinksInPath().path ==
            URL(fileURLWithPath: String(cString: path)).resolvingSymlinksInPath().path
    else { return false }
    return ["NSMicrophoneUsageDescription", "NSSpeechRecognitionUsageDescription"].allSatisfy {
        (bundle.object(forInfoDictionaryKey: $0) as? String)?.isEmpty == false
    }
}

// One process per utterance. All state except the audio tap lives on the main queue.
final class Dictation {
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var engine: AVAudioEngine?

    func start(_ language: String) {
        guard hasAppParent() else { exitWith(["error": "host"]) }
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else { self.exitWith(["error": "speech"]) }
                let locale = Locale(identifier: language == "zh" ? "zh-CN" : "en-US")
                guard let recognizer = SFSpeechRecognizer(locale: locale),
                    recognizer.supportsOnDeviceRecognition, recognizer.isAvailable
                else { self.exitWith(["error": "local"]) }
                AVCaptureDevice.requestAccess(for: .audio) { granted in
                    DispatchQueue.main.async {
                        guard granted else { self.exitWith(["error": "microphone"]) }
                        self.record(recognizer)
                    }
                }
            }
        }
    }

    private func record(_ recognizer: SFSpeechRecognizer) {
        guard recognizer.supportsOnDeviceRecognition, recognizer.isAvailable
        else { exitWith(["error": "local"]) }
        guard AVCaptureDevice.default(for: .audio) != nil else { exitWith(["error": "device"]) }
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { exitWith(["error": "device"]) }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        request.taskHint = .dictation
        self.recognizer = recognizer
        self.request = request
        recognizer.queue = .main
        task = recognizer.recognitionTask(with: request) { result, error in
            if error != nil { self.exitWith(["error": "recognition"]) }
            guard let result, result.isFinal else { return }
            let text = result.bestTranscription.formattedString
                .trimmingCharacters(in: .whitespacesAndNewlines)
            self.exitWith(text.isEmpty ? ["error": "empty"] : ["text": text])
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
        }
        self.engine = engine
        engine.prepare()
        do { try engine.start() } catch { exitWith(["error": "device"]) }
    }

    func finish() {
        // A second click while a permission dialog is open must never start recording later.
        guard request != nil else { exitWith(["error": "empty"]) }
        guard engine != nil else { return }
        stopAudio()
        task?.finish()
    }

    private func stopAudio() {
        guard let engine else { return }
        self.engine = nil
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
    }

    func exitWith(_ response: [String: String]) -> Never {
        stopAudio()
        if response["error"] != nil { task?.cancel() }
        if var data = try? JSONEncoder().encode(response) {
            data.append(10)
            FileHandle.standardOutput.write(data)
        }
        exit(response["error"] == nil ? 0 : 1)
    }
}

let session = Dictation()
let args = CommandLine.arguments
guard args.count == 3, args[1] == "start", ["zh", "en"].contains(args[2])
else { session.exitWith(["error": "invalid"]) }
DispatchQueue.global().async {
    while let line = readLine() {
        DispatchQueue.main.async {
            guard line == "finish" else { session.exitWith(["error": "cancelled"]) }
            session.finish()
        }
    }
    // EOF also stops capture if the host dies.
    DispatchQueue.main.async { session.exitWith(["error": "cancelled"]) }
}
DispatchQueue.main.async { session.start(args[2]) }
RunLoop.main.run(until: Date(timeIntervalSinceNow: 90))
session.exitWith(["error": "timeout"])
