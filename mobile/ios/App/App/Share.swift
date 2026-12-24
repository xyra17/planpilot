import Social
import UniformTypeIdentifiers
final class ShareController: SLComposeServiceViewController {
    private var loading = true
    override func viewDidLoad() {
        super.viewDidLoad()
        title="存入 PlanPilot 收件箱"
        guard let item=(extensionContext?.inputItems as? [NSExtensionItem])?.first?.attachments?.first else {loading=false;validateContent();return}
        let type=[UTType.image, .url, .plainText].first{item.hasItemConformingToTypeIdentifier($0.identifier)}
        guard let type else {loading=false;validateContent();return}
        item.loadDataRepresentation(forTypeIdentifier:type.identifier){[weak self] data,_ in
            var text=""
            if let data {
                if type == .image {text=(try? Exchange.recognize(data)) ?? ""}
                else if type == .url {text=URL(dataRepresentation:data,relativeTo:nil)?.absoluteString ?? ""}
                else {text=String(data:data,encoding:.utf8) ?? ""}
            }
            let incoming=text
            DispatchQueue.main.async {
                guard let self else{return}
                let existing=self.textView.text ?? ""
                if !incoming.isEmpty && !existing.contains(incoming){self.textView.text=[existing,incoming].filter{!$0.isEmpty}.joined(separator:"\n")}
                self.loading=false
                if self.textView.text.isEmpty{self.title="未识别到文字，请手动填写"}
                self.validateContent()
            }
        }
    }
    override func isContentValid()->Bool { !loading && !(contentText ?? "").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && (contentText ?? "").count <= 20000 }
    override func didSelectPost() {
        guard isContentValid(),Exchange.put(contentText) else {title="未能保存，请重试";return}
        extensionContext?.completeRequest(returningItems:[],completionHandler:nil)
    }
}
