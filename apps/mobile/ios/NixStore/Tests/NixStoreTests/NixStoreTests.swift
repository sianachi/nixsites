import Foundation
import XCTest
@testable import NixStore

final class NixStoreTests: XCTestCase {
    var dir: URL!

    override func setUp() {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("nix-store-test-\(UUID().uuidString)")
    }
    override func tearDown() { try? FileManager.default.removeItem(at: dir) }

    func call(_ stores: Stores, _ origin: String, _ request: [String: Any]) async throws -> [String: Any] {
        try await stores.handle(origin: origin, request: request)
    }
    func call(_ stores: Stores, _ request: [String: Any]) async throws -> [String: Any] {
        try await call(stores, "https://a.example", request)
    }

    func testValueRoundTripIncludingBlobs() async throws {
        let stores = Stores(baseDir: dir)
        _ = try await call(stores, ["op": "execute", "sql": "CREATE TABLE t(a, b, c, d, e)"])
        let blob = Data([0, 1, 2, 255])
        _ = try await call(stores, ["op": "execute", "sql": "INSERT INTO t VALUES (?,?,?,?,?)",
                                    "params": [NSNull(), 42, 1.5, "héllo", ["$b64": blob.base64EncodedString()]]])
        let rows = try await call(stores, ["op": "execute", "sql": "SELECT * FROM t"])["rows"] as! [[String: Any]]
        XCTAssertEqual(rows.count, 1)
        XCTAssertTrue(rows[0]["a"] is NSNull)
        XCTAssertEqual(rows[0]["b"] as? Int64, 42)
        XCTAssertEqual(rows[0]["c"] as? Double, 1.5)
        XCTAssertEqual(rows[0]["d"] as? String, "héllo")
        XCTAssertEqual((rows[0]["e"] as? [String: String])?["$b64"], blob.base64EncodedString())
    }

