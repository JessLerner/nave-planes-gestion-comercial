const FOX_TIME_ZONE = 'America/Argentina/Buenos_Aires';
function argentinaParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone:FOX_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date);
  return Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type,Number(p.value)]));
}
function argentinaDay(date = new Date()) {
  const p = argentinaParts(date); return `${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')}`;
}
function foxPeriod(settings, date = new Date()) {
  if ((settings.periodMode || 'current-month') === 'custom') return {start:settings.start,end:settings.end};
  const p = argentinaParts(date), month = String(p.month).padStart(2,'0');
  return {start:`${p.year}-${month}-01`,end:`${p.year}-${month}-${String(new Date(Date.UTC(p.year,p.month,0)).getUTCDate()).padStart(2,'0')}`};
}
function argentinaTimeOnDay(year,month,day,hour,minute) {
  const target = Date.UTC(year,month-1,day,hour,minute);
  let candidate = target;
  for (let i=0;i<3;i++) {
    const p = argentinaParts(new Date(candidate));
    const represented = Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
    candidate += target - represented;
  }
  return candidate;
}
function nextArgentinaTime(now, time) {
  const [hour,minute] = time.split(':').map(Number), p=argentinaParts(now);
  let result=argentinaTimeOnDay(p.year,p.month,p.day,hour,minute);
  if (result <= now.getTime()) {
    const tomorrow=new Date(Date.UTC(p.year,p.month-1,p.day+1));
    result=argentinaTimeOnDay(tomorrow.getUTCFullYear(),tomorrow.getUTCMonth()+1,tomorrow.getUTCDate(),hour,minute);
  }
  return result;
}
