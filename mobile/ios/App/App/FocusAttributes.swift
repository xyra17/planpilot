import Foundation
import ActivityKit
@available(iOS 16.2,*)
struct FocusAttributes: ActivityAttributes {
    struct ContentState: Codable,Hashable {let start:Date;let end:Date}
    let title:String
}
