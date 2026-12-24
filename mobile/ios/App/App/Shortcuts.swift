import AppIntents
import Foundation
@available(iOS 16.0,*)
struct CaptureIntent:AppIntent{
    static var title:LocalizedStringResource="快速记录"
    static var description=IntentDescription("将文字存入 PlanPilot 的手机收件箱。")
    @Parameter(title:"内容",requestValueDialog:"想记下什么？") var content:String
    func perform() async throws ->some IntentResult & ProvidesDialog {
        let text=content.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !text.isEmpty,text.count<=20000,Exchange.put(text) else{return .result(dialog:"未保存，请检查记录内容。")}
        return .result(dialog:"已放入 PlanPilot 收件箱。")
    }
}
@available(iOS 16.0,*)
struct PlanTaskIntent:AppIntent{
    static var title:LocalizedStringResource="创建任务"
    static var openAppWhenRun=true
    @Parameter(title:"任务",requestValueDialog:"需要安排什么任务？") var titleText:String
    @MainActor func perform()async throws->some IntentResult & ProvidesDialog{
        let text=titleText.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !text.isEmpty,text.count<=500,Exchange.put(text,"incoming","task-"+UUID().uuidString) else{return .result(dialog:"请提供简短的任务标题。")}
        NotificationCenter.default.post(name:Notification.Name("shortcutReady"),object:nil)
        return .result(dialog:"请在 PlanPilot 确认任务日期并保存。")
    }
}
@available(iOS 16.0,*)
struct PocketShortcuts:AppShortcutsProvider{
    static var appShortcuts:[AppShortcut]{
        AppShortcut(intent:CaptureIntent(),phrases:["用\(.applicationName)快速记录","在\(.applicationName)记一笔"],shortTitle:"快速记录",systemImageName:"square.and.pencil")
        AppShortcut(intent:PlanTaskIntent(),phrases:["用\(.applicationName)创建任务"],shortTitle:"创建任务",systemImageName:"checklist")
    }
}
