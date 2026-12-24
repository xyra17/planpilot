import Capacitor
import UserNotifications
@objc(PlanAlerts)
final class PlanAlerts: CAPPlugin,CAPBridgedPlugin {
    let identifier="PlanAlerts"
    let jsName="PlanAlerts"
    let pluginMethods:[CAPPluginMethod]=["allow","replace"].map{CAPPluginMethod(name:$0,returnType:CAPPluginReturnPromise)}
    private let center=UNUserNotificationCenter.current()
    private var generation=0
    @objc func allow(_ call: CAPPluginCall) {
        center.requestAuthorization(options:[.alert,.sound]){ok,_ in
            if ok {call.resolve()}else{call.reject("请先在系统设置中允许 PlanPilot 发送通知，或关闭此提醒。")}
        }
    }
    @objc func replace(_ call:CAPPluginCall){
        let entries=call.getArray("events") as? [[String:Any]] ?? []
        DispatchQueue.main.async {
            self.generation+=1
            let current=self.generation
            self.center.getPendingNotificationRequests{previous in
                DispatchQueue.main.async {
                    guard current==self.generation else{call.resolve();return}
                    let ids=Set(entries.compactMap{$0["id"] as? String}.map{"plan."+$0})
                    self.center.removePendingNotificationRequests(withIdentifiers:previous.map{$0.identifier}.filter{$0.hasPrefix("plan.") && !ids.contains($0)})
                    let group=DispatchGroup()
                    var failed=false
                    for entry in entries.prefix(60){
                        guard let id=entry["id"] as? String,let at=entry["at"] as? Double,let title=entry["title"] as? String else{continue}
                        let delay=at/1000-Date().timeIntervalSince1970
                        if delay<=0{continue}
                        let content=UNMutableNotificationContent()
                        content.title="PlanPilot";content.body=title;content.sound = .default;content.categoryIdentifier="TASK"
                        let trigger=UNTimeIntervalNotificationTrigger(timeInterval:max(1,delay),repeats:false)
                        group.enter()
                        self.center.add(UNNotificationRequest(identifier:"plan."+id,content:content,trigger:trigger)){error in
                            DispatchQueue.main.async{if error != nil{failed=true};group.leave()}
                        }
                    }
                    group.notify(queue:.main){if failed{call.reject("部分提醒未能安排，请检查系统权限。")}else{call.resolve()}}
                }
            }
        }
    }
}
