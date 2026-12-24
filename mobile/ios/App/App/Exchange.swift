import Foundation
import Security
import Vision
import UIKit

// A dedicated shared group is separate from the app-only DeepSeek credential.
enum Exchange {
    static func query(_ service: String, _ id: String? = nil) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String:kSecClassGenericPassword, kSecAttrService as String:"cn.planpilot."+service,
            kSecAttrAccessGroup as String: Bundle.main.object(forInfoDictionaryKey:"ExchangeGroup") as? String ?? ""]
        if let id {q[kSecAttrAccount as String] = id}
        return q
    }
    static func put(_ text: String, _ service: String = "incoming", _ id: String = UUID().uuidString) -> Bool {
        let q=query(service,id)
        let fields: [String:Any] = [kSecValueData as String:Data(text.utf8), kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status=SecItemAdd(q.merging(fields){_,n in n} as CFDictionary,nil)
        return status == errSecSuccess || (status == errSecDuplicateItem && SecItemUpdate(q as CFDictionary,fields as CFDictionary) == errSecSuccess)
    }
    static func read(_ service: String = "incoming") -> [[String:String]] {
        var q=query(service)
        q[kSecReturnAttributes as String]=true
        q[kSecReturnData as String]=true
        q[kSecMatchLimit as String]=kSecMatchLimitAll
        var raw: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary,&raw)==errSecSuccess,let rows=raw as? [[String:Any]] else{return []}
        return rows.compactMap{row in
            guard let id=row[kSecAttrAccount as String] as? String, let data=row[kSecValueData as String] as? Data,let value=String(data:data,encoding:.utf8) else{return nil}
            return ["id":id,"text":value]
        }
    }
    static func remove(_ service:String,_ id:String){SecItemDelete(query(service,id) as CFDictionary)}
    static func recognize(_ data:Data) throws ->String {
        let request=VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages=["zh-Hans","en-US"]
        request.usesLanguageCorrection=true
        try VNImageRequestHandler(data:data,options:[:]).perform([request])
        return (request.results ?? []).compactMap{$0.topCandidates(1).first?.string}.joined(separator:"\n")
    }
}
