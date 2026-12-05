import Foundation

/// The download comes back to the page, so it must not read what only this device can reach (a
/// service on its network, a port on the device) for a server out on the internet. A server that is
/// on a private network itself may keep its object store there. The rule of apps/desktop's
/// `#assertReachable`; like there, a host that changes its answer between the check and the request
/// can still slip past.
enum Reach {
    /// Loopback, private, link-local and the like; an IPv4-mapped IPv6 address counts as its IPv4 one.
    static func isPrivate(_ b: [UInt8]) -> Bool {
        if b.count == 16 {
            if b[..<10].allSatisfy({ $0 == 0 }), b[10] == 0xff, b[11] == 0xff { return isPrivate(Array(b[12...])) }
            return (b[..<15].allSatisfy({ $0 == 0 }) && b[15] <= 1) || b[0] & 0xfe == 0xfc
                || (b[0] == 0xfe && b[1] & 0xc0 == 0x80) || b[0] == 0xff
        }
        guard b.count == 4 else { return true }
        switch b[0] {
        case 0, 10, 127: return true
        case 100: return b[1] & 0xc0 == 64
        case 169: return b[1] == 254
        case 172: return b[1] & 0xf0 == 16
        case 192: return b[1] == 168
        default: return b[0] >= 224
        }
    }

    /// Whether any address `host` resolves to is private. Blocks on the lookup. A host that does not
    /// resolve is not private; the request to it fails by itself.
    static func isPrivate(host: String?) -> Bool {
        guard let host = host?.trimmingCharacters(in: CharacterSet(charactersIn: "[]")), !host.isEmpty else { return false }
        var hints = addrinfo()
        hints.ai_socktype = SOCK_STREAM
        var list: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, nil, &hints, &list) == 0 else { return false }
        defer { freeaddrinfo(list) }
        var next = list
        while let info = next?.pointee {
            var bytes: [UInt8] = []
            if info.ai_family == AF_INET {
                info.ai_addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { bytes = withUnsafeBytes(of: $0.pointee.sin_addr) { Array($0) } }
            } else if info.ai_family == AF_INET6 {
                info.ai_addr.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { bytes = withUnsafeBytes(of: $0.pointee.sin6_addr) { Array($0) } }
            }
            if isPrivate(bytes) { return true }
            next = info.ai_next
        }
        return false
    }
}

/// File downloads for every store, through one delegate session. The app passes a background
/// configuration, so a download that has started finishes while the app is suspended, or after the
/// system closed it; the file lands under its key, and the next request for that key returns it
/// without downloading again. A task's description is its destination relative to the base
/// directory, so a task that outlives the process still knows where its file goes.
public final class Downloads: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let baseDir: URL
    private let queue: OperationQueue = {
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        return queue
    }()
    private var session: URLSession!
    private let lock = NSLock()
    private var running: [String: URLSessionDownloadTask] = [:]
    private var waiters: [Int: [CheckedContinuation<Void, Error>]] = [:]
    private var moved: Set<Int> = []
    /// Tasks of a server that is itself on a private network. Not kept across launches: a download
    /// that outlives the process is held to the internet rule, and at worst is fetched again.
    private var privateOk: Set<Int> = []
    /// Main thread only: the completion iOS hands the app when it relaunches it for background events.
    public var eventsFinished: (() -> Void)?

    init(baseDir: URL, configuration: URLSessionConfiguration) {
        self.baseDir = baseDir
        super.init()
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
    }

    /// Downloads `url` to `relative` under the base directory, or joins the download already going
    /// there. Returns at once when the file is already there (a download that finished while nobody
    /// waited); the caller checks its digest either way.
    func download(_ url: URL, to relative: String, privateOk: Bool = false) async throws {
        try await withCheckedThrowingContinuation { (waiter: CheckedContinuation<Void, Error>) in
            lock.lock()
            defer { lock.unlock() }
            if let task = running[relative] {
                waiters[task.taskIdentifier, default: []].append(waiter)
            } else if FileManager.default.fileExists(atPath: baseDir.appendingPathComponent(relative).path) {
                waiter.resume()
            } else {
                var request = URLRequest(url: url)
                request.httpShouldHandleCookies = false
                let task = session.downloadTask(with: request)
                task.taskDescription = relative
                running[relative] = task
                waiters[task.taskIdentifier] = [waiter]
                if privateOk { self.privateOk.insert(task.taskIdentifier) }
                task.resume()
            }
        }
    }

    /// Cancels every download into `prefix` (one store's files directory, with its trailing slash) and
    /// waits until no completion can still be moving a file there, so a wipe that follows leaves
    /// nothing behind. Completions never create a directory, so one that arrives later finds none.
    func cancel(under prefix: String) async {
        for task in await session.allTasks where task.taskDescription?.hasPrefix(prefix) == true { task.cancel() }
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in queue.addOperation { done.resume() } }
    }

    private func reachable(_ url: URL?, for task: URLSessionTask) -> Bool {
        lock.withLock { privateOk.contains(task.taskIdentifier) } || !Reach.isPrivate(host: url?.host)
    }

    // MARK: URLSessionDownloadDelegate (on `queue`)

    public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let relative = downloadTask.taskDescription,
              let http = downloadTask.response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              // A background session follows redirects without asking, so where it ended is checked here.
              reachable(http.url, for: downloadTask) else { return }
        let dest = baseDir.appendingPathComponent(relative)
        let fm = FileManager.default
        guard fm.fileExists(atPath: dest.deletingLastPathComponent().path) else { return }
        try? fm.removeItem(at: dest)
        guard (try? fm.moveItem(at: location, to: dest)) != nil else { return }
        Store.protect(dest)
        lock.withLock { _ = moved.insert(downloadTask.taskIdentifier) }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let (done, ok) = lock.withLock {
            if let relative = task.taskDescription, running[relative] === task { running[relative] = nil }
            privateOk.remove(task.taskIdentifier)
            return (waiters.removeValue(forKey: task.taskIdentifier) ?? [], moved.remove(task.taskIdentifier) != nil)
        }
        for waiter in done {
            if ok { waiter.resume() } else { waiter.resume(throwing: error ?? StoreError.io("Download failed.")) }
        }
    }

    /// Only plain https hops, and none to a private address for a server on the internet. A background
    /// session follows redirects by itself; App Transport Security still refuses plain http there, and
    /// a file that ended at a private address is dropped when it finishes.
    public func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                           newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(request.url?.scheme?.lowercased() == "https" && reachable(request.url, for: task) ? request : nil)
    }

    public func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async { [self] in
            let finished = eventsFinished
            eventsFinished = nil
            finished?()
        }
    }
}
