import fs from 'node:fs';
const raw=fs.readFileSync('data.js','utf8');
const data=JSON.parse(raw.replace(/^window\.JSE_DASHBOARD_DATA\s*=\s*/,'').replace(/;\s*$/,''));
const history=JSON.parse(fs.readFileSync('data/jse-close-history.json','utf8')).prices;
const iso=v=>{const d=new Date(String(v||'').split('•')[0].trim());return Number.isFinite(d.valueOf())?d.toISOString().slice(0,10):null;};
const session=iso(data.updated);
if(!session)throw Error('Invalid dataset session');
for(const s of data.stocks){
 const current=iso(s.priceDate);
 if(s.source==='JSE'&&current===session)continue;
 const last=Object.entries(history[s.ticker]||{}).filter(([d,p])=>d<=session&&Number.isFinite(p)&&p>0).sort(([a],[b])=>b.localeCompare(a))[0];
 if(!last||current&&current>last[0])continue;
 const [date,price]=last;
 const prior=Object.entries(history[s.ticker]||{}).filter(([d,p])=>d<date&&Number.isFinite(p)&&p>0).sort(([a],[b])=>b.localeCompare(a))[0];
 s.price=price;s.source='JSE';s.priceDate=date+' • JSE';s.priceFreshnessStatus=date===session?'current':'stale';s.jseQuoteDateStatus='verified-close-history';
 if(prior){s.dayJmd=Number((price-prior[1]).toFixed(2));s.dayPct=Number(((price/prior[1]-1)*100).toFixed(2));}else{s.dayJmd=null;s.dayPct=null;}
 if(s.marketActivity&&iso(s.marketActivity.tradeDate)!==date)s.marketActivity=null;
 s.volume=s.marketActivity?.volume??null;s.valueTraded=s.marketActivity?.valueTraded??null;s.numberOfTrades=s.marketActivity?.trades??null;
 if(s.buyLow!=null&&s.buyHigh!=null)s.zoneStatus=price<s.buyLow?'below':price>s.buyHigh?'above':'in';
 console.log(s.ticker+': restored official historical close '+date+' '+price);
}
fs.writeFileSync('data.js','window.JSE_DASHBOARD_DATA = '+JSON.stringify(data,null,2)+';\n');
