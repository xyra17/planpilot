import Capacitor
import Speech
import AVFoundation

@objc(PocketCapture)
final class PocketCapture: CAPPlugin, CAPBridgedPlugin {
    let identifier="PocketCapture"
    let jsName="PocketCapture"
    let pluginMethods: [CAPPluginMethod] = ["listen","finish","image","incoming","ack"].map{CAPPluginMethod(name:$0,returnType:CAPPluginReturnPromise)}
    private var engine=AVAudioEngine()
    private var task:SFSpeechRecognitionTask?
    private var request:SFSpeechAudioBufferRecognitionRequest?
    private var callback:CAPPluginCall?
    private var transcript=""
    private var tapped=false
    @objc func incoming(_ call:CAPPluginCall){call.resolve(["items":Exchange.read()])}
    @objc func ack(_ call:CAPPluginCall){for id in call.getArray("ids",String.self) ?? []{Exchange.remove("incoming",id)};call.resolve()}
    @objc func image(_ call:CAPPluginCall){
        DispatchQueue.global(qos:.userInitiated).async{
            guard let value=call.getString("data"),let data=Data(base64Encoded:value),data.count<=15000000,
                  let text=try? Exchange.recognize(data), !text.isEmpty else {call.reject("未识别到文字，请使用清晰的图片。");return}
            call.resolve(["text":text])
        }
    }
    private func stopAudio(){
        engine.stop()
        if tapped{engine.inputNode.removeTap(onBus:0);tapped=false}
        request?.endAudio()
        try? AVAudioSession.sharedInstance().setActive(false,options:.notifyOthersOnDeactivation)
    }
    private func complete(_ message:String){
        guard let call=callback else{return}
        callback=nil;stopAudio();task?.cancel();task=nil;request=nil
        if transcript.isEmpty{call.reject(message)}else{call.resolve(["text":transcript])}
    }
    @objc func finish(_ call:CAPPluginCall){
        DispatchQueue.main.async {
            if let active=self.callback {
                self.stopAudio()
                if self.task == nil {self.complete("授权后请重新长按录音。")}
                DispatchQueue.main.asyncAfter(deadline:.now()+1.3){if self.callback === active {self.complete("未识别到语音，请重试。")}}
            }
            call.resolve()
        }
    }
    @objc func listen(_ call:CAPPluginCall){
        DispatchQueue.main.async {
            guard self.callback == nil else {call.reject("请等待上次录音结束。");return}
            self.callback=call; self.transcript=""
            SFSpeechRecognizer.requestAuthorization{ status in
                AVAudioSession.sharedInstance().requestRecordPermission{ granted in
                    DispatchQueue.main.async {
                        guard self.callback === call else{return}
                        guard granted,status == .authorized,let recognizer=SFSpeechRecognizer(locale:Locale(identifier:"zh-CN")),recognizer.isAvailable,recognizer.supportsOnDeviceRecognition else {self.complete("请允许麦克风和语音识别，并检查设备是否支持本机中文识别。");return}
                        do{
                            let audio=AVAudioSession.sharedInstance()
                            try audio.setCategory(.record,mode:.measurement)
                            try audio.setActive(true)
                            let input=self.engine.inputNode,format=input.outputFormat(forBus:0)
                            guard format.sampleRate>0,format.channelCount>0 else{self.complete("麦克风不可用。");return}
                            let req=SFSpeechAudioBufferRecognitionRequest()
                            req.requiresOnDeviceRecognition=true
                            self.request=req
                            input.installTap(onBus:0,bufferSize:1024,format:format){buf,_ in req.append(buf)}
                            self.tapped=true
                            self.task=recognizer.recognitionTask(with:req){ result,error in
                                DispatchQueue.main.async{
                                    guard self.callback === call else{return}
                                    if let result{self.transcript=result.bestTranscription.formattedString}
                                    if error != nil || result?.isFinal==true{self.complete("没有识别到语音。")}
                                }
                            }
                            try self.engine.start()
                            DispatchQueue.main.asyncAfter(deadline:.now()+58){if self.callback === call{self.complete("录音已结束。")}}
                        }catch{self.complete("无法启动录音，请检查麦克风。")}
                    }
                }
            }
        }
    }
}
