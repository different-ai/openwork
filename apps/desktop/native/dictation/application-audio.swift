import AppKit
import ScreenCaptureKit

// Only the system picker supplies a filter. No app enumeration, display fallback,
// microphone or screen output. stdout is a ready byte followed by mono Float32 PCM.
@available(macOS 15.2, *)
private final class ApplicationAudio: NSObject, SCContentSharingPickerObserver, SCStreamDelegate, SCStreamOutput {
  private var active: SCStream?
  private let output = DispatchQueue(label: "app.audio")
  private var ready = false
  private var observer: NSObjectProtocol?

  func choose() {
    let picker = SCContentSharingPicker.shared
    var config = SCContentSharingPickerConfiguration()
    config.allowedPickerModes = [.singleApplication]
    config.allowsChangingSelectedContent = false
    picker.defaultConfiguration = config
    picker.add(self)
    picker.isActive = true
    picker.present(using: .application)
  }

  func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) { exit(2) }
  func contentSharingPickerStartDidFailWithError(_ error: Error) { exit(3) }
  func stream(_ stream: SCStream, didStopWithError error: Error) { exit(4) }
  func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
    DispatchQueue.main.async { [self] in
      guard active == nil, stream == nil, filter.style == .application,
            filter.includedApplications.count == 1, let app = filter.includedApplications.first else { exit(3) }
      let pid = app.processID
      observer = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didTerminateApplicationNotification,
        object: nil, queue: .main) { note in
        if (note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.processIdentifier == pid { exit(0) }
      }
      guard NSRunningApplication(processIdentifier: pid)?.isTerminated == false else { exit(3) }
      let config = SCStreamConfiguration()
      config.capturesAudio = true
      config.captureMicrophone = false
      config.sampleRate = 48000
      config.channelCount = 1
      config.excludesCurrentProcessAudio = true
      config.width = 2
      config.height = 2
      config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
      let source = SCStream(filter: filter, configuration: config, delegate: self)
      active = source
      do { try source.addStreamOutput(self, type: .audio, sampleHandlerQueue: output) } catch { exit(3) }
      source.startCapture { [self] error in
        guard error == nil else { exit(4) }
        output.async { [self] in
          FileHandle.standardOutput.write(Data([1]))
          ready = true
        }
      }
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard ready, type == .audio, buffer.isValid, buffer.dataReadiness == .ready, buffer.numSamples > 0 else { return }
    guard let format = buffer.formatDescription?.audioStreamBasicDescription,
          format.mFormatID == kAudioFormatLinearPCM, format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
          format.mBitsPerChannel == 32, format.mChannelsPerFrame == 1, format.mSampleRate == 48000,
          let data = buffer.dataBuffer, data.dataLength == buffer.numSamples * 4 else { exit(3) }
    do { try FileHandle.standardOutput.write(contentsOf: data.dataBytes()) } catch { exit(3) }
  }
}

@available(macOS 15.2, *)
func runApplicationAudio() -> Never {
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let audio = ApplicationAudio()
  Thread.detachNewThread { _ = FileHandle.standardInput.availableData; exit(0) }
  DispatchQueue.main.async { audio.choose() }
  withExtendedLifetime(audio) { app.run() }
  exit(0)
}
