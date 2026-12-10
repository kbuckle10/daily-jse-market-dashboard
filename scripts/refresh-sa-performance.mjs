import fs from 'node:fs';
import vm from 'node:vm';
import { chromium } from 'playwright';

const DATA_FILE = 'data.js';
const PERIODS = [['m1','1M'],['ytd','YTD'],['m3','3M'],['m6','6M'],['y1','1Y'],['y5','5Y']];

function readDashboard(){
  const raw=fs.readFileSync(DATA_FILE,'utf8');
  const m=raw.match(/window\.JSE_DASHBOARD_DATA\s*=\s*([\s\S]*);\s*$/);
  if(!m) throw new Error('Unable to parse data.js');
  return vm.runInNewContext(`(${m[1]})`);
}
function writeDashboard(data){fs.writeFileSync(DATA_FILE,`window.JSE_DASHBOARD_DATA = ${JSON.stringify(data,null,2)};\n`);}
function returnRegex(label){
  const e=label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  return new RegExp(`([+-]?\\d+(?:\\.\\d+)?)%\\s*\\(${e}\\)`,'i');
}
async function dismissOverlays(page){
  for(const txt of ['Accept','Accept All','I Agree','Got it','Close']){
    const loc=page.getByRole('button',{name:new RegExp(`^${txt}$`,'i')});
    if(await loc.count().catch(()=>0)) await loc.first().click({timeout:1200}).catch(()=>{});
  }
  await page.keyboard.press('Escape').catch(()=>{});
}
async function clickExactLabel(page,label){
  const candidates=[page.getByText(label,{exact:true}),page.locator('button').filter({hasText:new RegExp(`^\\s*${label}\\s*$`)}),page.locator('[role="button"]').filter({hasText:new RegExp(`^\\s*${label}\\s*$`)}),page.locator('a').filter({hasText:new RegExp(`^\\s*${label}\\s*$`)})];
  for(const loc of candidates){
    const n=await loc.count().catch(()=>0);
    for(let i=0;i<n;i++){
      const el=loc.nth(i);
      if(!await el.isVisible().catch(()=>false)) continue;
      await el.scrollIntoViewIfNeeded().catch(()=>{});
      let clicked=await el.click({force:true,timeout:2500}).then(()=>true).catch(()=>false);
      if(!clicked) clicked=await el.evaluate(node=>{node.click();return true;}).catch(()=>false);
      if(clicked) return true;
    }
  }
  return false;
}
async function safeGoto(page,url){
  for(let attempt=1;attempt<=3;attempt++){
    try{
      await page.goto(url,{waitUntil:'domcontentloaded',timeout:30000});
      await page.waitForLoadState('load',{timeout:8000}).catch(()=>{});
      return true;
    }catch(err){
      console.warn(`goto attempt ${attempt} failed for ${url}: ${err.message}`);
      if(attempt<3) await page.waitForTimeout(1200*attempt);
    }
  }
  return false;
}
async function capturePeriod(page,label){
  const target=returnRegex(label);
  const clicked=await clickExactLabel(page,label);
  if(!clicked){
    if(label==='5Y')console.warn('SA 5Y diagnostic: period selector was not clickable');
    return null;
  }
  for(let i=0;i<16;i++){
    await page.waitForTimeout(300);
    const body=await page.locator('body').innerText().catch(()=>'');
    const m=body.match(target);
    if(m) return Number(m[1]);
    if(label==='5Y'){
      // SA renders the chart return badge separately from the selected period.
      // Search only between the chart's period-selector group and Full Chart.
      const normalized=body.replace(/\u00a0/g,' ');
      const chart=normalized.match(/1M\s+YTD\s+3M\s+6M\s+1Y\s+5Y\s+Max([\s\S]{0,400}?)(?:Full Chart|Watchlist|Alerts)/i);
      const pct=chart?.[1]?.match(/([+-]?\d+(?:\.\d+)?)\s*%/);
      // An unlabeled badge cannot prove the selected period; fail closed.
      // Some chart libraries expose labels in textContent, not innerText.
      const textContent=await page.locator('body').textContent().catch(()=>'');
      const compact=textContent?.replace(/\u00a0/g,' ')||'';
      const chartText=compact.match(/1M\s*YTD\s*3M\s*6M\s*1Y\s*5Y\s*Max([\s\S]{0,400}?)(?:Full Chart|Watchlist|Alerts)/i);
      const textPct=chartText?.[1]?.match(/([+-]?\d+(?:\.\d+)?)\s*%/);
      // Do not accept an unlabeled textContent percentage.
      if(i===15){
        console.warn('SA 5Y diagnostic: no chart badge in text after 5Y selection; nearby visible text:',normalized.slice(Math.max(0,normalized.indexOf('1M\nYTD')-80),normalized.indexOf('1M\nYTD')+350).replace(/\n/g,' | ').slice(0,500));
        console.warn('SA 5Y diagnostic: chart textContent:',String(chartText?.[0]||'not-found').slice(0,500));
        const near=await page.getByText('5Y',{exact:true}).first().evaluate(el=>el.parentElement?.parentElement?.outerHTML.slice(0,1500)).catch(()=>null);
        console.warn('SA 5Y diagnostic: selector surrounding HTML:',near||'not-found');
      }
    }
  }
  return null;
}
async function captureQuote(page){
  const body=await page.locator('body').innerText().catch(()=>'');
  const re=/Delayed Price\s*·\s*Currency is JMD\s*\n+\s*([0-9]+(?:\.[0-9]+)?)\s*\n+\s*([+-]?[0-9]+(?:\.[0-9]+)?)\s*\(([+-]?[0-9]+(?:\.[0-9]+)?)%\)\s*\n+\s*At close:\s*([^\n]+)/i;
  const m=body.match(re);
  if(!m) return null;
  return {price:Number(m[1]),dayJmd:Number(m[2]),dayPct:Number(m[3]),date:m[4].trim()};
}
async function extractHistoryRows(page){
  const rows=await page.locator('table tbody tr').evaluateAll(trs=>trs.map(tr=>Array.from(tr.querySelectorAll('td')).map(td=>td.textContent?.trim()||''))).catch(()=>[]);
  return rows.filter(r=>r.length>=5).map(r=>{const pct=r.length>=7&&/\d/.test(r[6])?Number(String(r[6]).replace(/[,%+]/g,'')):null;return {date:new Date(r[0]),close:Number(String(r[4]).replace(/,/g,'')),changePct:Number.isFinite(pct)?pct:null,volume:r.length>=8?Number(String(r[7]).replace(/,/g,'')):null};}).filter(r=>!Number.isNaN(r.date.valueOf())&&Number.isFinite(r.close)&&r.close>0);
}
async function readHistoryRows(context,ticker){
  const page=await context.newPage();
  try{
    if(!await safeGoto(page,`https://stockanalysis.com/quote/jmse/${ticker}/history/`)) return [];
    await dismissOverlays(page);
    await page.waitForSelector('table tbody tr',{timeout:12000}).catch(()=>{});
    // History table supplies short-term baselines; 5Y comes from the overview chart.
    if(await clickExactLabel(page,'5Y')){
      await page.waitForTimeout(800);
      await page.waitForSelector('table tbody tr',{timeout:8000}).catch(()=>{});
    }
    const collected=[];
    const seen=new Set();
    for(let pageNo=0; pageNo<40; pageNo++){
      const rows=await extractHistoryRows(page);
      for(const r of rows){
        const key=`${r.date.toISOString().slice(0,10)}|${r.close}`;
        if(!seen.has(key)){seen.add(key);collected.push(r);}
      }
      const newest = Math.max(...collected.map(r=>r.date.valueOf()));
      const cutoff = new Date(newest); cutoff.setUTCFullYear(cutoff.getUTCFullYear()-5);
      if(collected.some(r=>r.date<=cutoff)) break;
      let clicked=false;
      const buttons=page.locator('button');
      const n=await buttons.count().catch(()=>0);
      for(let i=0;i<n;i++){
        const b=buttons.nth(i);
        if(!await b.isVisible().catch(()=>false) || await b.isDisabled().catch(()=>true)) continue;
        const txt=(await b.innerText().catch(()=>'' )).trim();
        const aria=(await b.getAttribute('aria-label').catch(()=>''))||'';
        const title=(await b.getAttribute('title').catch(()=>''))||'';
        if(/^(next|>|›|→)$/i.test(txt) || /next/i.test(aria) || /next/i.test(title)){
          const before=rows[0]?.date?.valueOf();
          if(await b.click({force:true,timeout:2000}).then(()=>true).catch(()=>false)){
            await page.waitForTimeout(600);
            const after=(await extractHistoryRows(page))[0]?.date?.valueOf();
            if(after!==before){clicked=true;break;}
          }
        }
      }
      if(!clicked) break;
    }
    return collected;
  }finally{await page.close();}
}
function historicalReturn(rows,days,months=0){
  if(rows.length<2) return null;
  const sorted=[...rows].sort((a,b)=>b.date-a.date), latest=sorted[0];
  const target=new Date(latest.date);
  if(months){const day=target.getUTCDate();target.setUTCDate(1);target.setUTCMonth(target.getUTCMonth()-months);const end=new Date(target);end.setUTCMonth(end.getUTCMonth()+1,0);target.setUTCDate(Math.min(day,end.getUTCDate()));}
  else target.setUTCDate(target.getUTCDate()-days);
  const comparison=sorted.find(r=>r.date<=target);
  return comparison && target-comparison.date<=7*86400000 ? ((latest.close/comparison.close)-1)*100 : null;
}
function ytdReturn(rows){
  if(rows.length<2) return null;
  const sorted=[...rows].sort((a,b)=>b.date-a.date), latest=sorted[0], priorYear=latest.date.getUTCFullYear()-1;
  const priorClose=[...sorted].filter(r=>r.date.getUTCFullYear()===priorYear).sort((a,b)=>b.date-a.date)[0];
  const yearEnd=new Date(Date.UTC(priorYear,11,31));
  return priorClose && yearEnd-priorClose.date<=7*86400000 ? ((latest.close/priorClose.close)-1)*100 : null;
}

