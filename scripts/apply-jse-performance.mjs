export function applyPerformance(stocks,closeHistory,parseQuoteDate){
for(const stock of stocks){
  const date=parseQuoteDate(stock.priceDate);
  const official=/•\s*JSE\s*$/i.test(String(stock.priceDate||''))||String(stock.source||'').toUpperCase()==='JSE';
  stock.performanceFieldSource={};
  for(const [field,months] of Object.entries({w1:0,m1:1,ytd:-1,m3:3,m6:6,y1:12,y5:60})){
    const saCurrent=stock.performanceAsOf===date?.toISOString().slice(0,10);
    const saValid=saCurrent && Number.isFinite(stock[field]) && ['captured','history-derived'].includes(stock.performanceFieldStatus?.[field]);
    if(!saValid)stock[field]=null;
    stock.performanceFieldSource[field]=saValid?'StockAnalysis':'unavailable';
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

}
