import Capacitor
import WidgetKit
import ActivityKit
import LocalAuthentication

final class PrivacyGate:NSObject {
    static let shared=PrivacyGate()
    var enabled:Bool {UserDefaults.standard.bool(forKey:"privateWorkspace")}
    private weak var shade:UIView?
    private var busy=false
    private var locked=false
    func cover(_ window:UIWindow?,lock:Bool){
        guard enabled,let w=window else{return}
        locked = lock || locked
        if let shade {w.bringSubviewToFront(shade);return}
        let backdrop=UIView(frame:w.bounds)
        backdrop.backgroundColor=UIColor(red:0.12,green:0.1,blue:0.19,alpha:1)
        backdrop.autoresizingMask=[.flexibleWidth,.flexibleHeight]
        let button=UIButton(type:.system)
        button.setTitle("解锁 PlanPilot",for:.normal)
        button.setTitleColor(.white,for:.normal)
        button.titleLabel?.font = .systemFont(ofSize:20,weight:.medium)
        button.frame=CGRect(x:0,y:0,width:230,height:58)
        button.center=backdrop.center
        button.autoresizingMask=[.flexibleLeftMargin,.flexibleRightMargin,.flexibleTopMargin,.flexibleBottomMargin]
        button.addTarget(self,action:#selector(unlock),for:.touchUpInside)
        backdrop.addSubview(button);w.addSubview(backdrop);shade=backdrop
    }
    @objc func unlock(){
        guard !busy,shade != nil else{return}
        if !locked{shade?.removeFromSuperview();return}
        verify{ok in
            if ok && UIApplication.shared.applicationState != .background{
                self.locked=false;self.shade?.removeFromSuperview()
            }
        }
    }
    func verify(_ done:@escaping(Bool)->Void){
        guard !busy else{done(false);return}
        busy=true
        let context=LAContext()
        context.evaluatePolicy(.deviceOwnerAuthentication,localizedReason:"确认身份后访问 PlanPilot"){ok,_ in
            DispatchQueue.main.async{self.busy=false;done(ok)}
        }
    }
}

@objc(SystemTools)
final class SystemTools:CAPPlugin,CAPBridgedPlugin{
    let identifier="SystemTools"
    let jsName="SystemTools"
    let pluginMethods:[CAPPluginMethod]=["settings","update","snapshot","focus"].map{CAPPluginMethod(name:$0,returnType:CAPPluginReturnPromise)}
    override func load(){
        NotificationCenter.default.addObserver(self,selector:#selector(shortcut),name:Notification.Name("shortcutReady"),object:nil)
    }
    @objc private func shortcut(){notifyListeners("incoming",data:[:],retainUntilConsumed:true)}
    @objc func settings(_ call:CAPPluginCall){
        call.resolve(["locked":PrivacyGate.shared.enabled,"widget":UserDefaults.standard.bool(forKey:"showPlanWidget")])
    }
    @objc func update(_ call:CAPPluginCall){
        DispatchQueue.main.async{
            let gate=PrivacyGate.shared
            let apply={
                if let value=call.getBool("locked"){UserDefaults.standard.set(value,forKey:"privateWorkspace")}
                if let value=call.getBool("widget"){UserDefaults.standard.set(value,forKey:"showPlanWidget")}
                if gate.enabled || !UserDefaults.standard.bool(forKey:"showPlanWidget"){
                    Exchange.remove("today","day")
                    WidgetCenter.shared.reloadAllTimelines()
                }
                self.settings(call)
            }
            if call.getBool("locked") != nil {gate.verify{ok in if ok {apply()}else{call.reject("未通过身份验证，设置未改动。")}}}
            else{apply()}
        }
    }
    @objc func snapshot(_ call:CAPPluginCall){
        guard !PrivacyGate.shared.enabled,UserDefaults.standard.bool(forKey:"showPlanWidget"),let payload=call.getString("payload") else{call.resolve();return}
        guard Exchange.put(payload,"today","day") else{call.reject("更新小组件数据失败。");return}
        WidgetCenter.shared.reloadTimelines(ofKind:"PlanToday")
        call.resolve()
    }
    @objc func focus(_ call:CAPPluginCall){
        guard #available(iOS 16.2,*) else{call.resolve();return}
        let data=call.getObject("focus")
        Task { @MainActor in
            let end=Date(timeIntervalSince1970:(data?["end"] as? Double ?? 0)/1000)
            let start=Date(timeIntervalSince1970:(data?["start"] as? Double ?? 0)/1000)
            let name=PrivacyGate.shared.enabled ? "专注中":String((data?["title"] as? String ?? "专注").prefix(70))
            for a in Activity<FocusAttributes>.activities{
                if a.content.state.end==end && a.attributes.title==name && end>Date() {call.resolve();return}
                await a.end(nil,dismissalPolicy:.immediate)
            }
            guard end>Date(),start<end,ActivityAuthorizationInfo().areActivitiesEnabled else{call.resolve();return}
            do{
                let state=FocusAttributes.ContentState(start:start,end:end)
                _=try Activity.request(attributes:FocusAttributes(title:name),content:ActivityContent(state:state,staleDate:end),pushType:nil)
                call.resolve()
            }catch{call.reject("系统未开启实时活动，应用内计时继续。")}
        }
    }
}