const data=readDashboard();
const browser=await chromium.launch({headless:true});
const context=await browser.newContext({viewport:{width:1600,height:1100},userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/151 Safari/537.36'});
const unresolved=[];

for(const stock of data.stocks){
  const ticker=stock.ticker;
  stock.performanceFieldStatus = stock.performanceFieldStatus || {};
  stock.performanceAsOf=null;
  stock.performanceFieldAsOf={};
  let overviewDate=null;
  // Never silently retain an earlier session's performance values.
  for(const field of ['w1','m1','ytd','m3','m6','y1']){stock[field]=null;stock.performanceFieldStatus[field]='not-captured';}
  // Clear stale 5Y data until today's StockAnalysis overview chart confirms it.
  stock.y5=null;
  stock.performanceFieldStatus.y5='not-captured';
  delete stock.y3;
  delete stock.performanceFieldStatus.y3;
  console.log(`\n=== ${ticker} ===`);
  let overviewOk=false;
  const page=await context.newPage();
  try{
    if(await safeGoto(page,`https://stockanalysis.com/quote/jmse/${ticker}/`)){
      overviewOk=true;
      await dismissOverlays(page); await page.waitForTimeout(700);
      const overviewText=await page.locator('body').innerText().catch(()=>'');
      let countryMatch=overviewText.match(/(?:^|\n)Country\s*\n?\s*([^\n]+)/i);
      const profilePage=await context.newPage();
      try{
        if(await safeGoto(profilePage,`https://stockanalysis.com/quote/jmse/${ticker}/company/`)){
          await dismissOverlays(profilePage); await profilePage.waitForTimeout(500);
          const profileText=await profilePage.locator('body').innerText().catch(()=>'');
          countryMatch=profileText.match(/(?:^|\n)Country\s*\n?\s*([^\n]+)/i)||countryMatch;
        }
      }finally{await profilePage.close();}
      if(countryMatch&&countryMatch[1]){
        stock.saCountry=countryMatch[1].trim();
        if(!stock.domicile||stock.domicileStatus==='review'){stock.domicile=stock.saCountry;stock.domicileStatus='sa-detected';}
        const recognizedCountries=new Set(['Jamaica','Saint Lucia','Barbados','Trinidad & Tobago','Turks & Caicos Islands']);
        stock.dividendTaxStatus=recognizedCountries.has(stock.saCountry)?'verified':'review';
      }
      stock.primaryListing=stock.primaryListing||{market:'JMSE',ticker,source:'StockAnalysis',url:`https://stockanalysis.com/quote/jmse/${ticker}/`};
            const quote=await captureQuote(page);
      if(quote){
        const parsed=new Date(quote.date); overviewDate=Number.isNaN(parsed.valueOf())?null:parsed.toISOString().slice(0,10);
        stock.price=quote.price; stock.dayJmd=quote.dayJmd; stock.dayPct=quote.dayPct;
        stock.priceDate=`${quote.date} • SA delayed`; stock.source='SA';
        if(stock.ttmDps!=null && quote.price>0) stock.trailingYield=Number((stock.ttmDps/quote.price*100).toFixed(2));
        if(stock.buyLow!=null && stock.buyHigh!=null) stock.zoneStatus=quote.price<stock.buyLow?'below':quote.price>stock.buyHigh?'above':'in';
        console.log(`quote: J$${quote.price} ${quote.dayPct}% ${quote.date}`);
      } else console.log('quote: not captured; preserving prior dashboard quote');
      for(const [field,label] of PERIODS.filter(([field])=>field==='y5')){
        const value=await capturePeriod(page,label);
        if(value!=null && Number.isFinite(value) && overviewDate){
          stock[field]=Number(value.toFixed(2));
          stock.performanceFieldStatus[field]='captured';
          stock.performanceFieldAsOf[field]=overviewDate;
          console.log(`${label}: ${stock[field]}% (displayed SA)`);
        } else {
          if(field==='y5') stock.performanceFieldStatus.y5='not-captured';
          console.log(`${label}: interactive value not captured${field==='y5' ? '; 5Y unavailable' : '; will try history fallback'}`);
        }
      }
    }
  }catch(err){console.error(`${ticker} overview: ${err.message}`);}finally{await page.close();}

  try{
    const rows=await readHistoryRows(context,ticker);
    const sortedHistory=[...rows].sort((a,b)=>b.date-a.date);
    const latestHistory=sortedHistory[0];
    if(latestHistory&&Number.isFinite(latestHistory.close)){
      const iso=latestHistory.date.toISOString().slice(0,10);
      const currentDate=new Date(String(stock.priceDate||'').split(' • ')[0]);
      const currentIso=Number.isNaN(currentDate.valueOf())?null:currentDate.toISOString().slice(0,10);
      if(!currentIso||iso>=currentIso){
        stock.price=Number(latestHistory.close.toFixed(2));
        stock.priceDate=`${iso} • SA delayed`;
        stock.source='SA';
        // Treat the newest history row as one atomic session record. Never mix
        // overview change/volume from another snapshot with this close/date.
        const priorHistory=sortedHistory[1];
        if(priorHistory&&Number.isFinite(priorHistory.close)){
          stock.dayJmd=Number((latestHistory.close-priorHistory.close).toFixed(2));
          stock.dayPct=Number.isFinite(latestHistory.changePct)?Number(latestHistory.changePct.toFixed(2)):Number(((latestHistory.close/priorHistory.close-1)*100).toFixed(2));
        }else if(Number.isFinite(latestHistory.changePct)){
          stock.dayPct=Number(latestHistory.changePct.toFixed(2));
          stock.dayJmd=null;
        }
        if(Number.isFinite(latestHistory.volume)&&latestHistory.volume>=0)stock.volume=latestHistory.volume;
        if(stock.ttmDps!=null&&stock.price>0)stock.trailingYield=Number((stock.ttmDps/stock.price*100).toFixed(2));
        if(stock.buyLow!=null&&stock.buyHigh!=null)stock.zoneStatus=stock.price<stock.buyLow?'below':stock.price>stock.buyHigh?'above':'in';
        console.log(`history close: J${stock.price} • ${iso} (normalized freshness anchor)`);
      }
    }
    const volumeRows=sortedHistory.filter(r=>Number.isFinite(r.volume)&&r.volume>=0);
    if(volumeRows.length){
      const latest=volumeRows[0], baseline=volumeRows.slice(1,21);
      stock.volume=latest.volume;
      stock.averageVolume20D=baseline.length?Number((baseline.reduce((a,r)=>a+r.volume,0)/baseline.length).toFixed(2)):null;
      stock.relativeVolume20D=stock.averageVolume20D>0?Number((stock.volume/stock.averageVolume20D).toFixed(2)):null;
      const shares=Number(stock.sharesOutstanding);
      stock.turnoverPct=Number.isFinite(shares)&&shares>0?Number((stock.volume/shares*100).toFixed(6)):null;
      stock.marketActivity={volume:stock.volume,averageVolume20D:stock.averageVolume20D,relativeVolume20D:stock.relativeVolume20D,sharesOutstanding:Number.isFinite(shares)?shares:null,turnoverPct:stock.turnoverPct,tradeDate:latest.date.toISOString().slice(0,10),volumeSource:'StockAnalysis / S&P Global Market Intelligence',baselineSource:'StockAnalysis prior 20 trading sessions'};
      console.log(`activity: volume ${stock.volume}, 20D avg ${stock.averageVolume20D}, RVOL ${stock.relativeVolume20D ?? 'N/A'}`);
    }
    // Preserve the earliest available trading observation so newly listed stocks
    // have a meaningful performance anchor before 3M/YTD/6M/1Y exist.
    if(sortedHistory.length>=2){
      const earliest=sortedHistory[sortedHistory.length-1];
      const latest=sortedHistory[0];
      if(Number.isFinite(earliest.close)&&earliest.close>0&&Number.isFinite(latest.close)){
        stock.listingHistoryDate=earliest.date.toISOString().slice(0,10);
        stock.sinceListing=Number(((latest.close/earliest.close-1)*100).toFixed(2));
        stock.performanceFieldStatus.sinceListing='history-derived';
        console.log(`sinceListing: ${stock.sinceListing}% from ${stock.listingHistoryDate} (earliest SA trading history)`);
      }
    }
    console.log(`SA history coverage: ${rows.length} rows, ${sortedHistory.at(-1)?.date.toISOString()} to ${latestHistory?.date.toISOString()}`);
    const fallbacks={w1:[7,0],m1:[0,1],m3:[0,3],m6:[0,6],y1:[0,12],y5:[0,60]};
    for(const [field,[days,months]] of Object.entries(fallbacks)){
      {
        const v=historicalReturn(rows,days,months);
        if(v!=null&&Number.isFinite(v)){
          stock[field]=Number(v.toFixed(2));
          stock.performanceFieldStatus[field]='history-derived';
          console.log(`${field}: ${stock[field]}% (SA history-derived)`);
        }
      }
    }
    {
      const v=ytdReturn(rows);
      if(v!=null&&Number.isFinite(v)){
        stock.ytd=Number(v.toFixed(2));
        stock.performanceFieldStatus.ytd='history-derived';
        console.log(`ytd: ${stock.ytd}% (SA history-derived)`);
      }
    }
    for(const field of ['w1','m1','ytd','m3','m6','y1']){
      if(stock[field]==null||!Number.isFinite(Number(stock[field]))){
        stock.performanceFieldStatus[field]=rows.length ? 'not-found' : (overviewOk ? 'not-found' : 'scraper-error');
        unresolved.push(`${stock.ticker} ${field}`);
      }
    }
    stock.performanceSource='SA';
    stock.performancePriceBasis='StockAnalysis split-adjusted Close (excludes cash dividends)';
    stock.performanceAsOf=latestHistory?.date.toISOString().slice(0,10)??null;
    for(const field of ['w1','m1','ytd','m3','m6','y1','y5'])if(stock.performanceFieldStatus[field]==='history-derived')stock.performanceFieldAsOf[field]=stock.performanceAsOf;
  }catch(err){
    console.error(`${ticker} history: ${err.message}`);
    for(const field of ['w1','m1','ytd','m3','m6','y1']){
      if(stock[field]==null||!Number.isFinite(Number(stock[field]))) stock.performanceFieldStatus[field]='scraper-error';
    }
  }
}
await browser.close();

// Always publish the values that were successfully captured. A few unavailable
// intervals must not discard valid trend data for every other ticker.
writeDashboard(data);
if(unresolved.length){
  console.warn(`\nPARTIAL: ${unresolved.length} interval field(s) unresolved; preserved all successful SA captures.`);
  unresolved.forEach(x=>console.warn(` - ${x}`));
} else {
  console.log('\nSUCCESS: all Main Market tickers have refreshed SA 1W, 1M, YTD, 3M, 6M and 1Y values.');
}
