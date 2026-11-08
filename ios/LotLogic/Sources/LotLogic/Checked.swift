import Foundation

/// 成功或一句失败提示。String 不能当 Result 的失败类型，用这个类型承载。
public enum Checked<Value: Equatable>: Equatable {
    case success(Value)
    case failure(String)
}
