import CryptoKit
import Foundation
import LotLogic
import Security

struct StatusDTO: Codable {
    var app: String
    var version: String
    var platform: String
    var modelConfigured: Bool
    var allowPhoneChat: Bool
    var allowPhoneDelegate: Bool
    var activeTasks: Int
}

struct MemoLinkMessage: Codable, Identifiable {
    var id: Int
    var excerpt: String
}

struct MemoLinkTask: Codable, Identifiable {
    var id: String
    var title: String
    var status: String
}

struct MemoLinks: Codable {
    var messages: [MemoLinkMessage]
    var tasks: [MemoLinkTask]
}

struct MemoDTO: Codable, Identifiable {
    var id: String
    var content: String
    var dueAt: String?
    var status: String
    var source: String
    var createdAt: String
    var updatedAt: String
    var links: MemoLinks?
}

struct MessageDTO: Codable, Identifiable {
    var id: Int
    var role: String
    var content: String
    var source: String
    var createdAt: String
}

struct TaskDTO: Codable, Identifiable {
    var id: String
    var title: String
    var status: String
    var progress: String?
    var summary: String?
    var error: String?
    var cwd: String
    var updatedAt: String
}

struct PairDTO: Codable {
    var token: String
    var deviceId: String
    var tokenType: String
}

struct MemoBox: Codable { var memo: MemoDTO }
struct MemoList: Codable { var memos: [MemoDTO] }
struct MessageList: Codable { var messages: [MessageDTO] }
struct TaskList: Codable { var tasks: [TaskDTO] }
struct StopBox: Codable {
    var accepted: Bool
    var confirmed: Bool?
    var message: String?
    var task: TaskDTO?
}
struct ChatBox: Codable { var accepted: Bool }
struct ApiError: Codable { var error: String; var message: String }

enum LotClientError: LocalizedError {
    case badURL
    case http(Int, String)
    var errorDescription: String? {
        switch self {
        case .badURL: return "电脑地址无法解析"
        case .http(_, let message): return message
        }
    }
}

final class PinnedSession: NSObject, URLSessionDelegate {
    let fingerprint: String

    init(fingerprint: String) {
        self.fingerprint = fingerprint
    }

    // TN2232：useCredential 会忽略信任对象原来的评估结果。因此只在 decidePinnedTrust
    // 同时接受指纹、有效期和本次请求的主机名之后才放行。主机名用 protectionSpace.host，
    // 不用证书里的另一个名字去顶替。读不到有效期或使用者可选名称时取消，不改成接受。
    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        guard let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              let presented = presentedLeaf(leaf) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let decision = decidePinnedTrust(
            userConfirmedFingerprint: fingerprint,
            leaf: presented,
            requestedHost: challenge.protectionSpace.host,
            now: Date()
        )
        if decision == .usePinnedCredential {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }
}

private func presentedLeaf(_ certificate: SecCertificate) -> PresentedLeaf? {
    let digest = SHA256.hash(data: SecCertificateCopyData(certificate) as Data)
        .map { String(format: "%02x", $0) }
        .joined()
    var error: Unmanaged<CFError>?
    guard let values = SecCertificateCopyValues(certificate, nil, &error) as? [String: Any] else { return nil }
    guard let notBefore = certificateDate(values, "Not Valid Before"),
          let notAfter = certificateDate(values, "Not Valid After") else {
        return nil
    }
    let names = certificateNames(values["Subject Alternative Name"])
    return PresentedLeaf(
        sha256Hex: digest,
        notBefore: notBefore,
        notAfter: notAfter,
        dnsNames: names.dns,
        ipAddresses: names.ips
    )
}

private func certificateDate(_ values: [String: Any], _ key: String) -> Date? {
    guard let entry = values[key] as? [String: Any] else { return nil }
    if let date = entry[kSecPropertyKeyValue as String] as? Date { return date }
    return nil
}

private func certificateNames(_ raw: Any?) -> (dns: [String], ips: [String]) {
    guard let entry = raw as? [String: Any],
          let items = entry[kSecPropertyKeyValue as String] as? [[String: Any]] else {
        return ([], [])
    }
    var dns: [String] = []
    var ips: [String] = []
    for item in items {
        let label = (item[kSecPropertyKeyLabel as String] as? String) ?? ""
        guard let value = item[kSecPropertyKeyValue as String] as? String else { continue }
        if label.localizedCaseInsensitiveContains("DNS") { dns.append(value) }
        if label.localizedCaseInsensitiveContains("IP") { ips.append(value) }
    }
    return (dns, ips)
}

struct LotClient {
    var base: URL
    var token: String?
    private let pin: PinnedSession
    private let session: URLSession

    init(base: URL, token: String?, fingerprint: String) {
        self.base = base
        self.token = token
        let pin = PinnedSession(fingerprint: fingerprint)
        self.pin = pin
        self.session = URLSession(configuration: .ephemeral, delegate: pin, delegateQueue: nil)
    }

    func get<T: Decodable>(_ path: String) async throws -> T {
        try await send(path, method: "GET", body: nil)
    }

    func post<T: Decodable>(_ path: String, body: [String: Any]) async throws -> T {
        try await send(path, method: "POST", body: body)
    }

    private func send<T: Decodable>(_ path: String, method: String, body: [String: Any]?) async throws -> T {
        guard let url = URL(string: path, relativeTo: base) else { throw LotClientError.badURL }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 20
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: request)
        let http = response as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        if !(200..<300).contains(status) {
            let message = (try? JSONDecoder().decode(ApiError.self, from: data).message) ?? "电脑拒绝了请求（\(status)）"
            throw LotClientError.http(status, message)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}
