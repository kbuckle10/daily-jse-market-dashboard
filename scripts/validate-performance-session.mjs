import fs from 'node:fs';
const raw=fs.readFileSync('data.js','utf8');
const data=JSON.parse(raw.replace(/^window\.JSE_DASHBOARD_DATA\s*=\s*/,'').replace(/;\s*$/,''));
const date=new Date(data.updated);if(!Number.isFinite(date.valueOf()))throw Error('Invalid official session');
data.updated=date.toISOString().slice(0,10);
// Historical performance is a separate StockAnalysis price series.
for(const stock of data.stocks){
  stock.performanceFieldSource={};
  for(const field of ['w1','m1','ytd','m3','m6','y1','y5']){
    const session=stock.performanceFieldAsOf?.[field];
    const valid=Number.isFinite(stock[field]) && ['captured','history-derived'].includes(stock.performanceFieldStatus?.[field]) && /^\d{4}-\d{2}-\d{2}$/.test(session||'') && session<=data.updated && (stock.performanceFieldStatus?.[field]==='captured' || session===stock.performanceAsOf);
    if(!valid && Number.isFinite(stock[field]))(stock.performanceFieldStatus??={})[field]='session-unverified';
    if(!valid)stock[field]=null;
    stock.performanceFieldSource[field]=valid?'StockAnalysis':'unavailable';
  }
  stock.performanceSource='SA';
  stock.performanceFreshnessStatus=stock.performanceAsOf===data.updated?'current':'lagging';
}

fs.writeFileSync('data.js','window.JSE_DASHBOARD_DATA = '+JSON.stringify(data,null,2)+';\n');
