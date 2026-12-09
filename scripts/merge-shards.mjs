import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const parse=file=>{const raw=fs.readFileSync(file,'utf8');const m=raw.match(/window\.JSE_DASHBOARD_DATA\s*=\s*([\s\S]*);\s*$/);if(!m)throw new Error(`Unable to parse ${file}`);return vm.runInNewContext(`(${m[1]})`);};
const baseline=parse('data.js');
const root=process.env.SHARD_ROOT||'shards';
const files=[];
for(const entry of fs.readdirSync(root,{withFileTypes:true})){
  if(entry.isDirectory()){
    const f=path.join(root,entry.name,'data.js');if(fs.existsSync(f))files.push(f);
  }else if(entry.isFile()&&entry.name.endsWith('.js')) files.push(path.join(root,entry.name));
}
if(!files.length)throw new Error(`No shard data files found under ${root}`);
const merged=new Map(baseline.stocks.map(s=>[String(s.ticker).toUpperCase(),s]));
const seen=new Set();
for(const file of files){
  const shard=parse(file);
  for(const s of shard.stocks||[]){
    const t=String(s.ticker||'').toUpperCase();if(!t)continue;
    if(seen.has(t))throw new Error(`Duplicate ticker across shards: ${t}`);
    seen.add(t);merged.set(t,s);
  }
}
const missing=baseline.stocks.map(s=>String(s.ticker).toUpperCase()).filter(t=>!seen.has(t));
if(missing.length)throw new Error(`Shard merge missing ${missing.length} ticker(s): ${missing.join(', ')}`);
baseline.stocks=baseline.stocks.map(s=>merged.get(String(s.ticker).toUpperCase()));

// JSE Trade Summary is authoritative for latest-session activity. Some later
// shard collectors enrich top-level volume from other tables/sources, so restore
// the atomic JSE session volume after every shard has finished before publishing
// or persisting market-activity history.
for(const s of baseline.stocks){
  const ma=s.marketActivity;
  const jseActivity=ma && ma.volumeSource==='JSE Trade Summary' && Number.isFinite(Number(ma.volume));
  if(jseActivity){
    s.volume=Number(ma.volume);
    if(Number.isFinite(Number(ma.valueTraded))) s.valueTraded=Number(ma.valueTraded);
    if(Number.isFinite(Number(ma.trades))) s.numberOfTrades=Number(ma.trades);
  }
}

// Derive the dataset close date from actual refreshed JSE quote dates instead of
// carrying forward the previous top-level `updated` value. Only JSE-sourced
// quote dates participate; StockAnalysis fallback/history dates must not advance
// the official-close banner.
const parseQuoteDate=value=>{
  if(!value)return null;
  const text=String(value).replace(/\s*•.*$/,'').trim();
  const d=new Date(text);
  return Number.isNaN(d.getTime())?null:d;
};
const jseDates=baseline.stocks
  .filter(s=>String(s.priceSource||s.source||'').toUpperCase().includes('JSE')||/•\s*JSE\s*$/i.test(String(s.priceDate||'')))
  .map(s=>parseQuoteDate(s.priceDate||s.jsePriceDate||s.quoteDate))
  .filter(Boolean);
if(jseDates.length){
  const latest=new Date(Math.max(...jseDates.map(d=>d.getTime())));
  baseline.updated=latest.toISOString().slice(0,10);
}

// Prefer same-source JSE returns whenever a verified historical anchor exists.
const closeHistory=fs.existsSync('data/jse-close-history.json')?JSON.parse(fs.readFileSync('data/jse-close-history.json','utf8')).prices:{};
for(const stock of baseline.stocks){
  const date=parseQuoteDate(stock.priceDate);
  const official=/•\s*JSE\s*$/i.test(String(stock.priceDate||''))||String(stock.source||'').toUpperCase()==='JSE';
  stock.performanceFieldSource={};
  for(const [field,months] of Object.entries({w1:0,m1:1,ytd:-1,m3:3,m6:6,y1:12,y5:60})){
    stock.performanceFieldSource[field]=stock[field]!=null?'StockAnalysis':'unavailable';
    if(!official||!date||!(Number(stock.price)>0))continue;
    const target=new Date(date);
    if(months===-1)target.setUTCFullYear(target.getUTCFullYear()-1,11,31);
    else if(months===0)target.setUTCDate(target.getUTCDate()-7);
    else {const day=target.getUTCDate();target.setUTCDate(1);target.setUTCMonth(target.getUTCMonth()-months);const end=new Date(target);end.setUTCMonth(end.getUTCMonth()+1,0);target.setUTCDate(Math.min(day,end.getUTCDate()));}
    const key=target.toISOString().slice(0,10);
    const rows=Object.entries(closeHistory[stock.ticker]||{}).filter(([d,p])=>d<=key&&Number(p)>0).sort((a,b)=>b[0].localeCompare(a[0]));
    const anchor=rows[0];
    if(!anchor||target-new Date(anchor[0])>7*86400000)continue;
    stock[field]=Number(((Number(stock.price)/Number(anchor[1])-1)*100).toFixed(2));
    stock.performanceFieldSource[field]='JSE daily closes';
    stock.performanceFieldStatus=stock.performanceFieldStatus||{};
    stock.performanceFieldStatus[field]='history-derived';
  }
  stock.performanceSource='JSE preferred; StockAnalysis fallback';
}

baseline.priceLabel='Latest completed JSE close';
baseline.priceSourcePolicy='JSE Trade Summary/Trade Quotes primary; StockAnalysis historical/fallback; direct JSE instrument pages retained for company links and corporate actions.';
baseline.refreshedAt=new Date().toISOString();
delete baseline.shard;
fs.writeFileSync('data.js',`window.JSE_DASHBOARD_DATA = ${JSON.stringify(baseline,null,2)};\n`);
// Persist one deduplicated daily market-activity snapshot after all shards have
// been merged. This is deliberately outside the UI and does not change rendering.
const historyScript='scripts/update-market-activity-history.mjs';
if(fs.existsSync(historyScript)){
  const {spawnSync}=await import('node:child_process');
  const r=spawnSync(process.execPath,[historyScript],{stdio:'inherit'});
  if(r.status!==0)console.warn('Market activity history update failed; dashboard data remains valid.');
}
console.log(`Merged ${files.length} shards covering ${seen.size} dynamic Main Market tickers; updated=${baseline.updated}; refreshedAt=${baseline.refreshedAt}`);
