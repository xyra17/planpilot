import {localDate,offsetDay,dayFrom} from './planning.js'
const digits='零一二三四五六七八九十'
export function number(s){
  if(/^\d+$/.test(s))return Number(s)
  const [a,b]=s.replace('两','二').split('十')
  return b===undefined?digits.indexOf(a):(a?digits.indexOf(a):1)*10+(b?digits.indexOf(b):0)
}
export function parseWhen(raw,base=localDate()){
  let title=raw.trim(), date='',time=''
  const now=dayFrom(base)
  const match=title.match(/(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?|(\d{1,2})月(\d{1,2})[日号]|大后天|后天|明天|明早|明晚|今天|今晚|今早|(?:下下|下|本|这)?(?:周|星期)[一二三四五六日天]/)
  if(match){
    const [word,y,m,d,mm,dd]=match
    if(m||mm){
      let when=new Date(+(y||now.getFullYear()),+(m||mm)-1,+(d||dd),12)
      if(!y&&when<now)when.setFullYear(when.getFullYear()+1)
      if(when.getDate()===+(d||dd)&&when.getMonth()===+(m||mm)-1)date=localDate(when)
    }else if(/周|星期/.test(word)){
      const delta='一二三四五六日'.indexOf(word.slice(-1).replace('天','日'))-(now.getDay()+6)%7
      const w=word.startsWith('下下')?2:word.startsWith('下')?1:delta<0&&!/^[本这]/.test(word)?1:0
      date=localDate(offsetDay(now,delta+w*7))
    }else date=localDate(offsetDay(now,word.startsWith('明')?1:word==='后天'?2:word==='大后天'?3:0))
    if(date)title=title.replace(word,' ')
  }
  const clock=title.match(/(凌晨|早上|上午|中午|下午|晚上|傍晚)?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})(?:[:：](\d{2})|[点時时](半|一刻|三刻|[零一二三四五六七八九十\d]{1,3}分?)?)/)
  if(clock){
    let h=number(clock[2])
    const min=clock[3]||clock[4]||'0', n=({'半':30,'一刻':15,'三刻':45})[min]??number(min.replace(/分$/,''))
    if(/下午|晚上|傍晚|明晚|今晚/.test((clock[1]||'')+(match?.[0]||''))&&h<12)h+=12
    if(clock[1]==='中午'&&h<6)h+=12
    if(clock[1]==='凌晨'&&h===12)h=0
    if(h>=0&&h<24&&n>=0&&n<60){
      time=String(h).padStart(2,'0')+':'+String(n).padStart(2,'0')
      title=title.replace(clock[0],' ')
    }
  }
  title=title.replace(/^[\s，,。:：]*(?:提醒我|帮我|请我|去)?\s*/,'').replace(/\s+/g,' ').trim()
  return {title:(time?time+' ':'')+title,date,time,subject:title}
}
