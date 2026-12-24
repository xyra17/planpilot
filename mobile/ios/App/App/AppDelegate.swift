import UIKit
import Capacitor
import UserNotifications

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let later=UNNotificationAction(identifier:"later",title:"10 分钟后提醒",options:[])
        let center=UNUserNotificationCenter.current()
        center.delegate=self
        center.setNotificationCategories([UNNotificationCategory(identifier:"TASK",actions:[later],intentIdentifiers:[],options:[])])
        PrivacyGate.shared.cover(window,lock:true)
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        PrivacyGate.shared.cover(window,lock:false)
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        PrivacyGate.shared.cover(window,lock:true)
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        PrivacyGate.shared.unlock()
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}

// A registered, local-only Capacitor plugin keeps haptics optional in browsers.
final class PlanViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PlanFeedbackPlugin())
        bridge?.registerPluginInstance(PocketCapture())
        bridge?.registerPluginInstance(PlanAlerts())
        bridge?.registerPluginInstance(SystemTools())
        let pilo = PiloCloudPlugin()
        bridge?.registerPluginInstance(pilo)
        PrivacyGate.shared.cover(view.window,lock:true)
    }
}

@objc(PlanFeedbackPlugin)
final class PlanFeedbackPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PlanFeedbackPlugin"
    let jsName = "PlanFeedback"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "tap", returnType: CAPPluginReturnPromise)
    ]

    @objc func tap(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            call.resolve()
        }
    }
}

extension AppDelegate: UNUserNotificationCenterDelegate {
    func userNotificationCenter(_ center:UNUserNotificationCenter,willPresent notification:UNNotification,withCompletionHandler completionHandler:@escaping (UNNotificationPresentationOptions)->Void){completionHandler([.banner,.sound])}
    func userNotificationCenter(_ center:UNUserNotificationCenter,didReceive response:UNNotificationResponse,withCompletionHandler completionHandler:@escaping ()->Void){
        if response.actionIdentifier=="later"{
            let request=response.notification.request
            center.add(UNNotificationRequest(identifier:"later."+request.identifier,content:request.content,trigger:UNTimeIntervalNotificationTrigger(timeInterval:600,repeats:false))){_ in completionHandler()}
        }else{completionHandler()}
    }
}