    /// The page's sync statements that lean on newer SQLite: JSON table functions and RETURNING.
    func testJsonPageStatementsAndDeleteReturning() async throws {
        let s = Store(origin: "https://a.example", baseDir: dir)
        _ = try await s.execute("CREATE TABLE stage(workspace_id TEXT, id TEXT, snapshot TEXT, PRIMARY KEY(workspace_id, id))")
        let tx = try await s.begin()
        let page = #"[["a","{\"id\":\"a\",\"title\":\"é\\n\"}"],["b","{\"id\":\"b\"}"]]"#
        _ = try await s.execute(
            "INSERT INTO stage(workspace_id,id,snapshot) SELECT ?, json_extract(value,'$[0]'), json_extract(value,'$[1]') FROM json_each(?) WHERE true ON CONFLICT(workspace_id,id) DO UPDATE SET snapshot=excluded.snapshot",
            [.text("w"), .text(page)], tx: tx)
        let held = try await s.execute("SELECT id, snapshot FROM stage WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id", [.text(#"["a","b","c"]"#)], tx: tx)
        XCTAssertEqual(held.map { $0["id"] }, [.text("a"), .text("b")])
        XCTAssertEqual(held[0]["snapshot"], .text(#"{"id":"a","title":"é\n"}"#))
        let gone = try await s.execute("DELETE FROM stage WHERE id=? RETURNING id", [.text("a")], tx: tx)
        XCTAssertEqual(gone.map { $0["id"] }, [.text("a")])
        let none = try await s.execute("DELETE FROM stage WHERE id=? RETURNING id", [.text("zz")], tx: tx)
        XCTAssertTrue(none.isEmpty)
        try await s.commit(tx)
    }

    func testTransactionCommitRollbackAndWrongId() async throws {
        let s = Store(origin: "https://a.example", baseDir: dir)
        _ = try await s.execute("CREATE TABLE t(a)")
        let tx = try await s.begin()
        _ = try await s.execute("INSERT INTO t VALUES (1)", tx: tx)
        try await s.rollback(tx)
        let n = try await s.execute("SELECT count(*) AS n FROM t")
        XCTAssertEqual(n[0]["n"], .int(0))
        do { _ = try await s.execute("SELECT 1", tx: tx); XCTFail("stale tx accepted") } catch {}
        let tx2 = try await s.begin()
        _ = try await s.execute("INSERT INTO t VALUES (2)", tx: tx2)
        try await s.commit(tx2)
        let m = try await s.execute("SELECT count(*) AS n FROM t")
        XCTAssertEqual(m[0]["n"], .int(1))
    }

    func testRequestsWithoutTxWaitInOrder() async throws {
        let s = Store(origin: "https://a.example", baseDir: dir)
        _ = try await s.execute("CREATE TABLE t(a)")
        let tx = try await s.begin()
        let order = Order()
        let second = Task { // queued behind the open transaction
            try await s.begin().tap { await order.add("begin2"); try await s.commit($0) }
        }
        let reader = Task {
            let rows = try await s.execute("SELECT count(*) AS n FROM t")
            await order.add("read")
            return rows
        }
        try await Task.sleep(nanoseconds: 100_000_000)
        let early = await order.items
        XCTAssertEqual(early, [])
        _ = try await s.execute("INSERT INTO t VALUES (1)", tx: tx)
        try await s.commit(tx)
        _ = try await second.value
        let rows = try await reader.value
        XCTAssertEqual(rows[0]["n"], .int(1)) // saw the committed row, never the open tx's state early
        let done = await order.items
        XCTAssertEqual(Set(done), ["begin2", "read"])
    }

    func testIdleTransactionRollsBackAndIdIsRefused() async throws {
        let s = Store(origin: "https://a.example", baseDir: dir, idleTimeout: 0.2)
        _ = try await s.execute("CREATE TABLE t(a)")
        let tx = try await s.begin()
        _ = try await s.execute("INSERT INTO t VALUES (1)", tx: tx)
        let rows = try await s.execute("SELECT count(*) AS n FROM t") // waits for the timeout
        XCTAssertEqual(rows[0]["n"], .int(0))
        do { try await s.commit(tx); XCTFail("commit after timeout") } catch {}
    }

    func testBatchIsAtomic() async throws {
        let s = Store(origin: "https://a.example", baseDir: dir)
        _ = try await s.execute("CREATE TABLE t(a INTEGER PRIMARY KEY)")
        try await s.batch([("INSERT INTO t VALUES (?)", [[.int(1)], [.int(2)]])])
        do {
            try await s.batch([("INSERT INTO t VALUES (?)", [[.int(3)], [.int(1)]])]) // duplicate key
            XCTFail("expected failure")
        } catch {}
        let rows = try await s.execute("SELECT count(*) AS n FROM t")
        XCTAssertEqual(rows[0]["n"], .int(2))
        let tx = try await s.begin() // the gate was released
        try await s.rollback(tx)
    }

    func testOriginsAreIsolated() async throws {
        let stores = Stores(baseDir: dir)
        _ = try await call(stores, "https://a.example", ["op": "execute", "sql": "CREATE TABLE t(a)"])
        _ = try await call(stores, "https://a.example", ["op": "execute", "sql": "INSERT INTO t VALUES (1)"])
        do {
            _ = try await call(stores, "https://b.example", ["op": "execute", "sql": "SELECT * FROM t"])
            XCTFail("b saw a's table")
        } catch {}
        try await stores.wipe(origin: "https://b.example")
        let rows = try await call(stores, "https://a.example", ["op": "execute", "sql": "SELECT * FROM t"])["rows"] as! [Any]
        XCTAssertEqual(rows.count, 1)
    }

    func testPageSqlCannotReachOtherFilesOrTheTransactionGate() async throws {
        let stores = Stores(baseDir: dir)
        _ = try await call(stores, "https://b.example", ["op": "execute", "sql": "CREATE TABLE secret(a); INSERT INTO secret VALUES ('b')"])
        let other = dir.appendingPathComponent("\(sha256Hex("https://b.example")).sqlite").path
        let refused = [
            "ATTACH '\(other)' AS v",
            "VACUUM INTO '\(dir.appendingPathComponent("copy.sqlite").path)'",
            "PRAGMA database_list",
            "PRAGMA writable_schema = ON",
            "BEGIN",
            "SAVEPOINT s",
            "PRAGMA journal_mode = OFF",
            "PRAGMA journal_mode = 'memory'",
            "PRAGMA main.journal_mode = DELETE",
            "PRAGMA synchronous = OFF",
            "PRAGMA secure_delete = 0",
            "SELECT fts3_tokenizer('simple')",
            "SELECT \"FTS3_tokenizer\"('simple')",
        ]
        for sql in refused {
            do {
                _ = try await call(stores, "https://a.example", ["op": "execute", "sql": sql])
                XCTFail("allowed: \(sql)")
            } catch {}
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("copy.sqlite").path))
        // What the mirror opens with still passes, and the journal stays on.
        for sql in ["PRAGMA foreign_keys=ON", "PRAGMA journal_mode=WAL", "PRAGMA synchronous=FULL", "PRAGMA secure_delete=ON"] {
            _ = try await call(stores, "https://a.example", ["op": "execute", "sql": sql])
        }
        let mode = try await call(stores, "https://a.example", ["op": "execute", "sql": "PRAGMA journal_mode"])["rows"] as! [Any]
        XCTAssertTrue(String(describing: mode).contains("wal"), String(describing: mode))
        for sql in ["PRAGMA foreign_keys=ON", "PRAGMA journal_mode=WAL", "PRAGMA synchronous=FULL", "PRAGMA secure_delete=ON"] {
            _ = try await call(stores, "https://a.example", ["op": "execute", "sql": sql])
        }
        // The store's own transactions still work.
        let tx = try await call(stores, "https://a.example", ["op": "begin"])["tx"] as! String
        _ = try await call(stores, "https://a.example", ["op": "execute", "sql": "CREATE TABLE t(a)", "tx": tx])
        _ = try await call(stores, "https://a.example", ["op": "commit", "tx": tx])
    }

    func testFilesUsageAndWipe() async throws {
        let stores = Stores(baseDir: dir)
        let s = await stores.store("https://a.example")
        _ = try await call(stores, ["op": "execute", "sql": "CREATE TABLE t(a)"])
        try await s.filePut("../weird/key", data: Data(repeating: 7, count: 1000))
        let got = try await call(stores, ["op": "fileGet", "key": "../weird/key"])
        XCTAssertEqual(Data(base64Encoded: got["data"] as! String)?.count, 1000)
        let missing = try await call(stores, ["op": "fileGet", "key": "nope"])
        XCTAssertTrue(missing["data"] is NSNull)
        let u = try await call(stores, ["op": "usage"])
        XCTAssertEqual(u["fileBytes"] as? Int64, 1000)
        XCTAssertGreaterThan(u["databaseBytes"] as! Int64, 0)
        _ = try await call(stores, ["op": "fileDelete", "key": "../weird/key"])
        let after = try await call(stores, ["op": "usage"])
        XCTAssertEqual(after["fileBytes"] as? Int64, 0)
        try await s.filePut("k", data: Data([1]))
        _ = try await call(stores, ["op": "wipe"])
        let left = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        XCTAssertEqual(left, [])
    }

    func testDownloadRefusesNonHttps() async throws {
        let stores = Stores(baseDir: dir)
        do {
            _ = try await call(stores, ["op": "fileDownload", "key": "k", "url": "http://example.com/x"])
            XCTFail("http accepted")
        } catch {}
    }

    func testDownloadableIsHttpsOrThisMachineInDebug() {
        let ok = { (text: String) in Store.downloadable(URL(string: text)!) }
        XCTAssertTrue(ok("https://files.example/x"))
        XCTAssertFalse(ok("https://user:pw@files.example/x"))
        XCTAssertFalse(ok("http://files.example/x"))
        XCTAssertFalse(ok("http://localhost.example/x"))
        XCTAssertFalse(ok("file:///etc/hosts"))
        #if DEBUG
        XCTAssertTrue(ok("http://localhost:9000/x"))
        XCTAssertTrue(ok("http://127.0.0.1:9000/x"))
        #endif
    }

    func testDownloadStreamsToFileWithoutCredentials() async throws {
        StubProtocol.seen = nil
        let stores = stubbedStores()
        let r = try await call(stores, ["op": "fileDownload", "key": "k", "url": "https://cdn.example/obj?sig=1"])
        XCTAssertEqual(r["bytes"] as? Int64, 5)
        // SHA-256 of "hello".
        XCTAssertEqual(r["sha256"] as? String, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824")
        XCTAssertNil(StubProtocol.seen?.value(forHTTPHeaderField: "Authorization"))
        XCTAssertNil(StubProtocol.seen?.value(forHTTPHeaderField: "Cookie"))
        let got = try await call(stores, ["op": "fileGet", "key": "k"])
        XCTAssertEqual(Data(base64Encoded: got["data"] as! String), Data("hello".utf8))
    }

    func stubbedStores() -> Stores {
        StubProtocol.count = 0
        StubProtocol.status = 200
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [StubProtocol.self]
        return Stores(baseDir: dir, downloadConfiguration: c)
    }

    func testDownloadJoinsARunningOneAndReusesAFinishedFile() async throws {
        let stores = stubbedStores()
        let request: [String: Any] = ["op": "fileDownload", "key": "k", "url": "https://cdn.example/obj"]
        async let first = call(stores, request)
        async let second = call(stores, request)
        let both = try await [first, second]
        XCTAssertEqual(both.map { $0["bytes"] as? Int64 }, [5, 5])
        // A file that finished while nobody waited (the app was suspended) is returned, not fetched again.
        _ = try await call(stores, request)
        XCTAssertEqual(StubProtocol.count, 1)
    }

    func testDownloadsRefusePrivateAddressesForAServerOnTheInternetOnEveryHop() async throws {
        for host in ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
                     "::1", "[::1]", "::", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:7f00:1", "localhost"] {
            XCTAssertTrue(Reach.isPrivate(host: host), host)
        }
        for host in ["93.184.216.34", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111", "::ffff:1.1.1.1", "", "nowhere.invalid"] {
            XCTAssertFalse(Reach.isPrivate(host: host), host)
        }
        XCTAssertFalse(Reach.isPrivate(host: nil))

        let stores = stubbedStores()
        defer { StubProtocol.redirect = nil; StubProtocol.answersAs = nil }
        func refused(_ url: String, _ key: String) async throws {
            do {
                _ = try await call(stores, ["op": "fileDownload", "key": key, "url": url])
                XCTFail("stored \(url)")
            } catch {}
            let got = try await call(stores, ["op": "fileGet", "key": key])
            XCTAssertTrue(got["data"] is NSNull, url)
        }
        for url in ["https://127.0.0.1/x", "https://[::1]/x", "https://[::ffff:10.0.0.1]/x", "https://169.254.169.254/latest/meta-data", "https://localhost/x"] {
            try await refused(url, url)
        }
        XCTAssertEqual(StubProtocol.count, 0)
        // A redirect the session asks about is not followed.
        StubProtocol.redirect = URL(string: "https://127.0.0.1/x")
        try await refused("https://cdn.example/obj", "r")
        XCTAssertEqual(StubProtocol.count, 1)
        // One it followed by itself (a background session) is not stored.
        StubProtocol.redirect = nil
        StubProtocol.answersAs = URL(string: "https://192.168.1.1/x")
        try await refused("https://cdn.example/obj", "b")
    }

    func testAServerOnAPrivateNetworkMayKeepItsObjectStoreThere() async throws {
        let stores = stubbedStores()
        let r = try await call(stores, "https://localhost", ["op": "fileDownload", "key": "k", "url": "https://192.168.1.1/obj"])
        XCTAssertEqual(r["bytes"] as? Int64, 5)
    }

    func testFailedDownloadStoresNothingAndWipeStopsDownloads() async throws {
        let stores = stubbedStores()
        StubProtocol.status = 403
        do {
            _ = try await call(stores, ["op": "fileDownload", "key": "k", "url": "https://cdn.example/obj"])
            XCTFail("a refused download was stored")
        } catch {}
        let got = try await call(stores, ["op": "fileGet", "key": "k"])
        XCTAssertTrue(got["data"] is NSNull)
        StubProtocol.status = 200
        _ = try await call(stores, ["op": "fileDownload", "key": "k", "url": "https://cdn.example/obj"])
        _ = try await call(stores, ["op": "wipe"])
        XCTAssertEqual((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [], [])
    }

    func testFullTextIndexRunsItsOwnStatementsPastThePageGate() async throws {
        // The mirror's schema sets FTS5 secure-delete; stepping it runs FTS5's internal SQL.
        let stores = Stores(baseDir: dir)
        _ = try await call(stores, ["op": "execute", "sql": "CREATE VIRTUAL TABLE s USING fts5(t)"])
        _ = try await call(stores, ["op": "execute", "sql": "INSERT INTO s(s,rank) VALUES('secure-delete',1)"])
        _ = try await call(stores, ["op": "execute", "sql": "INSERT INTO s(t) VALUES('hello')"])
        let rows = try await call(stores, ["op": "execute", "sql": "SELECT t FROM s WHERE s MATCH 'hello'"])
        XCTAssertEqual((rows["rows"] as? [[String: Any]])?.count, 1)
        do {
            _ = try await call(stores, ["op": "execute", "sql": "PRAGMA data_version"])
            XCTFail("the page itself still may not run other pragmas")
        } catch {}
    }

    func testUnknownOpAndBadParams() async throws {
        let stores = Stores(baseDir: dir)
        do { _ = try await call(stores, ["op": "nope"]); XCTFail() } catch {}
        do { _ = try await call(stores, ["op": "execute", "sql": "SELECT ?"]); XCTFail() } catch {}
    }
}

actor Order { var items: [String] = []; func add(_ s: String) { items.append(s) } }
extension String { func tap(_ f: (String) async throws -> Void) async throws -> String { try await f(self); return self } }

final class StubProtocol: URLProtocol {
    nonisolated(unsafe) static var seen: URLRequest?
    nonisolated(unsafe) static var count = 0
    nonisolated(unsafe) static var status = 200
    /// Where the first request is sent on, and the address a response claims to come from.
    nonisolated(unsafe) static var redirect: URL?
    nonisolated(unsafe) static var answersAs: URL?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.seen = request
        Self.count += 1
        if let to = Self.redirect, request.url != to {
            let moved = HTTPURLResponse(url: request.url!, statusCode: 302, httpVersion: nil, headerFields: ["Location": to.absoluteString])!
            client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: to), redirectResponse: moved)
            // A refused redirect ends with the redirect's own answer.
            client?.urlProtocol(self, didReceive: moved, cacheStoragePolicy: .notAllowed)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        let r = HTTPURLResponse(url: Self.answersAs ?? request.url!, statusCode: Self.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: r, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("hello".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
