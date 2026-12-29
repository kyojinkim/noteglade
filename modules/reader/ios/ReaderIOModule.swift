import ExpoModulesCore
import Foundation
import UIKit

public class ReaderIOModule: Module {
  private var active = [String: URLSessionDataTask]()
  private let lock = NSLock()
  private let storageQueue = DispatchQueue(label: "app.baalda.reader.offline", qos: .userInitiated)
  private let requests = makeSession(resourceTimeout: 45)
  private let downloads = makeSession(resourceTimeout: 180)

  // Pool connections without sharing cookies, credentials or cached responses.
  private static func makeSession(resourceTimeout: TimeInterval) -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.httpCookieStorage = nil
    config.urlCache = nil
    config.urlCredentialStorage = nil
    config.timeoutIntervalForRequest = 20
    config.timeoutIntervalForResource = resourceTimeout
    return URLSession(configuration: config)
  }

  private func remove(_ id: String) -> URLSessionDataTask? {
    lock.lock()
    defer { lock.unlock() }
    return active.removeValue(forKey: id)
  }

  private static func offlineDirectory() throws -> URL {
    try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
      .appendingPathComponent("OfflineLibrary", isDirectory: true)
  }

  public func definition() -> ModuleDefinition {
    Name("ReaderIO")

    AsyncFunction("request") { [self] (id: String, options: RequestOptions, promise: Promise) in
      guard let url = URL(string: options.url), url.scheme == "https",
            url.user == nil, url.password == nil, url.host != nil,
            options.limit > 0, options.limit <= (options.kind == "asset" ? 8 : 128) * 1024 * 1024 else {
        promise.reject("BAD_REQUEST", "Invalid request")
        return
      }
      let session = options.kind == nil ? requests : downloads
      let transfer = Transfer(options: options, promise: promise) { [weak self] in
        _ = self?.remove(id)
      }
      var request = URLRequest(url: url)
      // Only registry JSON uses HTTP compression. Count decoded bytes in Transfer.
      let compress = options.compressListing && options.kind == nil && options.body == nil
      request.setValue(compress ? "gzip" : "identity", forHTTPHeaderField: "Accept-Encoding")
      if let token = options.token {
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
      }
      if let body = options.body {
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(body.utf8)
      }
      let task = session.dataTask(with: request)
      // Each task owns its redirect policy, byte budget, output file and promise.
      task.delegate = transfer
      self.lock.lock()
      self.active[id] = task
      self.lock.unlock()
      task.resume()
    }
    AsyncFunction("cancel") { (id: String) in self.remove(id)?.cancel() }
    AsyncFunction("discard") { (handle: String) in
      if let url = MediaFiles.location(handle) { try? FileManager.default.removeItem(at: url) }
    }.runOnQueue(storageQueue)
    AsyncFunction("clear") { try MediaFiles.clear() }.runOnQueue(storageQueue)
    AsyncFunction("offline") { (request: String, promise: Promise) in
      do {
        let store = try OfflineLibrary(directory: Self.offlineDirectory(), media: MediaFiles.directory)
        promise.resolve(try store.run(request))
      } catch OfflineFailure.missing {
        promise.reject("MISSING", "Saved item unavailable")
      } catch OfflineFailure.integrity {
        promise.reject("INTEGRITY", "File verification failed")
      } catch OfflineFailure.limit {
        promise.reject("LIMIT", "Saved item too large")
      } catch where outOfSpace(error) {
        promise.reject("FULL", "Not enough storage")
      } catch {
        promise.reject("STORAGE", "Offline storage unavailable")
      }
    }.runOnQueue(storageQueue)
    AsyncFunction("readOwed") { try OfflineOwed(directory: Self.offlineDirectory()).read() }.runOnQueue(storageQueue)
    AsyncFunction("writeOwed") { (text: String, promise: Promise) in
      do {
        try OfflineOwed(directory: Self.offlineDirectory()).write(text)
        promise.resolve(nil)
      } catch where outOfSpace(error) {
        promise.reject("FULL", "Not enough storage")
      } catch {
        promise.reject("STORAGE", "Offline storage unavailable")
      }
    }.runOnQueue(storageQueue)
    AsyncFunction("readAsset") { (handle: String, promise: Promise) in
      guard let url = MediaFiles.location(handle) else {
        promise.reject("MISSING", "File unavailable")
        return
      }
      do {
        let properties = try url.resourceValues(forKeys: [.fileSizeKey])
        guard let size = properties.fileSize, size > 0, size <= 8 * 1024 * 1024 else {
          promise.reject("LIMIT", "File too large")
          return
        }
        let bytes = try Data(contentsOf: url, options: .mappedIfSafe)
        guard bytes.count == size else {
          promise.reject("INTEGRITY", "File verification failed")
          return
        }
        promise.resolve(bytes.base64EncodedString())
      } catch {
        promise.reject("STORAGE", "Unable to read file")
      }
    }.runOnQueue(storageQueue)
    AsyncFunction("thumbnail") { (handle: String) -> String? in MediaFiles.thumbnail(handle) }
    OnDestroy {
      self.requests.invalidateAndCancel()
      self.downloads.invalidateAndCancel()
      self.lock.lock()
      self.active.removeAll()
      self.lock.unlock()
    }
    View(ReaderMediaView.self) {
      Events("onViewportChange")
      Prop("handle") { (view, handle: String) in view.show(handle) }
      Prop("topInset") { (view, value: Double) in view.topInset = max(0, value) }
      AsyncFunction("setZoom") { (view: ReaderMediaView, scale: Double) in view.setZoom(scale) }
      AsyncFunction("showPage") { (view: ReaderMediaView, page: Int) in view.showPage(page) }
    }
    View(ReaderSymbolView.self) {
      Prop("name") { (view, name: String) in view.show(name) }
      Prop("tintColor") { (view, color: UIColor?) in view.tint(color) }
    }
    View(ReaderViewportView.self) {
      Prop("headerInset") { (view, value: Double) in view.inset = max(0, value) }
    }
    View(ReaderHeaderView.self) {
      Events("onHeaderAction")
      Prop("statusInset") { (view, value: Double) in view.updateStatusInset(value) }
      Prop("noteAccess") { (view, value: Bool) in view.updateNoteAccess(value) }
      Prop("info") { (view, value: String) in view.updateInfo(value) }
      Prop("heading") { (view, heading: [String: String]) in
        view.update(title: heading["title"] ?? "", detail: heading["detail"] ?? "", mode: heading["mode"] ?? "")
      }
    }
    View(ReaderConsentView.self) {
      Events("onDecision")
      Prop("document") { (view, value: String) in view.document = value }
      Prop("vault") { (view, value: String) in view.vault = value }
    }
    View(ReaderSheetView.self) {
      Events("onScreenAction")
      Prop("page") { (view, page: String) in view.update(page) }
    }
    View(ReaderScreenView.self) {
      Events("onScreenAction")
      Prop("page") { (view, page: String) in view.update(page) }
    }
    View(ReaderNoteView.self) {
      Events("onNoteAction")
      Prop("blocks") { (view, blocks: String) in view.updateBlocks(blocks) }
      Prop("page") { (view, page: String) in view.update(page) }
    }
    View(SavedListView.self) {
      Events("onSavedAction")
      Prop("page") { (view, page: String) in view.update(page) }
    }
    View(VaultTabsView.self) {
      Events("onVaultAction")
      Prop("selected") { (view, value: String) in view.select(value) }
      Prop("searchActive") { (view, value: Bool) in view.setSearchActive(value) }
      Prop("fullScreen") { (view, value: Bool) in view.setFullScreen(value) }
      Prop("refreshDone") { (view, value: String) in view.finishRefresh(value) }
      Prop("browse") { (view, value: String) in view.update(.browse, value) }
      Prop("gallery") { (view, value: String) in view.update(.gallery, value) }
      Prop("results") { (view, value: String) in view.update(.search, value) }
    }
  }
}
