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
    var revision: Int?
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

    // iOS 可用的接口：SecTrustCopyCertificateChain（iOS 15+）、SecCertificateCopyData、
    // SecPolicyCreateSSL、SecTrustSetAnchorCertificates、SecTrustSetAnchorCertificatesOnly、
    // SecTrustSetNetworkFetchAllowed（iOS 7+）、SecTrustEvaluateWithError（iOS 12+）、CryptoKit SHA256（iOS 13+）。
    // 不用 SecCertificateCopyValues / kSecPropertyKey*，那些只在 macOS 10.7 及以后。
    // 苹果 TN2232：useCredential 会忽略信任对象里原来的评估结果，所以评估失败时不能调用它。
    // 主机名用这次连接的 protectionSpace.host，不用证书里的另一个名字去顶替。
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
        let host = challenge.protectionSpace.host
        guard !host.isEmpty,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let digest = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
            .map { String(format: "%02x", $0) }
            .joined()
        let pinMatches = leafPinMatches(userConfirmedFingerprint: fingerprint, leafSha256Hex: digest)
        guard pinMatches else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let policy = SecPolicyCreateSSL(true, host as CFString)
        guard SecTrustSetPolicies(trust, [policy] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        SecTrustSetNetworkFetchAllowed(trust, false)
        var error: CFError?
        let evaluated = SecTrustEvaluateWithError(trust, &error)
        if credentialAfterSystemTrust(pinMatches: pinMatches, systemEvaluationSucceeded: evaluated) == .usePinnedCredential {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }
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
