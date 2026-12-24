import SwiftUI
import WidgetKit
import ActivityKit

struct DayEntry:TimelineEntry {
    var date=Date()
    var title="打开 PlanPilot 查看日程"
    var total=0
    var done=0
    var garden=false
}
struct Provider:TimelineProvider{
    func placeholder(in context:Context)->DayEntry{DayEntry(title:"10:00 产品评审",total:4,done:1)}
    func getSnapshot(in context:Context,completion:@escaping(DayEntry)->Void){completion(context.isPreview ? placeholder(in:context):entry())}
    func entry()->DayEntry{
        guard let raw=Exchange.read("today").first?["text"],let record=try? JSONSerialization.jsonObject(with:Data(raw.utf8)) as? [String:Any],
        let day=record["day"] as? Double,Calendar.current.isDateInToday(Date(timeIntervalSince1970:day/1000)) else{return DayEntry()}
        let tasks=record["tasks"] as? [[String:Any]] ?? []
        let current=Date().timeIntervalSince1970*1000
        let next=tasks.first{($0["end"] as? Double ?? 0)>current} ?? tasks.first
        return DayEntry(title:next?["title"] as? String ?? (tasks.isEmpty ? "暂无待办":"查看今日安排"),total:record["total"] as? Int ?? 0,done:record["done"] as? Int ?? 0,garden:record["garden"] as? Bool ?? false)
    }
    func getTimeline(in context:Context,completion:@escaping(Timeline<DayEntry>)->Void){
        completion(Timeline(entries:[entry()],policy:.after(Date().addingTimeInterval(900))))
    }
}
struct DayBody:View{
    @Environment(\.widgetFamily) var family
    let entry:DayEntry
    var content:some View{
        VStack(alignment:.leading,spacing:family == .accessoryRectangular ? 3:10){
            HStack{
                Image(systemName:entry.garden ? "leaf.fill":"moon.stars.fill")
                Text("今日").bold()
                Spacer()
                Text("\(entry.done)/\(entry.total)").monospacedDigit()
            }.font(.caption)
            if family != .accessoryRectangular {Spacer(minLength:0)}
            Text(entry.title).font(.headline).lineLimit(2).minimumScaleFactor(0.8).privacySensitive()
            ProgressView(value:Double(entry.done),total:Double(max(1,entry.total))).tint(.primary)
        }
    }
    var colors: LinearGradient {LinearGradient(colors: entry.garden ? [Color(red:0.97,green:0.91,blue:0.93),Color(red:0.85,green:0.81,blue:0.93)] : [Color(red:0.31,green:0.27,blue:0.46),Color(red:0.13,green:0.11,blue:0.21)],startPoint:.topLeading,endPoint:.bottomTrailing)}
    @ViewBuilder var body:some View {
        if family == .accessoryCircular{
            Gauge(value:Double(entry.done),in:0...Double(max(1,entry.total))){Image(systemName:"checkmark")}currentValueLabel:{Text("\(entry.total-entry.done)")}.gaugeStyle(.accessoryCircular)
        }else if #available(iOS 17.0,*){content.foregroundStyle(family == .accessoryRectangular ? Color.primary : entry.garden ? .black:.white).containerBackground(for:.widget){colors}}
        else{content.padding(family == .accessoryRectangular ? 0:14).background(colors)}
    }
}
struct TodayWidget:Widget{
    var body:some WidgetConfiguration{
        StaticConfiguration(kind:"PlanToday",provider:Provider()){entry in DayBody(entry:entry)}
            .configurationDisplayName("今日安排").description("下一项待办和今天的完成进度。")
            .supportedFamilies([.systemSmall,.systemMedium,.accessoryRectangular,.accessoryCircular])
    }
}
struct LiveFocus:Widget{
    var body:some WidgetConfiguration{
        ActivityConfiguration(for:FocusAttributes.self){context in
            HStack{
                Image(systemName:"timer")
                Text(context.attributes.title).lineLimit(1).privacySensitive()
                Spacer()
                Text(timerInterval:context.state.start...context.state.end,countsDown:true).monospacedDigit().frame(width:92)
            }.padding(18).activityBackgroundTint(Color(red:0.19,green:0.16,blue:0.29)).foregroundColor(.white)
        }dynamicIsland:{context in
            DynamicIsland{
                DynamicIslandExpandedRegion(.leading){Label("专注",systemImage:"timer")}
                DynamicIslandExpandedRegion(.trailing){Text(timerInterval:context.state.start...context.state.end,countsDown:true).monospacedDigit().frame(width:88)}
                DynamicIslandExpandedRegion(.bottom){Text(context.attributes.title).lineLimit(2).privacySensitive()}
            }compactLeading:{Image(systemName:"timer").foregroundStyle(.purple)}
            compactTrailing:{Text(timerInterval:context.state.start...context.state.end,countsDown:true).monospacedDigit().frame(width:64)}
            minimal:{ProgressView(timerInterval:context.state.start...context.state.end,countsDown:true).progressViewStyle(.circular)}
        }
    }
}
@main struct PlanWidgets:WidgetBundle{
    var body:some Widget{TodayWidget();LiveFocus()}
}
